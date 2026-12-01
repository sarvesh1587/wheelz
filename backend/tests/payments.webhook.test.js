// The Razorpay webhook confirms a booking even if the customer's browser never
// calls /verify, and it plays nicely with /verify arriving too.
const crypto = require("crypto");
const request = require("supertest");
const { connect, clear, disconnect, makeUser, makeVehicle, days } = require("./helpers/setup");
const fakeRazorpay = require("./helpers/fakeRazorpay");

let app, Booking, rzp;
beforeAll(async () => {
  await connect();
  app = require("../app");
  ({ Booking } = require("../models/Booking"));
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
beforeEach(() => {
  rzp = fakeRazorpay.install();
});
afterEach(clear);
afterAll(disconnect);

const sign = (body, secret = process.env.RAZORPAY_WEBHOOK_SECRET) =>
  crypto.createHmac("sha256", secret).update(body).digest("hex");

function sendWebhook(event, { signature } = {}) {
  const body = JSON.stringify(event);
  return request(app)
    .post("/api/payments/webhook")
    .set("Content-Type", "application/json")
    .set("X-Razorpay-Signature", signature || sign(body))
    .send(body);
}

const capturedEvent = (order, paymentId = "pay_test_1") => ({
  event: "payment.captured",
  payload: { payment: { entity: { id: paymentId, order_id: order.id, status: "captured", method: "upi", notes: {} } } },
});

async function pendingBookingWithOrder() {
  const { user: owner } = await makeUser({ role: "vendor", commissionRate: 10 });
  const vehicle = await makeVehicle(owner);
  const customer = await makeUser();
  const created = await request(app)
    .post("/api/bookings")
    .set("Authorization", `Bearer ${customer.token}`)
    .send({ vehicleId: vehicle._id, pickupLocation: "Andheri", ...days(3) });
  expect(created.status).toBe(201);
  const bookingId = created.body.booking._id;
  const orderRes = await request(app)
    .post("/api/payments/create-order")
    .set("Authorization", `Bearer ${customer.token}`)
    .send({ bookingId });
  expect(orderRes.status).toBe(200);
  const order = await rzp.orders.fetch(orderRes.body.orderId);
  return { bookingId, order, customer, vehicle, owner };
}

describe("POST /api/payments/webhook", () => {
  it("rejects a bad signature", async () => {
    const { order, bookingId } = await pendingBookingWithOrder();
    const res = await sendWebhook(capturedEvent(order), { signature: "deadbeef" });
    expect(res.status).toBe(400);
    expect((await Booking.findById(bookingId)).paymentStatus).toBe("pending");
  });

  it("confirms the booking when the payment is captured, with no /verify call", async () => {
    const { order, bookingId } = await pendingBookingWithOrder();
    const res = await sendWebhook(capturedEvent(order));
    expect(res.status).toBe(200);
    const booking = await Booking.findById(bookingId);
    expect(booking.paymentStatus).toBe("paid");
    expect(booking.status).toBe("confirmed");
    expect(booking.razorpayPaymentId).toBe("pay_test_1");
    expect(booking.vendorEarning).toBe(booking.finalAmount * 0.9);
  });

  it("handles order.paid using the order's notes", async () => {
    const { order, bookingId } = await pendingBookingWithOrder();
    const res = await sendWebhook({
      event: "order.paid",
      payload: { order: { entity: order }, payment: { entity: { id: "pay_x", order_id: order.id } } },
    });
    expect(res.status).toBe(200);
    expect((await Booking.findById(bookingId)).status).toBe("confirmed");
  });

  it("is idempotent across Razorpay retries and a late /verify", async () => {
    const notify = require("../services/notify");
    const spy = jest.spyOn(notify, "paymentSucceeded").mockImplementation(() => {});
    const { order, bookingId, customer } = await pendingBookingWithOrder();

    await Promise.all([sendWebhook(capturedEvent(order)), sendWebhook(capturedEvent(order))]);
    const verify = await request(app)
      .post("/api/payments/verify")
      .set("Authorization", `Bearer ${customer.token}`)
      .send({
        bookingId,
        razorpayOrderId: order.id,
        razorpayPaymentId: "pay_test_1",
        razorpaySignature: crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(`${order.id}|pay_test_1`).digest("hex"),
      });
    expect(verify.status).toBe(200);
    expect(verify.body.booking.paymentStatus).toBe("paid");
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("flags instead of confirming when the dates were taken after the hold expired", async () => {
    const { order, bookingId, vehicle } = await pendingBookingWithOrder();
    const b = await Booking.findById(bookingId);
    // Someone else paid for the same dates after this one's hold ran out.
    await Booking.create({
      user: b.user, vehicle: vehicle._id, startDate: b.startDate, endDate: b.endDate, pickupLocation: "x",
      totalDays: 2, pricePerDay: 1, totalAmount: 2, finalAmount: 2, paymentStatus: "paid", status: "confirmed",
    });
    await sendWebhook(capturedEvent(order));
    const after = await Booking.findById(bookingId);
    expect(after.paymentStatus).toBe("paid");
    expect(after.status).toBe("pending");
    expect(after.isFlagged).toBe(true);
    expect(after.fraudFlags.join(" ")).toMatch(/refund/);
  });

  it("acknowledges events it doesn't handle", async () => {
    const res = await sendWebhook({ event: "refund.created", payload: {} });
    expect(res.status).toBe(200);
  });
});
