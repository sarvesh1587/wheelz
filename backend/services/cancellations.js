// Cancelling a booking, with a refund through Razorpay when it was paid.
//
// Policy (change the numbers here):
//   - 24 hours or more before pickup: full refund
//   - less than 24 hours before pickup: half refunded
//   - after pickup the ride can't be cancelled (handled by the caller)
//   - an admin cancelling always refunds in full
// Unpaid bookings are simply cancelled. Bookings marked paid by an admin
// (cash) are cancelled and flagged so the admin returns the money by hand.
const { Booking } = require("../models/Booking");
const User = require("../models/User");
const { getRazorpay } = require("./razorpay");
const { releasePromoUse } = require("./promos");
const notify = require("./notify");
const socket = require("../socket");
const { AppError } = require("../middleware/errorHandler");

const FULL_REFUND_HOURS = 24;
const LATE_REFUND_PERCENT = 50;

function refundFor(booking, { byAdmin = false, now = new Date() } = {}) {
  if (booking.paymentStatus !== "paid") return { amount: 0, percent: 0 };
  const hoursToPickup = (new Date(booking.startDate) - now) / 3600000;
  const percent = byAdmin || hoursToPickup >= FULL_REFUND_HOURS ? 100 : LATE_REFUND_PERCENT;
  return { percent, amount: Math.round(((booking.finalAmount || 0) * percent) / 100 * 100) / 100 };
}

async function cancelBooking(bookingId, { by, byAdmin = false, reason } = {}) {
  // Claim the booking so two clicks can't refund twice.
  const booking = await Booking.findOneAndUpdate(
    { _id: bookingId, status: { $in: ["pending", "confirmed"] }, "refund.status": { $ne: "processing" } },
    { $set: { "refund.status": "processing" } },
    { new: true },
  );
  if (!booking) {
    const current = await Booking.findById(bookingId).select("status");
    if (!current) throw new AppError(404, "Not found");
    if (current.status === "cancelled") return { booking: current, alreadyCancelled: true };
    if (["active", "completed"].includes(current.status))
      throw new AppError(400, `A ${current.status === "active" ? "started" : "finished"} ride can't be cancelled`);
    throw new AppError(409, "This booking is already being cancelled");
  }

  const { amount, percent } = refundFor(booking, { byAdmin });
  const update = {
    status: "cancelled",
    cancelledAt: new Date(),
    cancellationReason: reason || (byAdmin ? "Cancelled by admin" : "Cancelled by customer"),
  };

  try {
    if (amount > 0 && booking.razorpayPaymentId) {
      const refund = await getRazorpay().payments.refund(booking.razorpayPaymentId, {
        amount: Math.round(amount * 100),
        speed: "normal",
        notes: { bookingId: String(booking._id), bookingRef: booking.bookingRef || "" },
      });
      Object.assign(update, {
        refund: { status: "requested", id: refund.id, amount, percent, requestedAt: new Date() },
        paymentStatus: "refunded",
      });
    } else if (amount > 0) {
      // Paid outside Razorpay: nothing to refund automatically.
      Object.assign(update, {
        refund: { status: "manual", amount, percent, requestedAt: new Date() },
        isFlagged: true,
        reviewedByAdmin: false,
        $addToSet: { fraudFlags: `Cancelled after an offline payment — refund ₹${amount} by hand` },
      });
    } else {
      update.$unset = { refund: 1 }; // unpaid: nothing to refund
    }
  } catch (err) {
    await Booking.updateOne({ _id: booking._id }, { $unset: { refund: 1 } });
    console.error("❌ Refund failed for", booking.bookingRef, err?.error?.description || err.message);
    throw new AppError(502, "We couldn't start your refund right now, so the booking is still active. Please try again in a few minutes.");
  }

  // Vendor earnings for a cancelled booking drop to nothing (see utils/earnings.js
  // stage "cancelled"); the split fields are cleared so totals stay honest.
  if (booking.paymentStatus === "paid" && !booking.payout) {
    Object.assign(update, { commissionAmount: 0, vendorEarning: 0 });
  }

  const cancelled = await Booking.findByIdAndUpdate(booking._id, update, { new: true });
  await releasePromoUse(cancelled).catch(() => {});
  if (!byAdmin && by) await User.updateOne({ _id: by }, { $inc: { cancellationCount: 1 } }).catch(() => {});
  if (booking.payout)
    socket.emitToAdmins("booking:flagged", { _id: String(booking._id), bookingRef: booking.bookingRef, reason: "Cancelled after the vendor was already paid out" });

  notify.bookingCancelled(cancelled);
  socket.bookingChanged(cancelled, "cancelled");
  return { booking: cancelled, refund: cancelled.refund };
}

module.exports = { cancelBooking, refundFor, FULL_REFUND_HOURS, LATE_REFUND_PERCENT };
