const express = require("express");
const usersRouter = express.Router();
const { protect } = require("../middleware/auth");
const User = require("../models/User");

// Another user's public card: name and avatar only. Contact details, KYC and
// bank details are never shown to other users (vendor ids are public in every
// vehicle listing, so this used to expose every vendor's private data).
usersRouter.get("/profile/:id", protect, async (req, res) => {
  const user = await User.findById(req.params.id).select("name avatar role isVendorApproved createdAt").lean();
  if (!user)
    return res.status(404).json({ success: false, message: "User not found" });
  res.json({
    success: true,
    user: {
      _id: user._id,
      name: user.name,
      avatar: user.avatar,
      role: user.role === "vendor" && user.isVendorApproved ? "vendor" : user.role === "admin" ? "admin" : "customer",
      memberSince: user.createdAt,
    },
  });
});

module.exports = usersRouter;
