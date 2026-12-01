// Who is allowed to see a ride-share seat: its trip's driver and the
// passenger who booked it. Used by tracking, chat and the socket rooms.
const mongoose = require("mongoose");

async function rideRole(requestId, userId) {
  if (!mongoose.isValidObjectId(String(requestId))) return null;
  const { TripRequest } = require("../models/TripShare");
  const request = await TripRequest.findById(requestId).select("passenger trip status").populate("trip", "driver").lean();
  if (!request) return null;
  if (String(request.trip?.driver) === String(userId)) return { role: "driver", request };
  if (String(request.passenger) === String(userId)) return { role: "passenger", request };
  return null;
}

module.exports = { rideRole };
