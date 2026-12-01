// Whether a vehicle is free for a time range, worked out from real bookings.
const crypto = require("crypto");
const mongoose = require("mongoose");
const { Booking } = require("../models/Booking");

// An unpaid booking holds its dates this long so two people can't book and
// pay for the same slot; after that it stops blocking others.
const HOLD_MINUTES = 30;

// Bookings that currently block their dates: paid/confirmed ones, plus fresh
// unpaid ones still inside the hold window.
function blockingFilter(now = new Date()) {
  return {
    status: { $nin: ["cancelled", "completed"] },
    paymentStatus: { $ne: "refunded" },
    $or: [
      { paymentStatus: "paid" },
      { status: { $in: ["confirmed", "active"] } },
      { createdAt: { $gt: new Date(now - HOLD_MINUTES * 60 * 1000) } },
    ],
  };
}

// The time a rental actually occupies the vehicle. Hourly rentals run from
// the pickup time for their hours; a range with no length counts as that day.
function rentalRange({ startDate, endDate, rentalType, hours }) {
  const start = new Date(startDate);
  let end = endDate ? new Date(endDate) : new Date(start);
  if (rentalType === "hourly" && Number(hours) > 0) end = new Date(start.getTime() + Number(hours) * 3600 * 1000);
  if (!(end > start)) end = new Date(start.getTime() + 24 * 3600 * 1000);
  return { start, end };
}

// Blocking bookings that overlap [start, end), ignoring `excludeId`.
// `createdBefore` limits it to bookings made earlier, which decides who wins
// when two requests arrive together.
function findConflicts(vehicleId, start, end, { excludeId, createdBefore } = {}) {
  const query = {
    vehicle: vehicleId,
    startDate: { $lt: end },
    endDate: { $gt: start },
    ...blockingFilter(),
  };
  if (excludeId) query._id = { $ne: excludeId };
  if (createdBefore) query.createdAt = { $lt: createdBefore };
  return Booking.find(query).select("startDate endDate status paymentStatus createdAt").lean();
}

const findConflict = async (...args) => (await findConflicts(...args))[0] || null;

// Can this existing booking still be paid for? Not if a paid/confirmed booking
// overlaps it, or an unpaid one that was made before it is still holding.
async function blocksPayment(booking) {
  const { start, end } = rentalRange(booking);
  const others = await findConflicts(booking.vehicle?._id || booking.vehicle, start, end, { excludeId: booking._id });
  return (
    others.find(
      (o) => o.paymentStatus === "paid" || ["confirmed", "active"].includes(o.status) || o.createdAt < booking.createdAt,
    ) || null
  );
}

// Upcoming blocked ranges for a vehicle (no customer details), for calendars.
async function bookedRanges(vehicleId, days = 120) {
  const now = new Date();
  const until = new Date(now.getTime() + days * 24 * 3600 * 1000);
  const list = await Booking.find({ vehicle: vehicleId, endDate: { $gt: now }, startDate: { $lt: until }, ...blockingFilter(now) })
    .select("startDate endDate")
    .sort({ startDate: 1 })
    .lean();
  return list.map((b) => ({ startDate: b.startDate, endDate: b.endDate }));
}

// ─── Per-vehicle lock ───────────────────────────────────────────────────────
// "Check for a clash, then insert" is two steps, so two requests for the same
// dates could both pass the check. Every step that claims a vehicle's dates
// (creating a booking, marking one paid) runs inside this lock, one at a time
// per vehicle. It is a small document keyed by the vehicle id: inserting it
// claims the lock, a duplicate-key error means someone else holds it. It
// expires on its own so a crashed request can't block a vehicle for long, and
// it needs no replica set (unlike transactions), so local MongoDB works too.
const LOCK_TTL_MS = 15 * 1000;
const LockSchema = new mongoose.Schema(
  { _id: String, token: String, expiresAt: { type: Date, index: { expires: 60 } } },
  { versionKey: false },
);
const VehicleLock = mongoose.models.VehicleLock || mongoose.model("VehicleLock", LockSchema, "vehiclelocks");

class VehicleBusyError extends Error {
  constructor() {
    super("This vehicle is being booked by someone else right now. Please try again.");
    this.code = "VEHICLE_BUSY";
    this.statusCode = 409;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withVehicleLock(vehicleId, fn, { waitMs = 8000 } = {}) {
  const key = String(vehicleId?._id || vehicleId);
  const token = crypto.randomUUID();
  const giveUpAt = Date.now() + waitMs;
  for (let attempt = 0; ; attempt++) {
    const now = new Date();
    try {
      // Matches only a missing or expired lock; a held one makes the upsert
      // try to insert a second document with the same _id and fail.
      await VehicleLock.findOneAndUpdate(
        { _id: key, expiresAt: { $lt: now } },
        { $set: { token, expiresAt: new Date(now.getTime() + LOCK_TTL_MS) } },
        { upsert: true },
      );
      break;
    } catch (err) {
      if (err.code !== 11000) throw err;
      if (Date.now() > giveUpAt) throw new VehicleBusyError();
      await sleep(25 + Math.random() * 50 * Math.min(attempt + 1, 6));
    }
  }
  try {
    return await fn();
  } finally {
    await VehicleLock.deleteOne({ _id: key, token }).catch(() => {});
  }
}

// The same lock for anything else that must not run twice at once.
const withLock = withVehicleLock;

module.exports = { HOLD_MINUTES, withVehicleLock, withLock, VehicleBusyError, VehicleLock, rentalRange, findConflict, findConflicts, blocksPayment, bookedRanges };
