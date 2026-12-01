// The one Review model. (There used to be a second copy in models/Booking.js,
// and which one won depended on require order.)
const mongoose = require("mongoose");

const ReviewSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    vehicle: { type: mongoose.Schema.Types.ObjectId, ref: "Vehicle", required: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking", required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    title: { type: String, maxlength: 100 },
    comment: { type: String, required: true, maxlength: 1000 },
    images: [String],
    isVerified: { type: Boolean, default: true },
    helpful: { type: Number, default: 0 },
  },
  { timestamps: true },
);

ReviewSchema.index({ vehicle: 1, createdAt: -1 });
ReviewSchema.index({ user: 1, vehicle: 1 }, { unique: true });

// Keep the vehicle's average rating and review count current.
ReviewSchema.post("save", async function () {
  const Vehicle = require("./Vehicle");
  const [stats] = await mongoose.model("Review").aggregate([
    { $match: { vehicle: this.vehicle } },
    { $group: { _id: "$vehicle", avgRating: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  if (stats) {
    await Vehicle.findByIdAndUpdate(this.vehicle, {
      averageRating: Math.round(stats.avgRating * 10) / 10,
      totalReviews: stats.count,
    });
  }
});

module.exports = mongoose.models.Review || mongoose.model("Review", ReviewSchema);
