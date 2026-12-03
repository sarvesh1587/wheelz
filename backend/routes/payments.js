const express = require("express");
const router = express.Router();
const { protect } = require("../middleware/auth");
const {
  createOrder,
  verifyPayment,
  appCallback,
  appReturn,
} = require("../controllers/paymentController");

// POST /api/payments/webhook (Razorpay's servers) is mounted in app.js, ahead
// of the JSON parser and the rate limiter, because it needs the raw body.

router.post("/create-order", protect, createOrder);
router.post("/verify", protect, verifyPayment);

// The mobile app's checkout runs in redirect mode (bank pages can't open as a
// popup inside a WebView). Razorpay posts the result here, with no login.
router.post("/app-callback", appCallback);
router.get("/app-return", appReturn);

module.exports = router;
