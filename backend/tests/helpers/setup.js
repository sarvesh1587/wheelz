// Shared by every DB test: an in-memory MongoDB (or MONGO_TEST_URI if set,
// e.g. a CI service container), plus helpers to make users and vehicles.
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test_secret";
process.env.RAZORPAY_KEY_ID = "rzp_test_key";
process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test";
delete process.env.GEMINI_API_KEY;

let mongod = null;

async function connect() {
  let uri = process.env.MONGO_TEST_URI;
  if (!uri) {
    const { MongoMemoryServer } = require("mongodb-memory-server");
    mongod = await MongoMemoryServer.create();
    uri = mongod.getUri();
  }
  await mongoose.connect(uri, { dbName: `wheelz_test_${process.pid}_${Date.now()}` });
  await mongoose.connection.syncIndexes();
}

async function clear() {
  const cols = await mongoose.connection.db.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
}

async function disconnect() {
  if (mongoose.connection.readyState) {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
  if (mongod) await mongod.stop();
}

let n = 0;
async function makeUser(overrides = {}) {
  const User = require("../../models/User");
  n += 1;
  const user = await User.create({
    name: `Test User ${n}`,
    email: `user${n}_${Date.now()}@test.local`,
    password: "password123",
    phone: `90000000${String(n).padStart(2, "0")}`,
    kycStatus: "verified",
    ...overrides,
  });
  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);
  return { user, token };
}

async function makeVehicle(owner, overrides = {}) {
  const Vehicle = require("../../models/Vehicle");
  return Vehicle.create({
    name: "Swift",
    brand: "Maruti",
    model: "Swift VXi",
    year: 2023,
    category: "car",
    subCategory: "hatchback",
    fuelType: "petrol",
    basePrice: 1500,
    locationName: "Andheri",
    city: "Mumbai",
    addedBy: owner._id,
    vendor: owner._id,
    ...overrides,
  });
}

// A day range starting `daysFromNow` days ahead.
function days(daysFromNow, length = 2) {
  const start = new Date();
  start.setUTCHours(10, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() + daysFromNow);
  const end = new Date(start.getTime() + length * 24 * 3600 * 1000);
  return { startDate: start.toISOString(), endDate: end.toISOString() };
}

module.exports = { connect, clear, disconnect, makeUser, makeVehicle, days };
