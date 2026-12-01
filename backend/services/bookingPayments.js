// Turning a booking into a paid one. The browser's /payments/verify call, the
// Razorpay webhook and the admin "mark paid" button all end up here, in any
// order and any number of times; only the first one does the work.
const { Booking } = require("../models/Booking");
const notify = require("./notify");
const { settle } = require("../utils/earnings");
const { blocksPayment, withVehicleLock } = require("../utils/availability");
const socket = require("../socket");
const { recordPromoUse } = require("./promos");
const Vehicle = require("../models/Vehicle");

// Feeds dynamic pricing: Vehicle.calculateDynamicPrice() reads totalBookings
// and popularityScore, which nothing used to write.
async function countBookingForPricing(booking) {
  await Vehicle.updateOne(
    { _id: booking.vehicle?._id || booking.vehicle },
    [
      {
        $set: {
          totalBookings: { $add: [{ $ifNull: ["$totalBookings", 0] }, 1] },
          popularityScore: { $min: [100, { $add: [{ $ifNull: ["$popularityScore", 0] }, 2] }] },
        },
      },
    ],
  );
}

const DATES_TAKEN_FLAG = "Paid after its dates were taken by another booking — refund needed";
const CANCELLED_FLAG = "Paid after the booking was cancelled — refund needed";

// Returns { booking, firstTime }. firstTime is false when it was already paid.
async function markBookingPaid(bookingId, { orderId, paymentId, method = "Razorpay", source = "verify" } = {}) {
  const current = await Booking.findById(bookingId).select("vehicle paymentStatus");
  if (!current) return { booking: null, firstTime: false };
  if (current.paymentStatus === "paid") return { booking: await Booking.findById(bookingId), firstTime: false };

  // Same lock as booking creation, so a booking for these dates can't be
  // created between the clash check and the update.
  return withVehicleLock(current.vehicle, async () => {
    const pending = await Booking.findById(bookingId);
    if (!pending) return { booking: null, firstTime: false };
    if (pending.paymentStatus === "paid") return { booking: pending, firstTime: false };

    // The money is taken either way. If its 30-minute hold ran out and someone
    // else has these dates, keep it unconfirmed and flag it for an admin
    // to refund, rather than double-booking the vehicle.
    const cancelled = pending.status === "cancelled";
    const clash = cancelled || Boolean(await blocksPayment(pending));
    const update = {
      paymentStatus: "paid",
      paidAt: new Date(),
      ...(orderId && { razorpayOrderId: orderId }),
      ...(paymentId && { razorpayPaymentId: paymentId }),
    };
    if (clash) {
      const flag = cancelled ? CANCELLED_FLAG : DATES_TAKEN_FLAG;
      Object.assign(update, { isFlagged: true, reviewedByAdmin: false, $addToSet: { fraudFlags: flag } });
    } else {
      update.status = "confirmed";
    }

    const booking = await Booking.findOneAndUpdate({ _id: bookingId, paymentStatus: { $ne: "paid" } }, update, { new: true });
    if (!booking) return { booking: await Booking.findById(bookingId), firstTime: false };
    return { booking, firstTime: true, clash };
  }).then(async (result) => {
    const { booking, firstTime, clash } = result;
    if (!booking || !firstTime) return result;

    if (clash) {
      console.error(`⚠️ Booking ${booking.bookingRef} paid (${source}) but can't be confirmed; flagged for refund`);
      socket.emitToAdmins("booking:flagged", { _id: String(booking._id), bookingRef: booking.bookingRef, reason: booking.fraudFlags?.slice(-1)[0] });
    } else {
      // Lazy require: handoverController pulls in upload middleware.
      const { ensurePickupCode } = require("../controllers/handoverController");
      await settle(booking).catch((err) => console.error("❌ Earnings split failed:", err.message));
      await ensurePickupCode(booking).catch((err) => console.error("❌ Pickup code failed:", err.message));
      await recordPromoUse(booking).catch((err) => console.error("❌ Promo use not recorded:", err.message));
      await countBookingForPricing(booking).catch(() => {});
      notify.paymentSucceeded(booking, { paymentId, method });
      socket.emitToAdmins("payment:received", { _id: String(booking._id), bookingRef: booking.bookingRef, amount: booking.finalAmount, source });
    }
    socket.bookingChanged(booking, clash ? "payment_needs_review" : "paid");
    return result;
  });
}

module.exports = { markBookingPaid, DATES_TAKEN_FLAG, CANCELLED_FLAG };
