// Real-time updates over Socket.IO.
//
// Rooms:
//   user:<id>        every tab a signed-in user has open (booking/payment status)
//   admins           every signed-in admin (payment alerts, flagged bookings)
//   vehicle:<id>     anyone looking at a vehicle (its booked dates changed)
//   ride:<requestId> the driver and passenger of a ride-share seat (live location, chat)
//
// Controllers call the emit helpers below and move on; they do nothing until
// init() has run, so scripts and tests that never start a server are fine.
const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("./models/User");
const { jwtSecret } = require("./config/env");
const { issuedBeforePasswordChange } = require("./middleware/auth");
const { rideRole } = require("./utils/rideAccess");

let io = null;
const validId = (id) => typeof id === "string" && mongoose.isValidObjectId(id);

// The signed-in user for a handshake token, or null for a guest.
async function userFromToken(token) {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, jwtSecret());
    const user = await User.findById(decoded.id).select("_id role isActive passwordChangedAt").lean();
    if (!user || user.isActive === false || issuedBeforePasswordChange(user, decoded)) return null;
    return user;
  } catch {
    return null;
  }
}

function init(httpServer, { origin = true } = {}) {
  io = new Server(httpServer, {
    cors: { origin, credentials: true },
    // Render's free plan sleeps; let clients ride out slow wake-ups.
    pingTimeout: 30000,
  });

  io.use(async (socket, next) => {
    socket.data.user = await userFromToken(socket.handshake.auth?.token);
    next();
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    if (user) {
      socket.join(`user:${user._id}`);
      if (user.role === "admin") socket.join("admins");
    }

    // Anyone (guests too) can follow a vehicle's availability.
    socket.on("vehicle:watch", (vehicleId) => validId(vehicleId) && socket.join(`vehicle:${vehicleId}`));
    socket.on("vehicle:unwatch", (vehicleId) => validId(vehicleId) && socket.leave(`vehicle:${vehicleId}`));

    // Ride-share rooms are only for that seat's driver and passenger.
    socket.on("ride:join", async (requestId, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      if (!user || !validId(requestId)) return reply({ ok: false, message: "Not allowed" });
      try {
        const who = await rideRole(requestId, user._id);
        if (!who) return reply({ ok: false, message: "Not allowed" });
        socket.join(`ride:${requestId}`);
        reply({ ok: true, role: who.role });
      } catch (err) {
        reply({ ok: false, message: err.message });
      }
    });
    socket.on("ride:leave", (requestId) => validId(requestId) && socket.leave(`ride:${requestId}`));

    // The driver streams GPS fixes here instead of POSTing every 10 seconds.
    socket.on("ride:location", async (payload = {}, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      if (!user) return reply({ ok: false, message: "Not signed in" });
      try {
        const { saveDriverLocation } = require("./controllers/trackingController");
        const result = await saveDriverLocation(user._id, payload);
        reply(result.ok ? { ok: true } : { ok: false, message: result.message });
      } catch (err) {
        reply({ ok: false, message: err.message });
      }
    });
  });

  return io;
}

const emit = (room, event, data) => {
  if (io && room) io.to(room).emit(event, data);
};
const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : null);

const emitToUser = (userId, event, data) => idOf(userId) && emit(`user:${idOf(userId)}`, event, data);
const emitToAdmins = (event, data) => emit("admins", event, data);
const emitToVehicle = (vehicleId, event, data) => idOf(vehicleId) && emit(`vehicle:${idOf(vehicleId)}`, event, data);
const emitToRide = (requestId, event, data) => idOf(requestId) && emit(`ride:${idOf(requestId)}`, event, data);

// A booking changed: tell its customer and vendor, and refresh anyone looking
// at the vehicle's calendar. Only ids and statuses go out, never contact info.
function bookingChanged(booking, reason, vendorId) {
  if (!booking) return;
  const summary = {
    _id: String(booking._id),
    bookingRef: booking.bookingRef,
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    vehicle: idOf(booking.vehicle),
    startDate: booking.startDate,
    endDate: booking.endDate,
    reason,
  };
  emitToUser(booking.user, "booking:updated", summary);
  const vendor = vendorId || booking.vendor || booking.vehicle?.vendor;
  if (vendor && idOf(vendor) !== idOf(booking.user)) emitToUser(vendor, "booking:updated", summary);
  emitToVehicle(booking.vehicle, "vehicle:availability", { vehicle: summary.vehicle, reason });
}

function close() {
  if (io) io.close();
  io = null;
}

module.exports = { init, close, emitToUser, emitToAdmins, emitToVehicle, emitToRide, bookingChanged, getIO: () => io };
