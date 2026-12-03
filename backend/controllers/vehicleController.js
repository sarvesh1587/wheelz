/**
 * Vehicle Controller
 * CRUD + smart search + availability + dynamic pricing
 */

const Vehicle = require("../models/Vehicle");
const User = require("../models/User");

// Fields a vendor may set on their own vehicle. Everything else (owner,
// approval, ratings, booking counters) is controlled by the server or admins.
const VENDOR_FIELDS = [
  "name", "brand", "model", "year", "category", "subCategory", "fuelType", "transmission",
  "seatingCapacity", "basePrice", "locationName", "city", "location", "images", "isAvailable", "specifications",
];
const ADMIN_FIELDS = [...VENDOR_FIELDS, "vendor", "isApproved", "isActive", "commissionRate"];
const pick = (body, fields) => Object.fromEntries(fields.filter((f) => body[f] !== undefined).map((f) => [f, body[f]]));

// Search terms are matched literally; a raw RegExp from the query string can
// hang MongoDB (ReDoS) or 500 on input like "(".
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 100);
const MAX_PAGE_SIZE = 100;
const { rentalRange, findConflict, bookedRanges } = require("../utils/availability");
const { restoreImages, decodeDataUri } = require("../utils/vehicleImages");

exports.getVehicles = async (req, res, next) => {
  try {
    const {
      category,
      city,
      minPrice,
      maxPrice,
      fuelType,
      transmission,
      search,
      sort,
      page = 1,
      limit = 12,
      available,
      lat,
      lng,
      radius = 50,
    } = req.query;

    const query = { isActive: true, isApproved: { $ne: false } };

    if (category) query.category = category;
    if (city) query.city = new RegExp(escapeRegex(city), "i");
    if (fuelType) query.fuelType = fuelType;
    if (transmission) query.transmission = transmission;
    if (available === "true") query.isAvailable = true;

    if (minPrice || maxPrice) {
      query.basePrice = {};
      if (minPrice) query.basePrice.$gte = Number(minPrice);
      if (maxPrice) query.basePrice.$lte = Number(maxPrice);
    }

    if (search) {
      const term = new RegExp(escapeRegex(search), "i");
      query.$or = [{ name: term }, { brand: term }, { model: term }, { locationName: term }, { city: term }];
    }

    if (lat && lng) {
      query.location = {
        $near: {
          $geometry: {
            type: "Point",
            coordinates: [parseFloat(lng), parseFloat(lat)],
          },
          $maxDistance: radius * 1000,
        },
      };
    }

    let sortObj = {};
    switch (sort) {
      case "price_asc":
        sortObj = { basePrice: 1 };
        break;
      case "price_desc":
        sortObj = { basePrice: -1 };
        break;
      case "rating":
        sortObj = { averageRating: -1 };
        break;
      case "popular":
        sortObj = { popularityScore: -1 };
        break;
      default:
        sortObj = { createdAt: -1 };
    }
    // Tie-break on _id so pages never overlap or skip vehicles with equal values.
    sortObj._id = -1;

    const pageSize = Math.min(Math.max(Number(limit) || 12, 1), MAX_PAGE_SIZE);
    const skip = (Math.max(Number(page) || 1, 1) - 1) * pageSize;
    const [vehicles, total] = await Promise.all([
      Vehicle.find(query)
        .sort(sortObj)
        .skip(skip)
        .limit(pageSize)
        .populate("addedBy", "name"),
      Vehicle.countDocuments(query),
    ]);

    vehicles.forEach((v) => v.calculateDynamicPrice()); // same price as the booking page charges

    res.json({
      success: true,
      count: vehicles.length,
      total,
      pages: Math.ceil(total / pageSize),
      currentPage: Number(page),
      vehicles,
    });
  } catch (err) {
    next(err);
  }
};

exports.getVehicle = async (req, res, next) => {
  try {
    const vehicle = await Vehicle.findById(req.params.id).populate(
      "addedBy",
      "name email",
    );
    if (!vehicle || !vehicle.isActive) {
      return res
        .status(404)
        .json({ success: false, message: "Vehicle not found" });
    }
    // Price is worked out for the response; viewing never writes to the DB.
    vehicle.calculateDynamicPrice();
    res.json({ success: true, vehicle });
  } catch (err) {
    next(err);
  }
};

// Admins add vehicles for the Wheelz fleet or for a vendor; vendors add their
// own, and only once an admin has approved them as a vendor.
exports.createVehicle = async (req, res, next) => {
  try {
    const isAdmin = req.user.role === "admin";
    if (!isAdmin) {
      const me = await User.findById(req.user._id).select("isVendorApproved vehicleLimit").lean();
      if (!me?.isVendorApproved)
        return res.status(403).json({ success: false, message: "Your vendor account is waiting for approval. You can list vehicles once it is approved." });
      const count = await Vehicle.countDocuments({ vendor: req.user._id, isActive: true });
      if (me.vehicleLimit && count >= me.vehicleLimit)
        return res.status(403).json({ success: false, message: `You can list up to ${me.vehicleLimit} vehicles. Contact us to raise the limit.` });
    }

    const data = pick(req.body, isAdmin ? ADMIN_FIELDS : VENDOR_FIELDS);
    const vehicleData = {
      ...data,
      currentPrice: data.basePrice,
      images: data.images || [],
      // A vendor always lists under their own account.
      vendor: isAdmin ? data.vendor || undefined : req.user._id,
      addedBy: req.user._id,
      isAvailable: data.isAvailable !== undefined ? data.isAvailable : true,
      isActive: isAdmin && data.isActive !== undefined ? data.isActive : true,
      // Approved vendors' vehicles go live; admins can still unpublish one.
      isApproved: isAdmin && data.isApproved !== undefined ? data.isApproved : true,
      specifications: data.specifications || { mileage: "", engine: "", maxSpeed: "", features: [] },
    };

    const vehicle = await Vehicle.create(vehicleData);
    res.status(201).json({ success: true, vehicle });
  } catch (err) {
    next(err);
  }
};

// Vendors can edit only their own vehicles, and only the listing fields.
exports.updateVehicle = async (req, res, next) => {
  try {
    const isAdmin = req.user.role === "admin";
    const existing = await Vehicle.findById(req.params.id).select("vendor addedBy images");
    if (!existing) return res.status(404).json({ success: false, message: "Vehicle not found" });
    if (!isAdmin) {
      const owner = String(existing.vendor || existing.addedBy || "");
      if (owner !== String(req.user._id))
        return res.status(403).json({ success: false, message: "You can only edit your own vehicles" });
    }

    const updateData = pick(req.body, isAdmin ? ADMIN_FIELDS : VENDOR_FIELDS);
    if (Array.isArray(updateData.images)) {
      updateData.images = restoreImages(req.params.id, existing.images, updateData.images);
    }
    if (updateData.basePrice !== undefined) updateData.currentPrice = updateData.basePrice;

    const vehicle = await Vehicle.findByIdAndUpdate(req.params.id, updateData, { new: true, runValidators: true });
    vehicle.calculateDynamicPrice();
    await vehicle.save();
    res.json({ success: true, vehicle });
  } catch (err) {
    next(err);
  }
};

// Streams one stored photo as binary. URLs carry a content version, so the
// response can be cached for a year.
exports.getVehicleImage = async (req, res, next) => {
  try {
    const vehicle = await Vehicle.findById(req.params.id).select("images").lean();
    const img = vehicle?.images?.[Number(req.params.index)];
    if (!img) return res.status(404).json({ success: false, message: "Image not found" });
    if (!img.startsWith("data:")) return res.redirect(img);
    const decoded = decodeDataUri(img);
    if (!decoded) return res.status(404).json({ success: false, message: "Image not found" });
    res.set({
      "Content-Type": decoded.type,
      "Content-Length": decoded.body.length,
      "Cache-Control": "public, max-age=31536000, immutable",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    res.send(decoded.body);
  } catch (err) {
    next(err);
  }
};

exports.deleteVehicle = async (req, res, next) => {
  try {
    const vehicle = await Vehicle.findById(req.params.id);
    if (!vehicle)
      return res
        .status(404)
        .json({ success: false, message: "Vehicle not found" });
    vehicle.isActive = false;
    await vehicle.save();
    res.json({ success: true, message: "Vehicle removed successfully" });
  } catch (err) {
    next(err);
  }
};

exports.checkAvailability = async (req, res, next) => {
  try {
    const { startDate, endDate, rentalType, hours } = req.query;
    const vehicle = await Vehicle.findById(req.params.id);
    if (!vehicle)
      return res
        .status(404)
        .json({ success: false, message: "Vehicle not found" });

    // Checked against real bookings; Vehicle.bookedDates is never filled in.
    let available = vehicle.isAvailable !== false;
    if (available && startDate) {
      const { start, end } = rentalRange({ startDate, endDate, rentalType, hours });
      if (!isNaN(start) && !isNaN(end)) available = !(await findConflict(vehicle._id, start, end));
    }
    const dynamicPrice = vehicle.calculateDynamicPrice();

    res.json({
      success: true,
      isAvailable: available,
      bookedRanges: await bookedRanges(vehicle._id),
      pricePerDay: dynamicPrice,
      priceMultiplier: vehicle.priceMultiplier,
      basePrice: vehicle.basePrice,
      isPeakPricing: vehicle.priceMultiplier > 1.1,
    });
  } catch (err) {
    next(err);
  }
};

exports.getCategoryStats = async (req, res, next) => {
  try {
    const stats = await Vehicle.aggregate([
      { $match: { isActive: true } },
      {
        $group: {
          _id: "$category",
          count: { $sum: 1 },
          avgPrice: { $avg: "$basePrice" },
        },
      },
    ]);
    res.json({ success: true, stats });
  } catch (err) {
    next(err);
  }
};
/**
 * Get vehicles for the logged-in vendor only
 * GET /api/vehicles/vendor/my-vehicles
 */
exports.getVendorVehicles = async (req, res, next) => {
  try {
    // Get vehicles where vendor field matches logged-in user's ID
    const vehicles = await Vehicle.find({
      vendor: req.user._id,
      isActive: true,
    }).populate("addedBy", "name email");

    res.json({
      success: true,
      count: vehicles.length,
      vehicles,
    });
  } catch (err) {
    next(err);
  }
};
