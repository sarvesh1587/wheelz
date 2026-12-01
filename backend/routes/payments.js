const express = require("express");
const router = express.Router();
const { protect } = require("../middleware/auth");
const {
  createOrder,
  verifyPayment,
} = require("../controllers/paymentController");

// POST /api/payments/webhook (Razorpay's servers) is mounted in app.js, ahead
// of the JSON parser and the rate limiter, because it needs the raw body.

router.post("/create-order", protect, createOrder);
router.post("/verify", protect, verifyPayment);

module.exports = router;
