const { Booking } = require("../models/Booking");
const Vehicle = require("../models/Vehicle");
const User = require("../models/User");
const notify = require("../services/notify");
const { rentalRange, findConflict, withVehicleLock } = require("../utils/availability");
const { markBookingPaid } = require("../services/bookingPayments");
const socket = require("../socket");
const { quotePromo } = require("../services/promos");
const { cancelBooking: cancelBookingWithRefund, refundFor, FULL_REFUND_HOURS } = require("../services/cancellations");

const calcDays = (start, end) =>
  Math.max(
    1,
    Math.ceil((new Date(end) - new Date(start)) / (1000 * 60 * 60 * 24)),
  );
const calcExtrasCost = (extras = {}) => {
  let cost = 0;
  if (extras.insurance) cost += 200;
  if (extras.gps) cost += 100;
  if (extras.childSeat) cost += 150;
  if (extras.driver) cost += 500;
  return cost;
};

// Fraud signals (Booking.checkFraud): many bookings in a day, repeat
// cancellers and so on. Flagged bookings show up for admins; the customer
// isn't blocked. Runs after the response so it never slows booking down.
function flagIfSuspicious(booking) {
  booking
    .checkFraud()
    .then(async (flags) => {
      if (!flags.length) return;
      await Booking.updateOne({ _id: booking._id }, { isFlagged: true, fraudFlags: flags });
      socket.emitToAdmins("booking:flagged", { _id: String(booking._id), bookingRef: booking.bookingRef, reason: flags.join("; ") });
    })
    .catch((err) => console.error("❌ Fraud check failed:", err.message));
}

exports.createBooking = async (req, res) => {
  try {
    const {
      vehicleId,
      startDate,
      endDate,
      pickupLocation,
      extras,
      rentalType = "daily",
      hours,
      promoCode,
    } = req.body;
    if (!vehicleId || !startDate || !pickupLocation)
      return res
        .status(400)
        .json({ success: false, message: "Missing required fields" });
    if (rentalType === "daily" && !endDate)
      return res
        .status(400)
        .json({ success: false, message: "End date required" });

    const vehicle = await Vehicle.findById(vehicleId).populate(
      "vendor",
      "name email phone",
    );
    if (!vehicle)
      return res
        .status(404)
        .json({ success: false, message: "Vehicle not found" });
    if (vehicle.isAvailable === false)
      return res.status(409).json({ success: false, message: "This vehicle is not taking bookings right now" });

    if (rentalType === "hourly" && !(parseInt(hours) > 0))
      return res.status(400).json({ success: false, message: "Choose how many hours" });
    const { start, end } = rentalRange({ startDate, endDate, rentalType, hours });
    if (isNaN(start) || isNaN(end))
      return res.status(400).json({ success: false, message: "Invalid dates" });
    if (rentalType === "daily" && !(new Date(endDate) > new Date(startDate)))
      return res.status(400).json({ success: false, message: "Return date must be after pickup date" });
    // Allow today (the date picker sends local midnight), not earlier.
    if (start < new Date(Date.now() - 24 * 3600 * 1000))
      return res.status(400).json({ success: false, message: "Pickup date is in the past" });

    const pricePerDay = vehicle.calculateDynamicPrice();
    const hourlyRate = Math.ceil(pricePerDay / 4);
    let totalDays, basePrice, extrasTotal, finalAmount;

    if (rentalType === "hourly") {
      totalDays = 1;
      basePrice = hourlyRate * parseInt(hours);
      extrasTotal = calcExtrasCost(extras);
    } else {
      totalDays = calcDays(startDate, endDate);
      basePrice = pricePerDay * totalDays;
      extrasTotal = calcExtrasCost(extras) * totalDays;
    }
    const totalAmount = basePrice + extrasTotal;

    // The promo is checked and applied here, so the amount Razorpay charges
    // is the discounted one. (It used to change only the price on screen.)
    let discount = 0;
    let appliedPromo = null;
    if (promoCode) {
      const { promo, discountAmount } = await quotePromo({ code: promoCode, userId: req.user._id, amount: totalAmount });
      discount = discountAmount;
      appliedPromo = promo.code;
    }
    finalAmount = totalAmount - discount;

    // Check-then-insert runs under a per-vehicle lock, so two people asking
    // for the same dates at the same moment can't both get them.
    const booking = await withVehicleLock(vehicle._id, async () => {
      if (await findConflict(vehicle._id, start, end)) return null;
      return Booking.create({
        user: req.user._id,
        vehicle: vehicleId,
        startDate: start,
        endDate: end,
        pickupLocation,
        totalDays,
        pricePerDay,
        totalAmount,
        discount,
        promoCode: appliedPromo,
        finalAmount,
        extras: extras || {},
        rentalType,
        hours: rentalType === "hourly" ? parseInt(hours) : undefined,
        paymentStatus: "pending",
        status: "pending",
        customerDetails: {
          name: req.user.name,
          phone: req.user.phone,
          email: req.user.email,
        },
        vendorDetails: vehicle.vendor
          ? {
              name: vehicle.vendor.name,
              phone: vehicle.vendor.phone,
              email: vehicle.vendor.email,
            }
          : {},
      });
    });
    if (!booking)
      return res.status(409).json({
        success: false,
        code: "NOT_AVAILABLE",
        message: "This vehicle is already booked for some of these dates. Please pick other dates.",
      });

    notify.bookingCreated(booking);
    socket.bookingChanged(booking, "created", vehicle.vendor?._id);
    flagIfSuspicious(booking);

    res
      .status(201)
      .json({ success: true, booking, message: "Booking created!" });
  } catch (err) {
    res.status(err.statusCode || 500).json({ success: false, code: err.code, message: err.message });
  }
};

exports.getBookings = async (req, res) => {
  const { page = 1, limit = 10 } = req.query;
  const bookings = await Booking.find({ user: req.user._id })
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .populate("vehicle", "name brand images");
  const total = await Booking.countDocuments({ user: req.user._id });
  res.json({ success: true, bookings, total });
};

// The customer, the vehicle's owner and admins can see a booking.
exports.getBooking = async (req, res) => {
  const booking = await Booking.findById(req.params.id)
    .populate("vehicle")
    .populate("user", "name email phone");
  if (!booking)
    return res.status(404).json({ success: false, message: "Not found" });
  const uid = String(req.user._id);
  const allowed =
    req.user.role === "admin" ||
    String(booking.user?._id || booking.user) === uid ||
    String(booking.vehicle?.vendor || "") === uid;
  if (!allowed) return res.status(403).json({ success: false, message: "You can't view this booking" });
  res.json({ success: true, booking });
};

// Customer (or admin) cancels; a paid booking is refunded per the policy in
// services/cancellations.js. GET ?preview=1 style quote is /:id/cancel-quote.
exports.cancelBooking = async (req, res) => {
  const booking = await Booking.findById(req.params.id).select("user status");
  if (!booking)
    return res.status(404).json({ success: false, message: "Not found" });
  const isAdmin = req.user.role === "admin";
  if (!booking.user.equals(req.user._id) && !isAdmin)
    return res.status(403).json({ success: false, message: "Not your booking" });
  const result = await cancelBookingWithRefund(booking._id, { by: req.user._id, byAdmin: isAdmin && !booking.user.equals(req.user._id), reason: req.body?.reason });
  if (result.alreadyCancelled) return res.json({ success: true, message: "Booking already cancelled" });
  const r = result.refund;
  const message =
    r?.status === "requested" ? `Booking cancelled. ₹${r.amount} will be refunded to your original payment method in 5-7 working days.`
    : r?.status === "manual" ? `Booking cancelled. Our team will refund ₹${r.amount} to you.`
    : "Booking cancelled";
  res.json({ success: true, message, booking: result.booking, refund: r });
};

// What cancelling now would refund, for the confirm dialog.
exports.cancelQuote = async (req, res) => {
  const booking = await Booking.findById(req.params.id).select("user status paymentStatus finalAmount startDate");
  if (!booking) return res.status(404).json({ success: false, message: "Not found" });
  const isAdmin = req.user.role === "admin";
  if (!booking.user.equals(req.user._id) && !isAdmin)
    return res.status(403).json({ success: false, message: "Not your booking" });
  const { amount, percent } = refundFor(booking, { byAdmin: isAdmin && !booking.user.equals(req.user._id) });
  res.json({ success: true, refundAmount: amount, refundPercent: percent, paid: booking.paymentStatus === "paid", fullRefundHours: FULL_REFUND_HOURS });
};

// Admin only: mark a booking paid outside Razorpay (cash at pickup and so on).
exports.processPayment = async (req, res) => {
  const booking = await Booking.findById(req.params.id);
  if (!booking)
    return res.status(404).json({ success: false, message: "Not found" });
  if (booking.paymentStatus === "paid")
    return res.json({ success: true, message: "Already paid", booking });
  const result = await markBookingPaid(booking._id, {
    method: req.body?.method || "Marked paid by admin",
    source: "admin",
  });
  res.json({ success: true, message: "Payment processed", booking: result.booking });
};

exports.getMyStats = async (req, res) => {
  const [total, active] = await Promise.all([
    Booking.countDocuments({ user: req.user._id }),
    Booking.countDocuments({
      user: req.user._id,
      status: { $in: ["confirmed", "active"] },
    }),
  ]);
  const spent = await Booking.aggregate([
    { $match: { user: req.user._id, paymentStatus: "paid" } },
    { $group: { _id: null, total: { $sum: "$finalAmount" } } },
  ]);
  res.json({
    success: true,
    stats: {
      totalBookings: total,
      activeBookings: active,
      totalSpent: spent[0]?.total || 0,
    },
  });
};

exports.getVendorBookings = async (req, res) => {
  const vehicles = await Vehicle.find({ vendor: req.user._id });
  const bookings = await Booking.find({
    vehicle: { $in: vehicles.map((v) => v._id) },
  })
    .populate("vehicle", "name brand")
    .populate("user", "name email")
    .sort("-createdAt");
  res.json({ success: true, bookings });
};
