const express = require("express");
const router = express.Router();
const { protect, authorize, optionalAuth } = require("../middleware/auth");
const { registerVendor, getEarnings } = require("../controllers/vendorController");

// Vendor sign-up from /vendor/register (approved later by an admin). Signed-in
// customers can send their token to convert their own account.
router.post("/register", optionalAuth, registerVendor);

// Vendor's own earnings and payouts.
router.get("/earnings", protect, authorize("vendor"), getEarnings);

// Vehicle routes live in routes/vehicles.js only (this file used to repeat
// them with different permissions).

module.exports = router;
