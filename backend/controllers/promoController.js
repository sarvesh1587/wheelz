/**
 * Promo & Referral Controller
 * File: backend/controllers/promoController.js
 */

const {
  PromoCode,
  Referral,
  WalletTransaction,
  PromoUsage,
} = require("../models/PromoCode");
const User = require("../models/User");
const crypto = require("crypto");
const { quotePromo } = require("../services/promos");

// ─── GENERATE REFERRAL CODE ──────────────────────────────────────────────────
exports.generateReferralCode = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);

    if (user.referralCode) {
      return res.json({ success: true, referralCode: user.referralCode });
    }

    // Generate unique code: First4CharsOfName + Random4Chars
    const namePart = (user.name || "USER")
      .replace(/\s/g, "")
      .substring(0, 4)
      .toUpperCase();
    const randomPart = crypto.randomBytes(2).toString("hex").toUpperCase();
    const referralCode = `${namePart}${randomPart}`;

    user.referralCode = referralCode;
    await user.save();

    res.json({
      success: true,
      referralCode,
      message: "Referral code generated!",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── APPLY REFERRAL CODE (During Signup) ─────────────────────────────────────
exports.applyReferralCode = async (req, res) => {
  try {
    const { referralCode } = req.body;

    if (!referralCode) {
      return res
        .status(400)
        .json({ success: false, message: "Referral code required" });
    }

    // Find referrer
    const referrer = await User.findOne({
      referralCode: referralCode.toUpperCase(),
    });
    if (!referrer) {
      return res
        .status(404)
        .json({ success: false, message: "Invalid referral code" });
    }

    if (referrer._id.toString() === req.user._id.toString()) {
      return res
        .status(400)
        .json({ success: false, message: "Cannot use your own referral code" });
    }

    // Check if already referred
    const existing = await Referral.findOne({ referred: req.user._id });
    if (existing) {
      return res
        .status(400)
        .json({ success: false, message: "Already used a referral code" });
    }

    // Create referral record
    const referral = await Referral.create({
      referrer: referrer._id,
      referred: req.user._id,
      referralCode,
      deviceFingerprint: req.body.deviceFingerprint || "",
      ipAddress: req.ip,
    });

    // One ₹100-off code each (a single shared code with maxUses 1 meant only
    // whoever used it first got the bonus).
    const makeCode = (userId) =>
      PromoCode.create({
        code: `WELCOME${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        description: "Welcome bonus - Referral",
        discountType: "fixed",
        discountValue: 100,
        maxUses: 1,
        maxUsesPerUser: 1,
        validUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days
        forSpecificUsers: [userId],
        promoType: "welcome",
      });
    const [, mine] = await Promise.all([makeCode(referrer._id), makeCode(req.user._id)]);

    res.json({
      success: true,
      message: "Referral applied! You and your friend each get ₹100 off your next booking.",
      welcomeCode: mine.code,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── CREATE PROMO CODE (Admin) ───────────────────────────────────────────────
exports.createPromoCode = async (req, res) => {
  try {
    const {
      code,
      description,
      discountType,
      discountValue,
      maxDiscount,
      minOrderAmount,
      maxUses,
      validUntil,
      forNewUsersOnly,
    } = req.body;

    const existing = await PromoCode.findOne({ code: code.toUpperCase() });
    if (existing) {
      return res
        .status(400)
        .json({ success: false, message: "Promo code already exists" });
    }

    const promo = await PromoCode.create({
      code: code.toUpperCase(),
      description,
      discountType,
      discountValue,
      maxDiscount: maxDiscount || null,
      minOrderAmount: minOrderAmount || 0,
      maxUses: maxUses || null,
      validUntil: new Date(validUntil),
      forNewUsersOnly: forNewUsersOnly || false,
      promoType: "admin",
      createdBy: req.user._id,
    });

    res
      .status(201)
      .json({ success: true, promo, message: "Promo code created!" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── VALIDATE PROMO CODE ─────────────────────────────────────────────────────
// Preview only: shows the discount on the booking page. The discount is
// applied for real in createBooking and counted once the booking is paid.
exports.validatePromoCode = async (req, res) => {
  const { code, amount } = req.body;
  const value = Number(amount);
  if (!code || !(value > 0))
    return res.status(400).json({ success: false, message: "Code and amount required" });
  const { promo, discountAmount } = await quotePromo({ code, userId: req.user._id, amount: value });
  res.json({
    success: true,
    promo: {
      code: promo.code,
      description: promo.description,
      discountType: promo.discountType,
      discountValue: promo.discountValue,
      discountAmount,
      finalAmount: value - discountAmount,
    },
    message: `🎉 You save ₹${discountAmount}!`,
  });
};

// ─── GET ALL PROMOS (Admin) ──────────────────────────────────────────────────
exports.getAllPromoCodes = async (req, res) => {
  try {
    const promos = await PromoCode.find().sort({ createdAt: -1 });
    res.json({ success: true, promos });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── DELETE PROMO ────────────────────────────────────────────────────────────
exports.deletePromoCode = async (req, res) => {
  try {
    await PromoCode.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: "Promo code deleted" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── REFERRAL STATS ──────────────────────────────────────────────────────────
exports.getReferralStats = async (req, res) => {
  try {
    const referrals = await Referral.find({ referrer: req.user._id });
    const credited = referrals.filter(
      (r) => r.referrerReward.status === "credited",
    );

    const totalEarned = credited.reduce(
      (sum, r) => sum + r.referrerReward.amount,
      0,
    );
    const pending = referrals.filter(
      (r) => r.referrerReward.status === "pending",
    ).length;

    res.json({
      success: true,
      stats: {
        totalReferrals: referrals.length,
        totalEarned,
        pendingReferrals: pending,
        referralCode: req.user.referralCode,
      },
      referrals,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── REFERRAL HISTORY ────────────────────────────────────────────────────────
exports.getReferralHistory = async (req, res) => {
  try {
    const referrals = await Referral.find({ referrer: req.user._id })
      .populate("referred", "name email createdAt")
      .sort({ createdAt: -1 });

    res.json({ success: true, referrals });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── WALLET BALANCE ──────────────────────────────────────────────────────────
exports.getWalletBalance = async (req, res) => {
  try {
    const lastTx = await WalletTransaction.findOne({ user: req.user._id }).sort(
      { createdAt: -1 },
    );

    res.json({
      success: true,
      balance: lastTx?.balance || 0,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// ─── WALLET TRANSACTIONS ─────────────────────────────────────────────────────
exports.getWalletTransactions = async (req, res) => {
  try {
    const transactions = await WalletTransaction.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .limit(20);

    res.json({ success: true, transactions });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
