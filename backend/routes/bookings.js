const express = require("express");
const bookingRouter = express.Router();
const {
  createBooking,
  getBookings,
  getBooking,
  cancelBooking,
  cancelQuote,
  processPayment,
  getMyStats,
  getVendorBookings,
} = require("../controllers/bookingController");
const { protect, authorize } = require("../middleware/auth");
const requireKYC = require("../middleware/requireKYC");
const handover = require("../controllers/handoverController");
const { photos } = require("../middleware/uploadHandover");
const { uploadLimiter } = require("../middleware/rateLimiter");

// All routes require authentication
bookingRouter.use(protect);

// Booking creation with KYC check
bookingRouter.post("/", requireKYC, createBooking);
bookingRouter.get("/", getBookings);
bookingRouter.get("/my-stats", getMyStats);
bookingRouter.get("/:id", getBooking);
bookingRouter.get("/:id/cancel-quote", cancelQuote);
bookingRouter.put("/:id/cancel", cancelBooking);
bookingRouter.put("/:id/payment", authorize("admin"), processPayment);

// Pickup / return handover and disputes (see controllers/handoverController.js).
// checkAccess runs before the upload so strangers can't push photos to
// Cloudinary against someone else's booking.
bookingRouter.get("/:id/handover", handover.getHandover);
bookingRouter.post("/:id/pickup", handover.checkAccess, uploadLimiter, photos, handover.recordPickup);
bookingRouter.post("/:id/return", handover.checkAccess, uploadLimiter, photos, handover.recordReturn);
bookingRouter.post("/:id/acknowledge", handover.checkAccess, uploadLimiter, photos, handover.acknowledge);
bookingRouter.post("/:id/disputes", handover.checkAccess, uploadLimiter, photos, handover.openDispute);
bookingRouter.post("/:id/disputes/:disputeId/respond", handover.checkAccess, uploadLimiter, photos, handover.respondToDispute);

// Vendor route
bookingRouter.get(
  "/vendor/my-bookings",
  authorize("vendor"),
  getVendorBookings,
);

module.exports = bookingRouter;
