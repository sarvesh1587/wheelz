// One place that turns errors into responses. Every route's thrown or
// rejected error ends up here (see express-async-errors in app.js).
const mongoose = require("mongoose");

class AppError extends Error {
  constructor(statusCode, message, code) {
    super(message);
    this.statusCode = statusCode;
    if (code) this.code = code;
  }
}

function notFound(req, res) {
  res.status(404).json({ success: false, message: `Route ${req.originalUrl} not found` });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let status = err.statusCode || err.status || 500;
  let message = err.message || "Internal Server Error";

  if (err instanceof mongoose.Error.CastError) {
    // e.g. GET /api/bookings/abc: a bad id is the client's mistake, not a crash.
    status = 400;
    message = `Invalid ${err.path === "_id" ? "id" : err.path}`;
  } else if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    message = Object.values(err.errors).map((e) => e.message).join(", ");
  } else if (err.code === 11000) {
    status = 409;
    message = `That ${Object.keys(err.keyValue || {})[0] || "value"} is already in use`;
  } else if (err.name === "MulterError" || /Only JPG|file type/i.test(message)) {
    status = 400;
  } else if (err.type === "entity.parse.failed") {
    status = 400;
    message = "Request body is not valid JSON";
  }

  if (status >= 500) {
    console.error("Unhandled error:", req.method, req.originalUrl, err.stack || err);
    // Don't leak database or stack details to the client in production.
    if (process.env.NODE_ENV === "production") message = "Something went wrong. Please try again.";
  }
  if (res.headersSent) return;
  res.status(status).json({ success: false, ...(err.code && typeof err.code === "string" && { code: err.code }), message });
}

module.exports = { AppError, errorHandler, notFound };
