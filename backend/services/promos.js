// Promo codes, worked out on the server. The price the customer is charged
// (booking.finalAmount, which Razorpay charges) includes the discount; the
// browser only previews it.
const { PromoCode, PromoUsage } = require("../models/PromoCode");
const { AppError } = require("../middleware/errorHandler");

// Throws AppError(400/404) when the code can't be used; otherwise returns the
// promo and the discount in rupees for this amount.
async function quotePromo({ code, userId, amount }) {
  if (!code) throw new AppError(400, "Promo code required");
  const now = new Date();
  const promo = await PromoCode.findOne({
    code: String(code).toUpperCase().trim(),
    isActive: true,
    validFrom: { $lte: now },
    validUntil: { $gte: now },
  });
  if (!promo) throw new AppError(404, "Invalid or expired promo code");
  if (promo.maxUses && promo.usedCount >= promo.maxUses) throw new AppError(400, "Promo code exhausted");
  if (promo.forSpecificUsers?.length && !promo.forSpecificUsers.some((id) => String(id) === String(userId)))
    throw new AppError(400, "This promo code isn't valid for your account");

  const used = await PromoUsage.countDocuments({ user: userId, promoCode: promo._id });
  if (used >= (promo.maxUsesPerUser || 1)) throw new AppError(400, "You've already used this promo code");
  if (amount < (promo.minOrderAmount || 0)) throw new AppError(400, `Minimum order amount ₹${promo.minOrderAmount} required`);

  if (promo.forNewUsersOnly) {
    const { Booking } = require("../models/Booking");
    const paid = await Booking.countDocuments({ user: userId, paymentStatus: "paid" });
    if (paid > 0) throw new AppError(400, "This code is for new users only");
  }

  let discountAmount =
    promo.discountType === "percentage" ? Math.round((amount * promo.discountValue) / 100) : promo.discountValue;
  if (promo.discountType === "percentage" && promo.maxDiscount) discountAmount = Math.min(discountAmount, promo.maxDiscount);
  discountAmount = Math.max(0, Math.min(discountAmount, amount));
  return { promo, discountAmount };
}

// Counts the use once the booking is paid. Called from markBookingPaid only,
// so an abandoned unpaid booking doesn't burn a limited code.
async function recordPromoUse(booking) {
  if (!booking.promoCode) return;
  const promo = await PromoCode.findOne({ code: booking.promoCode });
  if (!promo) return;
  const already = await PromoUsage.findOne({ booking: booking._id, promoCode: promo._id });
  if (already) return;
  await PromoUsage.create({ user: booking.user, promoCode: promo._id, booking: booking._id, discountAmount: booking.discount || 0 });
  await PromoCode.updateOne({ _id: promo._id }, { $inc: { usedCount: 1 } });
}

// A cancelled booking gives its use back.
async function releasePromoUse(booking) {
  if (!booking.promoCode) return;
  const usage = await PromoUsage.findOneAndDelete({ booking: booking._id });
  if (usage) await PromoCode.updateOne({ _id: usage.promoCode, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } });
}

module.exports = { quotePromo, recordPromoUse, releasePromoUse };
