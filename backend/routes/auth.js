const express = require("express");
const router = express.Router();
const {
  register,
  login,
  getMe,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  googleLogin,
  googleAppStart,
  googleAppCallback,
  googleAppExchange,
  deleteAccount,
} = require("../controllers/authController");
const { protect } = require("../middleware/auth");
const {
  loginLimiter,
  authLimiter,
  resetLimiter,
  googleAppLimiter,
} = require("../middleware/rateLimiter");
const {
  validateRegister,
  validateLogin,
  validateForgotPassword,
  validateResetPassword,
  validateChangePassword,
  validateUpdateProfile,
} = require("../middleware/validate");

router.post("/register", authLimiter, validateRegister, register);
router.post("/login", loginLimiter, validateLogin, login);
router.post(
  "/forgot-password",
  resetLimiter,
  validateForgotPassword,
  forgotPassword,
);
router.post(
  "/reset-password/:token",
  resetLimiter,
  validateResetPassword,
  resetPassword,
);
router.post("/google/google-login", googleLogin);
// Mobile app: Google sign-in through the phone's browser (see authController).
router.get("/google/app", googleAppLimiter, googleAppStart);
router.post("/google/app/callback", googleAppLimiter, googleAppCallback);
router.post("/google/app/exchange", googleAppLimiter, googleAppExchange);
router.get("/me", protect, getMe);
router.put("/profile", protect, validateUpdateProfile, updateProfile);
router.put("/change-password", protect, validateChangePassword, changePassword);
router.delete("/me", protect, authLimiter, deleteAccount);

module.exports = router;
