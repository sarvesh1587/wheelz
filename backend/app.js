// The Express app, without a database connection or a listening port, so the
// tests can load it. server.js connects MongoDB, starts HTTP and Socket.IO.
require("dotenv").config();
// Express 4 does not catch a rejected promise from an async handler, and Node
// exits on an unhandled rejection, so one bad request could restart the API.
// This patches Express so those errors reach the error handler below.
require("express-async-errors");
require("./config/env").checkEnv();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");
const compression = require("compression");
const { errorHandler, notFound } = require("./middleware/errorHandler");
const { apiLimiter, aiLimiter, paymentLimiter } = require("./middleware/rateLimiter");

const app = express();
// Render sits behind Cloudflare and its own load balancer, so requests
// arrive as "client, cloudflare, render-lb". Trusting exactly those 3 hops
// makes req.ip the visitor (and ignores any X-Forwarded-For a client fakes);
// without it every user shared one rate-limit bucket. Measured Nov 2026.
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS) || 3);

// ─── Security Middleware ────────────────────────────────────────────────────
app.use(helmet());

// CORS_ORIGINS is a comma-separated list (e.g. https://wheelz-sand.vercel.app).
// Until it is set every origin is allowed, as before.
const allowedOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const corsOrigin = allowedOrigins.length
  ? (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin))
  : true;
app.set("corsOrigin", corsOrigin);
app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// Gzip JSON responses; vehicle lists shrink several times over the wire.
app.use(compression());

// ─── Razorpay webhook ───────────────────────────────────────────────────────
// Before the JSON parser (the signature is over the raw bytes) and before the
// rate limiter (Razorpay retries from a few IPs and must never be throttled).
app.post(
  "/api/payments/webhook",
  express.raw({ type: "*/*", limit: "1mb" }),
  require("./controllers/paymentController").webhook,
);

// ─── Body Parsing ───────────────────────────────────────────────────────────
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// ─── Logging ────────────────────────────────────────────────────────────────
if (process.env.NODE_ENV === "development") {
  app.use(morgan("dev"));
}

// Local uploads/ used to be served here publicly, which exposed old KYC files
// (Aadhaar, licence). Uploads now go to Cloudinary as private files, and
// Render wipes uploads/ on every deploy, so nothing is served from disk.

// ─── Routes ─────────────────────────────────────────────────────────────────
// Per-route limiters (login, register, reset) live in routes/auth.js.
app.use("/api", apiLimiter);
app.use("/api/ai", aiLimiter);
app.use("/api/trip-planner", aiLimiter);
app.use("/api/chatbot", aiLimiter);
app.use("/api/payments", paymentLimiter);

app.use("/api/vendor", require("./routes/vendor"));
app.use("/api/auth", require("./routes/auth"));
app.use("/api/users", require("./routes/users"));
app.use("/api/vehicles", require("./routes/vehicles"));
app.use("/api/bookings", require("./routes/bookings"));
app.use("/api/payments", require("./routes/payments"));
app.use("/api/reviews", require("./routes/reviewRoutes"));
app.use("/api/admin", require("./routes/admin"));
app.use("/api/ai", require("./routes/ai"));
app.use("/api/wishlist", require("./routes/wishlist"));
app.use("/api/notifications", require("./routes/notifications"));
app.use("/api/kyc", require("./routes/kycRoutes"));
app.use("/api/chatbot", require("./routes/chatbotRoutes"));
app.use("/api/trip-planner", require("./routes/tripPlanner"));
app.use("/api/rideshare", require("./routes/tripShare"));
app.use("/api/promo", require("./routes/promo"));
app.use("/api/tracking", require("./routes/tracking"));

// ─── Health Check ───────────────────────────────────────────────────────────
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "Wheelz API is running",
    timestamp: new Date(),
  });
});

app.use(notFound);
app.use(errorHandler);

module.exports = app;
