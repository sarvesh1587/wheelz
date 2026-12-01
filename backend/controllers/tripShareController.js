/**
 * TripShare Controller - COMPLETE WITH PRICE NEGOTIATION
 * File: backend/controllers/tripShareController.js
 */

const { TripShare, TripRequest } = require("../models/TripShare");
const { Booking } = require("../models/Booking");
const User = require("../models/User");
const Vehicle = require("../models/Vehicle");
const crypto = require("crypto");
const { emitToUser, emitToRide } = require("../socket");
const { getRazorpay } = require("../services/razorpay");

// ─── Helper: City distance map ────────────────────────────────────────────────
const CITY_DISTANCES = {
  "mumbai-pune": 150,
  "pune-mumbai": 150,
  "mumbai-goa": 590,
  "goa-mumbai": 590,
  "mumbai-nashik": 165,
  "nashik-mumbai": 165,
  "delhi-agra": 210,
  "agra-delhi": 210,
  "delhi-jaipur": 280,
  "jaipur-delhi": 280,
  "delhi-chandigarh": 250,
  "chandigarh-delhi": 250,
  "delhi-manali": 540,
  "manali-delhi": 540,
  "bangalore-mysore": 150,
  "mysore-bangalore": 150,
  "bangalore-ooty": 260,
  "ooty-bangalore": 260,
  "bangalore-goa": 560,
  "goa-bangalore": 560,
  "chennai-pondicherry": 160,
  "pondicherry-chennai": 160,
  "hyderabad-vijayawada": 275,
  "vijayawada-hyderabad": 275,
};

function estimateDistance(from, to) {
  const key = `${from.toLowerCase()}-${to.toLowerCase()}`;
  return CITY_DISTANCES[key] || 300;
}

function calculateFairSeatPrice(fromCity, toCity, seats) {
  const distance = estimateDistance(fromCity, toCity);
  const fuelCost = distance * 0.08 * 100 * 2;
  const tolls = distance * 0.5;
  return Math.round((fuelCost + tolls) / (parseInt(seats) + 1));
}

// ─── CREATE TRIP ──────────────────────────────────────────────────────────────
exports.createTrip = async (req, res) => {
  try {
    const {
      bookingId,
      fromCity,
      toCity,
      fromAddress,
      toAddress,
      departureDate,
      departureTime,
      estimatedDuration,
      totalSeats,
      pricePerSeat,
      useAutoPrice,
      womenOnly,
      luggageAllowed,
      smokingAllowed,
      petsAllowed,
      acAvailable,
      instantBook,
      isRecurring,
      recurringDays,
      // ISSUE 3: own vehicle fields
      tripType = "rental_vehicle",
      vehicleName,
      vehicleBrand,
      vehicleNumber,
      disclaimerAccepted,
    } = req.body;

    if (
      !fromCity ||
      !toCity ||
      !departureDate ||
      !departureTime ||
      !totalSeats
    ) {
      return res.status(400).json({
        success: false,
        message:
          "From city, To city, departure date, time and seats are required",
      });
    }

    if (!disclaimerAccepted) {
      return res.status(400).json({
        success: false,
        message: "You must accept the disclaimer to offer a trip",
      });
    }

    let vehicleId = null;
    let vehicleInfo = {};

    if (tripType === "rental_vehicle" && bookingId) {
      // ── Rental vehicle: pull details from booking ────────────────────────
      const booking = await Booking.findById(bookingId).populate("vehicle");
      if (!booking) {
        return res
          .status(404)
          .json({ success: false, message: "Booking not found" });
      }
      if (booking.user.toString() !== req.user._id.toString()) {
        return res
          .status(403)
          .json({ success: false, message: "Not your booking" });
      }
      if (booking.vehicle) {
        vehicleId = booking.vehicle._id;
        vehicleInfo = {
          name: booking.vehicle.name,
          brand: booking.vehicle.brand,
          category: booking.vehicle.category,
          images: booking.vehicle.images || [],
          fuelType: booking.vehicle.fuelType,
          transmission: booking.vehicle.transmission,
        };
      }
    } else if (tripType === "own_vehicle") {
      // ── Own vehicle: use driver-provided details ─────────────────────────
      vehicleInfo = {
        name: vehicleName || "Personal Vehicle",
        brand: vehicleBrand || "",
        // vehicleNumber stored in vehicleInfo for display
        vehicleNumber: vehicleNumber || "",
      };
    }

    const distance = estimateDistance(fromCity, toCity);
    const finalPrice = useAutoPrice
      ? calculateFairSeatPrice(fromCity, toCity, totalSeats)
      : parseInt(pricePerSeat) ||
        calculateFairSeatPrice(fromCity, toCity, totalSeats);

    const trip = await TripShare.create({
      driver: req.user._id,
      booking: tripType === "rental_vehicle" && bookingId ? bookingId : null,
      vehicle: vehicleId,
      tripType,
      fromCity,
      toCity,
      fromAddress: fromAddress || "",
      toAddress: toAddress || "",
      departureDate: new Date(departureDate),
      departureTime,
      estimatedDuration: estimatedDuration || "",
      totalSeats: parseInt(totalSeats),
      availableSeats: parseInt(totalSeats),
      pricePerSeat: finalPrice,
      autoCalculated: !!useAutoPrice,
      totalDistanceKm: distance,
      womenOnly: !!womenOnly,
      luggageAllowed: luggageAllowed || "medium",
      smokingAllowed: !!smokingAllowed,
      petsAllowed: !!petsAllowed,
      acAvailable: acAvailable !== false,
      instantBook: !!instantBook,
      isRecurring: !!isRecurring,
      recurringDays: recurringDays || [],
      vehicleInfo,
      disclaimerAccepted: true,
      status: "active",
    });

    const populated = await TripShare.findById(trip._id).populate(
      "driver",
      "name avatar phone email",
    );

    console.log("✅ Trip created:", trip.tripRef, "| Type:", tripType);

    res.status(201).json({
      success: true,
      trip: populated,
      message: "Trip listed successfully!",
    });
  } catch (err) {
    console.error("❌ Create trip error:", err.message);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── SEARCH TRIPS ─────────────────────────────────────────────────────────────
exports.searchTrips = async (req, res) => {
  try {
    const { from, to, date, seats = 1, womenOnly } = req.query;

    if (!from || !to) {
      return res
        .status(400)
        .json({ success: false, message: "From and To cities required" });
    }

    let query = {
      fromCity: { $regex: new RegExp(from.trim(), "i") },
      toCity: { $regex: new RegExp(to.trim(), "i") },
      status: "active",
      availableSeats: { $gte: parseInt(seats) },
    };

    if (date) {
      const startDate = new Date(date);
      startDate.setHours(0, 0, 0, 0);
      const endDate = new Date(date);
      endDate.setHours(23, 59, 59, 999);
      query.departureDate = { $gte: startDate, $lte: endDate };
    } else {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      query.departureDate = { $gte: today };
    }

    if (womenOnly === "true") query.womenOnly = true;

    const trips = await TripShare.find(query)
      .populate("driver", "name avatar")
      .sort({ departureDate: 1 })
      .limit(50);

    res.json({ success: true, trips, total: trips.length });
  } catch (err) {
    console.error("Search trips error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── GET SINGLE TRIP ──────────────────────────────────────────────────────────
exports.getTrip = async (req, res) => {
  try {
    const trip = await TripShare.findById(req.params.id)
      .populate("driver", "name avatar phone email createdAt")
      .populate("vehicle", "name brand images");

    if (!trip) {
      return res
        .status(404)
        .json({ success: false, message: "Trip not found" });
    }

    const requests = await TripRequest.find({
      trip: trip._id,
      status: "approved",
    }).populate("passenger", "name avatar");

    // The driver's phone and email are for the driver and their approved
    // passengers only, not for anyone who opens the link.
    const uid = req.user ? String(req.user._id) : null;
    const isDriver = uid && String(trip.driver?._id || trip.driver) === uid;
    const isRider = uid && requests.some((r) => String(r.passenger?._id || r.passenger) === uid);
    const out = trip.toObject();
    if (!isDriver && !isRider && out.driver) {
      delete out.driver.phone;
      delete out.driver.email;
    }

    res.json({ success: true, trip: out, approvedPassengers: requests });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── GET MY TRIPS (Driver) ────────────────────────────────────────────────────
exports.getMyTrips = async (req, res) => {
  try {
    const trips = await TripShare.find({ driver: req.user._id }).sort({
      departureDate: -1,
    });

    const enriched = await Promise.all(
      trips.map(async (t) => {
        const pending = await TripRequest.countDocuments({
          trip: t._id,
          status: "pending",
        });
        const approved = await TripRequest.countDocuments({
          trip: t._id,
          status: "approved",
          paymentStatus: "paid",
        });
        return {
          ...t.toObject(),
          pendingRequests: pending,
          approvedPassengers: approved,
        };
      }),
    );

    res.json({ success: true, trips: enriched });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── GET MY RIDES (Passenger) ─────────────────────────────────────────────────
exports.getMyRides = async (req, res) => {
  try {
    const requests = await TripRequest.find({ passenger: req.user._id })
      .populate({
        path: "trip",
        populate: { path: "driver", select: "name avatar phone" },
      })
      .sort({ createdAt: -1 });

    res.json({ success: true, rides: requests });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── GET DRIVER REQUESTS ──────────────────────────────────────────────────────
exports.getDriverRequests = async (req, res) => {
  try {
    const trips = await TripShare.find({ driver: req.user._id });
    const tripIds = trips.map((t) => t._id);

    const requests = await TripRequest.find({
      trip: { $in: tripIds },
      status: "pending",
    })
      .populate("passenger", "name email phone")
      .populate("trip", "fromCity toCity departureDate pricePerSeat");

    res.json({ success: true, requests });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── GET REQUESTS FOR A SPECIFIC TRIP ─────────────────────────────────────────
exports.getTripRequests = async (req, res) => {
  try {
    const { tripId } = req.params;

    const trip = await TripShare.findById(tripId);
    if (!trip) {
      return res
        .status(404)
        .json({ success: false, message: "Trip not found" });
    }

    const isDriver = trip.driver.toString() === req.user._id.toString();
    const isAdmin = req.user.role === "admin";

    if (!isDriver && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: "Not authorized to view these requests",
      });
    }

    const requests = await TripRequest.find({ trip: tripId })
      .populate("passenger", "name email phone")
      .sort({ createdAt: -1 });

    res.json({ success: true, requests });
  } catch (err) {
    console.error("Get trip requests error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── REQUEST SEAT (with offer price) ─────────────────────────────────────────
exports.requestSeat = async (req, res) => {
  try {
    const { tripId, seatsRequested = 1, message, offerPrice } = req.body;

    if (!tripId) {
      return res
        .status(400)
        .json({ success: false, message: "Trip ID is required" });
    }

    const trip = await TripShare.findById(tripId);
    if (!trip) {
      return res
        .status(404)
        .json({ success: false, message: "Trip not found" });
    }

    if (trip.status !== "active") {
      return res
        .status(400)
        .json({ success: false, message: "Trip is not available for booking" });
    }

    if (trip.driver.toString() === req.user._id.toString()) {
      return res.status(400).json({
        success: false,
        message: "You cannot request a seat on your own trip",
      });
    }

    if (trip.availableSeats < seatsRequested) {
      return res.status(400).json({
        success: false,
        message: `Only ${trip.availableSeats} seat(s) available`,
      });
    }

    // ── LOGICAL FIX 2: Duplicate seat request check ──────────────────────────
    const existingRequest = await TripRequest.findOne({
      trip: tripId,
      passenger: req.user._id,
      status: { $in: ["pending", "approved"] },
    });
    if (existingRequest) {
      return res.status(400).json({
        success: false,
        message: `You already have a ${existingRequest.status} request for this trip`,
      });
    }

    // ── Validate offer price if provided ────────────────────────────────────
    if (offerPrice !== undefined && offerPrice !== null) {
      if (offerPrice <= 0) {
        return res.status(400).json({
          success: false,
          message: "Offer price must be greater than 0",
        });
      }
      if (offerPrice >= trip.pricePerSeat) {
        return res.status(400).json({
          success: false,
          message:
            "Offer price must be lower than the listed price. Just book directly!",
        });
      }
    }

    // Always store totalAmount at ORIGINAL price; negotiatedPrice is set on approval
    const totalAmount = trip.pricePerSeat * seatsRequested;

    const request = await TripRequest.create({
      trip: tripId,
      passenger: req.user._id,
      seatsRequested: parseInt(seatsRequested),
      message: message || "",
      totalAmount,
      offerPrice: offerPrice || null,
      status: "pending",
    });

    res.status(201).json({
      success: true,
      request,
      message: offerPrice
        ? `Offer of ₹${offerPrice}/seat sent to driver!`
        : "Request sent to driver successfully!",
    });
  } catch (err) {
    console.error("Request seat error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── RESPOND TO REQUEST (approve / reject, with negotiation) ─────────────────
exports.respondToRequest = async (req, res) => {
  try {
    const { action, acceptOffer = false } = req.body;
    const request = await TripRequest.findById(req.params.requestId)
      .populate("trip")
      .populate("passenger", "name email");
    if (!request)
      return res
        .status(404)
        .json({ success: false, message: "Request not found" });
    const trip = request.trip;
    if (trip.driver.toString() !== req.user._id.toString())
      return res
        .status(403)
        .json({ success: false, message: "Not authorized" });
    if (request.status !== "pending")
      return res
        .status(400)
        .json({ success: false, message: "Already processed" });

    if (action === "approve") {
      if (trip.availableSeats < request.seatsRequested)
        return res
          .status(400)
          .json({ success: false, message: "Not enough seats" });
      request.status = "approved";
      if (acceptOffer && request.offerPrice) {
        request.isNegotiated = true;
        request.negotiatedPrice = request.offerPrice;
        request.totalAmount = request.offerPrice * request.seatsRequested;
      }
      await trip.save();

      // Ride approved email
      const sendEmail = require("../services/emailService");
      sendEmail({
        to: request.passenger?.email,
        subject: "✅ Ride Request Approved - Wheelz",
        html: `<h1>Your ride request is approved!</h1><p>Route: ${trip.fromCity} → ${trip.toCity}</p><p>Date: ${new Date(trip.departureDate).toLocaleDateString()}</p><p>Amount: ₹${request.totalAmount}</p><p>Please complete payment to confirm.</p>`,
      }).catch(() => {});
    } else if (action === "reject") {
      request.status = "rejected";
    }
    await request.save();
    emitToUser(request.passenger?._id || request.passenger, "rideRequest:updated", {
      _id: String(request._id),
      trip: String(trip._id),
      status: request.status,
      paymentStatus: request.paymentStatus,
      totalAmount: request.totalAmount,
    });
    res.json({
      success: true,
      request,
      message: action === "approve" ? "Approved!" : "Rejected",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── CANCEL REQUEST (Passenger) ───────────────────────────────────────────────
exports.cancelRequest = async (req, res) => {
  try {
    const request = await TripRequest.findById(req.params.requestId);
    if (!request) {
      return res
        .status(404)
        .json({ success: false, message: "Request not found" });
    }

    if (
      request.passenger.toString() !== req.user._id.toString() &&
      req.user.role !== "admin"
    ) {
      return res
        .status(403)
        .json({ success: false, message: "Not authorized" });
    }

    if (["cancelled", "completed", "rejected"].includes(request.status)) {
      return res.status(400).json({
        success: false,
        message: `Request is already ${request.status}`,
      });
    }

    // Restore seats if request was approved
    if (request.status === "approved") {
      const trip = await TripShare.findById(request.trip);
      if (trip) {
        trip.availableSeats += request.seatsRequested;
        if (trip.status === "full") trip.status = "active";
        await trip.save();
      }
    }

    request.status = "cancelled";
    request.cancelledBy = "passenger";
    request.cancelledAt = new Date();
    request.cancellationReason = req.body.reason || "Cancelled by passenger";
    await request.save();

    res.json({ success: true, message: "Request cancelled successfully" });
  } catch (err) {
    console.error("Cancel request error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── CREATE PAYMENT ORDER ─────────────────────────────────────────────────────
exports.createPaymentOrder = async (req, res) => {
  try {
    const { requestId } = req.params;

    const request = await TripRequest.findById(requestId).populate("trip");
    if (!request) {
      return res
        .status(404)
        .json({ success: false, message: "Request not found" });
    }

    if (request.passenger.toString() !== req.user._id.toString()) {
      return res
        .status(403)
        .json({ success: false, message: "Not authorized" });
    }

    if (request.status !== "approved") {
      return res
        .status(400)
        .json({ success: false, message: "Request not approved yet" });
    }

    if (request.paymentStatus === "paid") {
      return res
        .status(400)
        .json({ success: false, message: "Payment already completed" });
    }

    // Use negotiatedPrice totalAmount if applicable (set during approve)
    const amountInPaise = Math.round(request.totalAmount * 100);

    const options = {
      amount: amountInPaise,
      currency: "INR",
      receipt: `ride_${requestId.slice(-10)}_${Date.now().toString().slice(-8)}`,
      payment_capture: 1,
      notes: {
        requestId: requestId.toString(),
        type: "ride_share",
        negotiated: request.isNegotiated ? "yes" : "no",
      },
    };

    const order = await getRazorpay().orders.create(options);
    request.razorpayOrderId = order.id;
    await request.save();

    res.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      isNegotiated: request.isNegotiated,
      negotiatedPrice: request.negotiatedPrice,
    });
  } catch (err) {
    console.error("Create payment order error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── VERIFY PAYMENT ───────────────────────────────────────────────────────────

// Marks a seat request paid and takes its seats off the trip. Called by the
// browser's verify call and by the Razorpay webhook, so it only acts once.
async function markRideRequestPaid(requestId, { orderId, paymentId } = {}) {
  const request = await TripRequest.findOneAndUpdate(
    { _id: requestId, paymentStatus: { $ne: "paid" } },
    { paymentStatus: "paid", razorpayPaymentId: paymentId, paidAt: new Date(), ...(orderId && { razorpayOrderId: orderId }) },
    { new: true },
  );
  if (!request) return { request: await TripRequest.findById(requestId), firstTime: false };

  // Take the seats in one atomic step so two payments can't oversell a trip.
  const trip = await TripShare.findOneAndUpdate(
    { _id: request.trip, availableSeats: { $gte: request.seatsRequested } },
    { $inc: { availableSeats: -request.seatsRequested } },
    { new: true },
  );
  if (trip && trip.availableSeats <= 0) await TripShare.updateOne({ _id: trip._id }, { status: "full" });
  if (!trip) console.error(`⚠️ Ride request ${requestId} paid but its trip has no seats left; needs a refund`);

  const full = await TripShare.findById(request.trip).select("driver").lean();
  const update = { _id: String(request._id), trip: String(request.trip), paymentStatus: "paid", status: request.status };
  emitToUser(request.passenger, "rideRequest:updated", update);
  if (full) emitToUser(full.driver, "rideRequest:updated", update);
  emitToRide(request._id, "rideRequest:updated", update);
  return { request, firstTime: true, seatsTaken: Boolean(trip) };
}
exports.markRideRequestPaid = markRideRequestPaid;

exports.verifyPayment = async (req, res) => {
  try {
    const { requestId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;

    const body = razorpayOrderId + "|" + razorpayPaymentId;
    const expectedSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(body.toString())
      .digest("hex");

    if (expectedSignature !== razorpaySignature) {
      return res.status(400).json({ success: false, message: "Invalid signature" });
    }

    const existing = await TripRequest.findById(requestId).select("passenger razorpayOrderId");
    if (!existing) return res.status(404).json({ success: false, message: "Request not found" });
    if (String(existing.passenger) !== String(req.user._id))
      return res.status(403).json({ success: false, message: "Not authorized" });
    // The signature only proves Razorpay saw *some* payment; it must be for
    // the order created for this seat, or one ₹1 payment could be replayed.
    if (!existing.razorpayOrderId || existing.razorpayOrderId !== razorpayOrderId)
      return res.status(400).json({ success: false, message: "Order does not match this request" });

    await markRideRequestPaid(requestId, { orderId: razorpayOrderId, paymentId: razorpayPaymentId });
    const request = await TripRequest.findById(requestId)
      .populate("trip")
      .populate("passenger", "name email phone");

    res.json({
      success: true,
      message: "Payment verified! Trip confirmed.",
      request,
    });
  } catch (err) {
    console.error("Verify payment error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── SEND MESSAGE ─────────────────────────────────────────────────────────────
exports.sendMessage = async (req, res) => {
  try {
    const { text } = req.body;

    if (!text || !text.trim()) {
      return res
        .status(400)
        .json({ success: false, message: "Message cannot be empty" });
    }

    const request = await TripRequest.findById(req.params.requestId).populate("trip", "driver");
    if (!request) {
      return res
        .status(404)
        .json({ success: false, message: "Request not found" });
    }

    // Only this seat's driver and passenger can talk on it.
    const uid = req.user._id.toString();
    const driverId = request.trip?.driver?.toString();
    if (uid !== driverId && uid !== request.passenger.toString()) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }

    if (!request.messages) request.messages = [];

    request.messages.push({
      sender: req.user._id,
      text: text.trim(),
      timestamp: new Date(),
      read: false,
    });

    await request.save();

    const msg = request.messages[request.messages.length - 1];
    const live = {
      _id: String(msg._id),
      text: msg.text,
      timestamp: msg.timestamp,
      read: false,
      sender: { _id: uid, name: req.user.name, avatar: req.user.avatar },
    };
    emitToRide(request._id, "ride:message", { requestId: String(request._id), message: live });
    // The other side may not have the chat open; their dashboard still hears it.
    emitToUser(uid === driverId ? request.passenger : driverId, "ride:message", { requestId: String(request._id), message: live });
    res.json({ success: true, message: msg });
  } catch (err) {
    console.error("Send message error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── GET MESSAGES ─────────────────────────────────────────────────────────────
exports.getMessages = async (req, res) => {
  try {
    const request = await TripRequest.findById(req.params.requestId)
      .populate("messages.sender", "name avatar")
      .populate("trip", "driver");

    if (!request) {
      return res.status(404).json({ success: false, message: "Not found" });
    }

    const isDriver = request.trip.driver.toString() === req.user._id.toString();
    const isPassenger =
      request.passenger.toString() === req.user._id.toString();

    if (!isDriver && !isPassenger) {
      return res
        .status(403)
        .json({ success: false, message: "Not authorized" });
    }

    res.json({ success: true, messages: request.messages });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── COMPLETE TRIP ────────────────────────────────────────────────────────────
exports.completeTrip = async (req, res) => {
  try {
    const trip = await TripShare.findById(req.params.tripId);
    if (!trip) {
      return res
        .status(404)
        .json({ success: false, message: "Trip not found" });
    }
    if (trip.driver.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: "Not your trip" });
    }

    trip.status = "completed";
    await trip.save();

    await TripRequest.updateMany(
      { trip: trip._id, status: "approved" },
      { status: "completed" },
    );

    res.json({ success: true, message: "Trip completed!" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── CANCEL TRIP ──────────────────────────────────────────────────────────────
exports.cancelTrip = async (req, res) => {
  try {
    const trip = await TripShare.findById(req.params.tripId);
    if (!trip) {
      return res
        .status(404)
        .json({ success: false, message: "Trip not found" });
    }

    if (
      trip.driver.toString() !== req.user._id.toString() &&
      req.user.role !== "admin"
    ) {
      return res
        .status(403)
        .json({ success: false, message: "Not authorized" });
    }

    trip.status = "cancelled";
    await trip.save();

    // ── LOGICAL FIX 1: Cancel all pending/approved requests when trip cancelled
    await TripRequest.updateMany(
      { trip: trip._id, status: { $in: ["pending", "approved"] } },
      { status: "cancelled", cancelledBy: "driver" },
    );

    res.json({ success: true, message: "Trip cancelled" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── RATE USER ────────────────────────────────────────────────────────────────
exports.rateUser = async (req, res) => {
  try {
    const { rating, review, rateWho } = req.body;
    const request = await TripRequest.findById(req.params.requestId).populate(
      "trip",
      "driver",
    );

    // ── LOGICAL FIX 4: Status must be completed to rate ─────────────────────
    if (!request || request.status !== "completed") {
      return res.status(400).json({
        success: false,
        message: "Can only rate after trip completion",
      });
    }

    if (
      rateWho === "driver" &&
      request.passenger.toString() === req.user._id.toString()
    ) {
      if (request.driverRatedByPassenger) {
        return res.status(400).json({
          success: false,
          message: "You have already rated the driver",
        });
      }
      request.driverRating = rating;
      request.driverReview = review;
      request.driverRatedByPassenger = true;
    } else if (
      rateWho === "passenger" &&
      request.trip.driver.toString() === req.user._id.toString()
    ) {
      if (request.passengerRatedByDriver) {
        return res.status(400).json({
          success: false,
          message: "You have already rated this passenger",
        });
      }
      request.passengerRating = rating;
      request.passengerReview = review;
      request.passengerRatedByDriver = true;
    } else {
      return res
        .status(403)
        .json({ success: false, message: "Not authorized to rate" });
    }

    await request.save();
    res.json({ success: true, message: "Rating submitted!" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── REPORT RIDE ──────────────────────────────────────────────────────────────
exports.reportRide = async (req, res) => {
  try {
    const { reason } = req.body;
    const request = await TripRequest.findById(req.params.requestId)
      .populate("trip", "driver fromCity toCity")
      .populate("passenger", "name");

    if (!request) {
      return res
        .status(404)
        .json({ success: false, message: "Request not found" });
    }

    if (!reason || !reason.trim()) {
      return res
        .status(400)
        .json({ success: false, message: "Reason is required" });
    }

    console.log("🚨 REPORT:", {
      requestId: request._id,
      reportedBy: req.user._id,
      reportedDriver: request.trip?.driver,
      trip: `${request.trip?.fromCity} → ${request.trip?.toCity}`,
      reason: reason.trim(),
      timestamp: new Date(),
    });

    res.json({
      success: true,
      message: "Report submitted. We will review this.",
    });
  } catch (err) {
    console.error("Report ride error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── DRIVER EARNINGS ──────────────────────────────────────────────────────────
exports.getDriverEarnings = async (req, res) => {
  try {
    const trips = await TripShare.find({ driver: req.user._id }).distinct(
      "_id",
    );
    const completed = await TripRequest.find({
      trip: { $in: trips },
      status: "completed",
    });

    const totalEarned = completed.reduce(
      (sum, r) => sum + (r.totalAmount || 0),
      0,
    );

    res.json({
      success: true,
      earnings: {
        totalEarned,
        totalRides: completed.length,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
