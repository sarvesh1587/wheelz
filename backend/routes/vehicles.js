const express = require("express");
const router = express.Router();
const {
  getVehicles,
  getVehicle,
  createVehicle,
  updateVehicle,
  deleteVehicle,
  checkAvailability,
  getCategoryStats,
  getVendorVehicles,
  getVehicleImage,
} = require("../controllers/vehicleController");
const { protect, authorize, optionalAuth } = require("../middleware/auth");

// Public routes
router.get("/", optionalAuth, getVehicles);
router.get("/stats/categories", getCategoryStats);
router.get("/:id", optionalAuth, getVehicle);
router.get("/:id/availability", checkAvailability);
router.get("/:id/images/:index", getVehicleImage);

// A vendor's own vehicles (must stay above "/:id" routes that take params).
router.get(
  "/vendor/my-vehicles",
  protect,
  authorize("vendor"),
  getVendorVehicles,
);

// Admins, and vendors an admin has approved (checked in the controller).
router.post("/", protect, authorize("admin", "vendor"), createVehicle);

// Vendors only their own vehicles (checked in the controller).
router.put("/:id", protect, authorize("admin", "vendor"), updateVehicle);

// Admin only - delete vehicle
router.delete("/:id", protect, authorize("admin"), deleteVehicle);

module.exports = router;
