const crypto = require("crypto");
const { Booking } = require("../models/Booking");
const { blocksPayment } = require("../utils/availability");
const { getRazorpay } = require("../services/razorpay");
const { markBookingPaid } = require("../services/bookingPayments");
const socket = require("../socket");

const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");
const sameHex = (a, b) => {
  const x = Buffer.from(String(a || ""), "utf8");
  const y = Buffer.from(String(b || ""), "utf8");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

exports.createOrder = async (req, res) => {
  try {
    const { bookingId } = req.body;
    const booking = await Booking.findById(bookingId);
    if (!booking)
      return res
        .status(404)
        .json({ success: false, message: "Booking not found" });
    if (!booking.user.equals(req.user._id))
      return res.status(403).json({ success: false, message: "Not your booking" });
    if (booking.paymentStatus === "paid")
      return res.status(400).json({ success: false, message: "Booking is already paid" });
    if (booking.status === "cancelled")
      return res.status(400).json({ success: false, message: "Booking is cancelled" });
    // The 30-minute hold may have run out and someone else booked these dates.
    if (await blocksPayment(booking))
      return res.status(409).json({
        success: false,
        code: "NOT_AVAILABLE",
        message: "These dates were booked by someone else while this booking was unpaid. Please cancel it and pick other dates.",
      });
    const amountInPaise = Math.round(booking.finalAmount * 100);
    const order = await getRazorpay().orders.create({
      amount: amountInPaise,
      currency: "INR",
      receipt: `wlz_${bookingId.toString().slice(-10)}_${Date.now().toString().slice(-6)}`,
      notes: {
        bookingId: bookingId.toString(),
        userId: req.user._id.toString(),
        bookingRef: booking.bookingRef,
      },
    });
    // Remember the latest order so the webhook can find the booking even
    // without reading the order's notes.
    await Booking.updateOne({ _id: booking._id }, { razorpayOrderId: order.id });
    res.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.verifyPayment = async (req, res) => {
  try {
    const { bookingId, razorpayOrderId, razorpayPaymentId, razorpaySignature } =
      req.body;
    const expectedSignature = hmac(process.env.RAZORPAY_KEY_SECRET, razorpayOrderId + "|" + razorpayPaymentId);
    if (!sameHex(expectedSignature, razorpaySignature))
      return res
        .status(400)
        .json({ success: false, message: "Invalid signature" });

    // The order must have been created for this booking, by this user.
    const order = await getRazorpay().orders.fetch(razorpayOrderId);
    if (order.notes?.bookingId !== String(bookingId) || order.notes?.userId !== String(req.user._id))
      return res.status(400).json({ success: false, message: "Order does not match this booking" });

    // The webhook may have got here first; either way only one of them
    // confirms the booking and sends the emails.
    const { booking, firstTime } = await markBookingPaid(bookingId, {
      orderId: razorpayOrderId,
      paymentId: razorpayPaymentId,
      source: "verify",
    });
    if (!booking) return res.status(404).json({ success: false, message: "Booking not found" });
    res.json({ success: true, message: firstTime ? "Payment verified!" : "Payment already verified", booking });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
};

// ─── Razorpay webhook ───────────────────────────────────────────────────────
// Razorpay calls this from its servers when a payment is captured, so a
// booking gets confirmed even if the customer closed the tab before the
// browser could call /verify. Set it up in the Razorpay dashboard:
//   URL:    https://<api host>/api/payments/webhook
//   Events: payment.captured, order.paid, payment.failed,
//           refund.processed, refund.failed
//   Secret: the same value as RAZORPAY_WEBHOOK_SECRET
// The route gets the raw body (see app.js), which the signature is made over.

// Which booking or ride-share seat a Razorpay order was for.
async function orderTarget(orderEntity, orderId) {
  let notes = orderEntity?.notes;
  if (!notes?.bookingId && !notes?.requestId && orderId) {
    const booking = await Booking.findOne({ razorpayOrderId: orderId }).select("_id").lean();
    if (booking) return { bookingId: String(booking._id) };
    try {
      notes = (await getRazorpay().orders.fetch(orderId)).notes;
    } catch (err) {
      console.error("❌ Webhook: could not fetch order", orderId, err.message);
    }
  }
  if (notes?.bookingId) return { bookingId: notes.bookingId };
  if (notes?.requestId) return { requestId: notes.requestId };
  return {};
}

// ─── Mobile app redirect checkout ───────────────────────────────────────────
// Net banking and wallets open the bank's page as a popup, which a WebView
// can't do, so the app uses Razorpay's redirect mode. Razorpay POSTs the
// result here; we bounce it to a GET URL the app watches for and reads. Nothing
// is trusted here: the app then calls /verify (or the ride-share verify),
// which checks the signature, and the webhook confirms the payment anyway.
const pick = (v) => (typeof v === "string" ? v.slice(0, 200) : "");
exports.appCallback = (req, res) => {
  const b = req.body || {};
  const q = new URLSearchParams();
  if (b.razorpay_payment_id && b.razorpay_signature) {
    q.set("status", "success");
    q.set("razorpay_payment_id", pick(b.razorpay_payment_id));
    q.set("razorpay_order_id", pick(b.razorpay_order_id));
    q.set("razorpay_signature", pick(b.razorpay_signature));
  } else {
    const err = (b.error && typeof b.error === "object" ? b.error : null) || {};
    q.set("status", "failed");
    q.set("message", pick(err.description || b["error[description]"]) || "Payment failed");
  }
  res.redirect(303, `/api/payments/app-return?${q}`);
};

exports.appReturn = (req, res) => {
  res
    .type("html")
    .send(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><p style="font-family:sans-serif;text-align:center;margin-top:40vh">Returning to Wheelz…</p>',
    );
};

exports.webhook = async (req, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    console.error("❌ Razorpay webhook called but RAZORPAY_WEBHOOK_SECRET is not set");
    return res.status(503).json({ success: false, message: "Webhook not configured" });
  }
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body || {}));
  if (!sameHex(hmac(secret, raw), req.get("x-razorpay-signature")))
    return res.status(400).json({ success: false, message: "Invalid signature" });

  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ success: false, message: "Bad JSON" });
  }

  try {
    const payment = event.payload?.payment?.entity;
    const order = event.payload?.order?.entity;
    const orderId = order?.id || payment?.order_id;

    if (event.event === "payment.captured" || event.event === "order.paid") {
      const target = await orderTarget(order, orderId);
      if (target.bookingId) {
        await markBookingPaid(target.bookingId, { orderId, paymentId: payment?.id, method: payment?.method || "Razorpay", source: "webhook" });
      } else if (target.requestId) {
        const { markRideRequestPaid } = require("./tripShareController");
        await markRideRequestPaid(target.requestId, { orderId, paymentId: payment?.id });
      } else {
        console.warn("⚠️ Webhook: no booking for order", orderId);
      }
    } else if (event.event === "payment.failed") {
      const target = await orderTarget(order, orderId);
      if (target.bookingId) {
        const booking = await Booking.findById(target.bookingId).select("user").lean();
        if (booking)
          socket.emitToUser(booking.user, "payment:failed", {
            bookingId: target.bookingId,
            reason: payment?.error_description || "Payment failed",
          });
      }
    }
    if (event.event === "refund.processed" || event.event === "refund.failed") {
      const refund = event.payload?.refund?.entity;
      if (refund?.id) {
        const processed = event.event === "refund.processed";
        const booking = await Booking.findOneAndUpdate(
          { "refund.id": refund.id },
          processed
            ? { "refund.status": "processed", "refund.processedAt": new Date() }
            : { "refund.status": "failed", isFlagged: true, reviewedByAdmin: false, $addToSet: { fraudFlags: "Razorpay refund failed — refund by hand" } },
          { new: true },
        );
        if (booking && !processed)
          socket.emitToAdmins("booking:flagged", { _id: String(booking._id), bookingRef: booking.bookingRef, reason: "Razorpay refund failed" });
      }
    }
    // Anything else is acknowledged and ignored.
    res.json({ success: true });
  } catch (err) {
    // A 5xx makes Razorpay retry later, which is what we want for a DB blip.
    console.error("❌ Webhook handling failed:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};
