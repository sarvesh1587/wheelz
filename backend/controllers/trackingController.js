/**
 * Live Tracking Controller
 * File: backend/controllers/trackingController.js
 */

const mongoose = require("mongoose");
const Location = require("../models/Location");
const { TripRequest } = require("../models/TripShare");
const { emitToRide } = require("../socket");
const { rideRole } = require("../utils/rideAccess");

// Live location is personal-safety data: only the seat's driver and passenger
// may read it, and only the driver may change or stop it.
async function requireRole(req, res, requestId, roles) {
  const who = await rideRole(requestId, req.user._id);
  if (!who || (roles && !roles.includes(who.role))) {
    res.status(403).json({ success: false, message: "Not allowed for this ride" });
    return null;
  }
  return who;
}

// ─── UPDATE DRIVER LOCATION ──────────────────────────────────────────────────

// Saves a GPS fix from the trip's driver and pushes it to the ride's room.
// Shared by the REST route and the "ride:location" socket event.
async function saveDriverLocation(userId, body = {}) {
  const { requestId, latitude, longitude, speed, heading, batteryLevel, accuracy } = body;
  if (latitude == null || longitude == null || isNaN(latitude) || isNaN(longitude))
    return { ok: false, status: 400, message: "Latitude and longitude required" };
  if (!mongoose.isValidObjectId(requestId)) return { ok: false, status: 400, message: "Invalid request" };

  const request = await TripRequest.findById(requestId).populate("trip");
  if (!request || !request.trip) return { ok: false, status: 404, message: "Request not found" };
  if (String(request.trip.driver) !== String(userId))
    return { ok: false, status: 403, message: "Only driver can update location" };

  const at = new Date();
  const location = await Location.findOneAndUpdate(
    { requestId },
    {
      tripId: request.trip._id,
      driver: userId,
      latitude,
      longitude,
      speed: speed || 0,
      heading: heading || 0,
      batteryLevel,
      accuracy,
      $push: { route: { latitude, longitude, timestamp: at } },
      updatedAt: at,
    },
    { upsert: true, new: true },
  );

  emitToRide(requestId, "ride:location", {
    requestId: String(requestId),
    latitude: Number(latitude),
    longitude: Number(longitude),
    speed: speed || 0,
    heading: heading || 0,
    at,
  });
  return { ok: true, location };
}
exports.saveDriverLocation = saveDriverLocation;

exports.updateLocation = async (req, res) => {
  try {
    const result = await saveDriverLocation(req.user._id, req.body);
    if (!result.ok) return res.status(result.status).json({ success: false, message: result.message });
    res.json({ success: true, location: result.location });
  } catch (err) {
    console.error("Update location error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── GET DRIVER LOCATION ─────────────────────────────────────────────────────

exports.getLocation = async (req, res) => {
  try {
    const { requestId } = req.params;
    if (!(await requireRole(req, res, requestId))) return;

    const location = await Location.findOne({ requestId });
    if (!location) {
      return res
        .status(404)
        .json({ success: false, message: "Location not available yet" });
    }

    res.json({ success: true, location });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── SET PICKUP/DROP POINTS ──────────────────────────────────────────────────

exports.setWaypoints = async (req, res) => {
  try {
    const { requestId, pickupLat, pickupLng, dropLat, dropLng } = req.body;
    if (!(await requireRole(req, res, requestId, ["driver", "passenger"]))) return;

    const location = await Location.findOneAndUpdate(
      { requestId },
      { pickupLat, pickupLng, dropLat, dropLng },
      { upsert: true, new: true },
    );

    res.json({ success: true, location });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── STOP TRACKING ───────────────────────────────────────────────────────────

exports.stopTracking = async (req, res) => {
  try {
    const { requestId } = req.params;
    if (!(await requireRole(req, res, requestId, ["driver"]))) return;

    await Location.findOneAndUpdate({ requestId }, { isActive: false });

    res.json({ success: true, message: "Tracking stopped" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
