/**
 * Rate Limiter Middleware
 * File: backend/middleware/rateLimiter.js
 *
 * apiLimiter, aiLimiter and paymentLimiter are mounted in app.js; the auth
 * limiters are mounted once each, in routes/auth.js. Tests skip limits.
 */

const expressRateLimit = require("express-rate-limit");
const rateLimit = (opts) => expressRateLimit({ skip: () => process.env.NODE_ENV === "test", ...opts });

// ─── Shared message format ────────────────────────────────────────────────────

function limitMessage(windowMinutes, max) {
  return {
    success: false,
    message: `Too many requests. Please try again after ${windowMinutes} minutes.`,
    retryAfter: windowMinutes,
  };
}

// ─── Global API limiter — all routes ─────────────────────────────────────────
// 1000 writes per 15 min per IP (reads are not limited here)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(15, 1000),
  skip: (req) => req.method === "GET" || process.env.NODE_ENV === "test",
});

// ─── AI limiter — chatbot, smart search, trip planner ────────────────────────
// These call Gemini, which is billed; 40 calls per 15 min per IP
const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(15, 40),
  skip: (req) => req.method === "GET" || process.env.NODE_ENV === "test",
});

// ─── Auth limiter — register, forgot password ─────────────────────────────────
// 20 requests per 15 min per IP
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(15, 20),
  keyGenerator: (req) => req.ip,
});

// ─── Google sign-in from the app — its own budget, so a few tries ─────────────
// (each one is 3 requests) don't use up the register/forgot-password limit.
const googleAppLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(15, 60),
  keyGenerator: (req) => req.ip,
});

// ─── Login limiter — strict, per IP ──────────────────────────────────────────
// 10 attempts per 15 min per IP
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(15, 10),
  keyGenerator: (req) => req.ip,
  handler: (req, res) => {
    console.warn(`⚠️  Login rate limit hit for IP: ${req.ip}`);
    res.status(429).json({
      success: false,
      message: "Too many login attempts. Please try again in 15 minutes.",
      retryAfter: 15,
    });
  },
});

// ─── Password reset limiter ───────────────────────────────────────────────────
// 5 requests per hour per IP
const resetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(60, 5),
});

// ─── Payment limiter ──────────────────────────────────────────────────────────
// 30 requests per 15 min per IP
const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(15, 30),
});

// ─── Search limiter — prevent scraping ───────────────────────────────────────
// 100 requests per 5 min
const searchLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(5, 100),
});

// ─── Upload limiter ───────────────────────────────────────────────────────────
const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: limitMessage(60, 20),
});

module.exports = {
  apiLimiter,
  aiLimiter,
  authLimiter,
  googleAppLimiter,
  loginLimiter,
  resetLimiter,
  paymentLimiter,
  searchLimiter,
  uploadLimiter,
};
