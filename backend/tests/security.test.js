// The critical issues from the code review, each as a test.
const crypto = require("crypto");
const request = require("supertest");
const { connect, clear, disconnect, makeUser, makeVehicle, days } = require("./helpers/setup");
const fakeRazorpay = require("./helpers/fakeRazorpay");

let app, rzp;
beforeAll(async () => {
  await connect();
  app = require("../app");
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(() => {
  rzp = fakeRazorpay.install();
  rzp.payments = { refund: jest.fn(async (id, opts) => ({ id: "rfnd_test_1", amount: opts.amount })) };
});
afterEach(clear);
afterAll(disconnect);

const auth = (token) => ({ Authorization: `Bearer ${token}` });

describe("C1: a bad id doesn't take the API down", () => {
  it("answers 400 for GET /api/bookings/abc", async () => {
    const { token } = await makeUser();
    const res = await request(app).get("/api/bookings/abc").set(auth(token));
    expect(res.status).toBe(400);
    // The server is still up.
    expect((await request(app).get("/api/health")).status).toBe(200);
  });
});

describe("C2: other users' profiles show only public fields", () => {
  it("does not leak phone, email, KYC or bank details", async () => {
    const { user: vendor } = await makeUser({
      role: "vendor",
      phone: "9123456789",
      bankDetails: { accountNumber: "123456789012", ifscCode: "HDFC0001234" },
      individualDetails: { aadharNumber: "123412341234", panNumber: "ABCDE1234F" },
    });
    const { token } = await makeUser();
    const res = await request(app).get(`/api/users/profile/${vendor._id}`).set(auth(token));
    expect(res.status).toBe(200);
    const body = JSON.stringify(res.body);
    for (const secret of ["9123456789", vendor.email, "123456789012", "1234123412", "ABCDE1234F", "HDFC", "walletBalance"])
      expect(body).not.toContain(secret);
    expect(res.body.user.name).toBe(vendor.name);
  });

  it("stores ID numbers encrypted and never sends them whole", async () => {
    const { user, token } = await makeUser({ individualDetails: { aadharNumber: "999988887777" } });
    const User = require("../models/User");
    const raw = await User.collection.findOne({ _id: user._id });
    expect(raw.individualDetails.aadharNumber.startsWith("v2:")).toBe(true);
    const me = await request(app).get("/api/auth/me").set(auth(token));
    expect(JSON.stringify(me.body)).not.toContain("999988887777");
  });
});

describe("C4/C5: vehicles", () => {
  const listing = { name: "City", brand: "Honda", model: "City ZX", year: 2024, category: "car", subCategory: "sedan", fuelType: "petrol", basePrice: 2000, locationName: "Baner", city: "Pune" };

  it("an unapproved vendor can't list a vehicle", async () => {
    const { token } = await makeUser({ role: "vendor", isVendorApproved: false });
    const res = await request(app).post("/api/vehicles").set(auth(token)).send(listing);
    expect(res.status).toBe(403);
  });

  it("an approved vendor lists under their own account, whatever the body says", async () => {
    const { user: other } = await makeUser({ role: "vendor", isVendorApproved: true });
    const { user, token } = await makeUser({ role: "vendor", isVendorApproved: true });
    const res = await request(app)
      .post("/api/vehicles")
      .set(auth(token))
      .send({ ...listing, vendor: other._id, averageRating: 5, totalBookings: 999 });
    expect(res.status).toBe(201);
    expect(String(res.body.vehicle.vendor)).toBe(String(user._id));
    expect(res.body.vehicle.averageRating).toBe(0);
    expect(res.body.vehicle.totalBookings).toBe(0);
  });

  it("a vendor can't edit another vendor's vehicle", async () => {
    const { user: owner } = await makeUser({ role: "vendor", isVendorApproved: true });
    const car = await makeVehicle(owner);
    const { token } = await makeUser({ role: "vendor", isVendorApproved: true });
    const res = await request(app).put(`/api/vehicles/${car._id}`).set(auth(token)).send({ basePrice: 1 });
    expect(res.status).toBe(403);
  });

  it("a vendor editing their own vehicle can't take over fields like vendor or rating", async () => {
    const { user: owner, token } = await makeUser({ role: "vendor", isVendorApproved: true });
    const { user: thief } = await makeUser({ role: "vendor" });
    const car = await makeVehicle(owner);
    const res = await request(app).put(`/api/vehicles/${car._id}`).set(auth(token)).send({ basePrice: 1800, vendor: thief._id, averageRating: 5 });
    expect(res.status).toBe(200);
    expect(res.body.vehicle.basePrice).toBe(1800);
    expect(String(res.body.vehicle.vendor)).toBe(String(owner._id));
    expect(res.body.vehicle.averageRating).toBe(0);
  });
});

describe("C6/C7/H3: ride share", () => {
  async function seat() {
    const { TripShare, TripRequest } = require("../models/TripShare");
    const driver = await makeUser({ phone: "9000011111" });
    const passenger = await makeUser();
    const trip = await TripShare.create({
      driver: driver.user._id, fromCity: "Mumbai", toCity: "Pune", departureDate: new Date(Date.now() + 86400000),
      departureTime: "09:00", totalSeats: 3, availableSeats: 3, pricePerSeat: 400, tripType: "own_vehicle",
    });
    const req = await TripRequest.create({ trip: trip._id, passenger: passenger.user._id, seatsRequested: 1, totalAmount: 400, status: "approved", razorpayOrderId: "order_seat_1" });
    return { driver, passenger, trip, req, TripShare, TripRequest };
  }
  const sig = (o, p) => crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(`${o}|${p}`).digest("hex");

  it("rejects a valid payment replayed against another seat", async () => {
    const { passenger, req } = await seat();
    const res = await request(app)
      .post(`/api/rideshare/request/${req._id}/verify`)
      .set(auth(passenger.token))
      .send({ requestId: req._id, razorpayOrderId: "order_cheap_1rupee", razorpayPaymentId: "pay_1", razorpaySignature: sig("order_cheap_1rupee", "pay_1") });
    expect(res.status).toBe(400);
  });

  it("takes seats once even if verify is called twice", async () => {
    const { passenger, req, trip, TripShare } = await seat();
    const body = { requestId: req._id, razorpayOrderId: "order_seat_1", razorpayPaymentId: "pay_2", razorpaySignature: sig("order_seat_1", "pay_2") };
    await request(app).post(`/api/rideshare/request/${req._id}/verify`).set(auth(passenger.token)).send(body).expect(200);
    await request(app).post(`/api/rideshare/request/${req._id}/verify`).set(auth(passenger.token)).send(body).expect(200);
    expect((await TripShare.findById(trip._id)).availableSeats).toBe(2);
  });

  it("only the driver and passenger can read live location", async () => {
    const { req } = await seat();
    const { token } = await makeUser();
    const res = await request(app).get(`/api/tracking/${req._id}`).set(auth(token));
    expect(res.status).toBe(403);
  });

  it("hides the driver's phone from people who aren't on the trip", async () => {
    const { trip, passenger } = await seat();
    const anon = await request(app).get(`/api/rideshare/${trip._id}`);
    expect(JSON.stringify(anon.body)).not.toContain("9000011111");
    const rider = await request(app).get(`/api/rideshare/${trip._id}`).set(auth(passenger.token));
    expect(rider.body.trip.driver.phone).toBe("9000011111");
  });
});

describe("C8: promo codes change what is charged", () => {
  it("applies the discount to the booking's finalAmount and the Razorpay order", async () => {
    const { PromoCode } = require("../models/PromoCode");
    await PromoCode.create({ code: "SAVE200", discountType: "fixed", discountValue: 200, validUntil: new Date(Date.now() + 86400000) });
    const { user: owner } = await makeUser({ role: "vendor" });
    const car = await makeVehicle(owner, { basePrice: 1500 });
    const { token } = await makeUser();
    const res = await request(app).post("/api/bookings").set(auth(token)).send({ vehicleId: car._id, pickupLocation: "x", promoCode: "save200", ...days(3, 2) });
    expect(res.status).toBe(201);
    expect(res.body.booking.discount).toBe(200);
    expect(res.body.booking.finalAmount).toBe(res.body.booking.totalAmount - 200);
    const order = await request(app).post("/api/payments/create-order").set(auth(token)).send({ bookingId: res.body.booking._id });
    expect(order.body.amount).toBe(res.body.booking.finalAmount * 100);
  });

  it("refuses an expired code instead of silently charging full price", async () => {
    const { PromoCode } = require("../models/PromoCode");
    await PromoCode.create({ code: "OLD", discountType: "fixed", discountValue: 200, validUntil: new Date(Date.now() - 1000) });
    const { user: owner } = await makeUser({ role: "vendor" });
    const car = await makeVehicle(owner);
    const { token } = await makeUser();
    const res = await request(app).post("/api/bookings").set(auth(token)).send({ vehicleId: car._id, pickupLocation: "x", promoCode: "OLD", ...days(3) });
    expect(res.status).toBe(404);
  });
});

describe("C9: cancelling a paid booking refunds it", () => {
  async function paidBooking(daysAhead) {
    const { Booking } = require("../models/Booking");
    const { user: owner } = await makeUser({ role: "vendor" });
    const car = await makeVehicle(owner);
    const customer = await makeUser();
    const created = await request(app).post("/api/bookings").set(auth(customer.token)).send({ vehicleId: car._id, pickupLocation: "x", ...days(daysAhead, 2) });
    await Booking.updateOne({ _id: created.body.booking._id }, { paymentStatus: "paid", status: "confirmed", razorpayPaymentId: "pay_c9", vendorEarning: 100, commissionAmount: 10 });
    return { bookingId: created.body.booking._id, amount: created.body.booking.finalAmount, customer, Booking };
  }

  it("refunds in full more than 24h ahead and clears vendor earnings", async () => {
    const { bookingId, amount, customer, Booking } = await paidBooking(5);
    const res = await request(app).put(`/api/bookings/${bookingId}/cancel`).set(auth(customer.token));
    expect(res.status).toBe(200);
    expect(rzp.payments.refund).toHaveBeenCalledWith("pay_c9", expect.objectContaining({ amount: Math.round(amount * 100) }));
    const b = await Booking.findById(bookingId);
    expect(b.status).toBe("cancelled");
    expect(b.paymentStatus).toBe("refunded");
    expect(b.refund.status).toBe("requested");
    expect(b.vendorEarning).toBe(0);
  });

  it("refunds only once on a double click", async () => {
    const { bookingId, customer } = await paidBooking(5);
    await Promise.all([
      request(app).put(`/api/bookings/${bookingId}/cancel`).set(auth(customer.token)),
      request(app).put(`/api/bookings/${bookingId}/cancel`).set(auth(customer.token)),
    ]);
    expect(rzp.payments.refund).toHaveBeenCalledTimes(1);
  });

  it("leaves the booking active if Razorpay refuses the refund", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    rzp.payments.refund.mockRejectedValueOnce(new Error("gateway down"));
    const { bookingId, customer, Booking } = await paidBooking(5);
    const res = await request(app).put(`/api/bookings/${bookingId}/cancel`).set(auth(customer.token));
    expect(res.status).toBe(502);
    expect((await Booking.findById(bookingId)).status).toBe("confirmed");
  });
});

describe("login lockout", () => {
  it("locks the account after 5 wrong passwords", async () => {
    const { user } = await makeUser();
    for (let i = 0; i < 5; i++) await request(app).post("/api/auth/login").send({ email: user.email, password: "wrong-password-1A!" });
    const res = await request(app).post("/api/auth/login").send({ email: user.email, password: "password123" });
    expect(res.status).toBe(423);
  });

  it("signs out old sessions when the password changes", async () => {
    const { user, token } = await makeUser();
    const User = require("../models/User");
    await new Promise((r) => setTimeout(r, 1100)); // token iat is in whole seconds
    await User.updateOne({ _id: user._id }, { passwordChangedAt: new Date() });
    const res = await request(app).get("/api/auth/me").set(auth(token));
    expect(res.status).toBe(401);
  });
});

describe("H6: payouts", () => {
  it("records one payout even if the button is pressed twice", async () => {
    const { Booking } = require("../models/Booking");
    const Payout = require("../models/Payout");
    const { user: vendor } = await makeUser({ role: "vendor", isVendorApproved: true });
    const car = await makeVehicle(vendor);
    const { user: customer } = await makeUser();
    const { token: adminToken } = await makeUser({ role: "admin" });
    const past = new Date(Date.now() - 10 * 86400000);
    await Booking.create({
      user: customer._id, vehicle: car._id, vendor: vendor._id, startDate: past, endDate: new Date(past.getTime() + 86400000),
      pickupLocation: "x", totalDays: 1, pricePerDay: 1000, totalAmount: 1000, finalAmount: 1000,
      paymentStatus: "paid", status: "completed", commissionRate: 15, commissionAmount: 150, vendorEarning: 850,
    });
    await Promise.all([
      request(app).post("/api/admin/payouts").set(auth(adminToken)).send({ vendorId: vendor._id }),
      request(app).post("/api/admin/payouts").set(auth(adminToken)).send({ vendorId: vendor._id }),
    ]);
    expect(await Payout.countDocuments({ vendor: vendor._id })).toBe(1);
  });
});
