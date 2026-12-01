// Many people booking the same car for the same dates at the same moment:
// exactly one should get it.
const request = require("supertest");
const { connect, clear, disconnect, makeUser, makeVehicle, days } = require("./helpers/setup");

let app;
beforeAll(async () => {
  await connect();
  app = require("../app");
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(clear);
afterAll(disconnect);

const book = (token, vehicleId, range) =>
  request(app)
    .post("/api/bookings")
    .set("Authorization", `Bearer ${token}`)
    .send({ vehicleId, pickupLocation: "Andheri", ...range });

describe("POST /api/bookings", () => {
  it("creates a booking for free dates", async () => {
    const { user: owner } = await makeUser({ role: "vendor" });
    const vehicle = await makeVehicle(owner);
    const { token } = await makeUser();
    const res = await book(token, vehicle._id, days(3));
    expect(res.status).toBe(201);
    expect(res.body.booking.status).toBe("pending");
  });

  it("refuses overlapping dates once a booking holds them", async () => {
    const { user: owner } = await makeUser({ role: "vendor" });
    const vehicle = await makeVehicle(owner);
    const a = await makeUser();
    const b = await makeUser();
    expect((await book(a.token, vehicle._id, days(3, 3))).status).toBe(201);
    const res = await book(b.token, vehicle._id, days(4, 3));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NOT_AVAILABLE");
  });

  it("lets only one of 10 simultaneous requests for the same dates win", async () => {
    const { user: owner } = await makeUser({ role: "vendor" });
    const vehicle = await makeVehicle(owner);
    const users = await Promise.all(Array.from({ length: 10 }, () => makeUser()));
    const range = days(5, 2);

    const results = await Promise.all(users.map(({ token }) => book(token, vehicle._id, range)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);

    const { Booking } = require("../models/Booking");
    expect(await Booking.countDocuments({ vehicle: vehicle._id })).toBe(1);
  });

  it("still books different vehicles in parallel", async () => {
    const { user: owner } = await makeUser({ role: "vendor" });
    const cars = await Promise.all([makeVehicle(owner), makeVehicle(owner), makeVehicle(owner)]);
    const { token } = await makeUser();
    const results = await Promise.all(cars.map((c) => book(token, c._id, days(7))));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
  });
});

describe("withVehicleLock", () => {
  it("runs one holder at a time and releases on error", async () => {
    const { withVehicleLock } = require("../utils/availability");
    const order = [];
    const slow = (tag) =>
      withVehicleLock("v1", async () => {
        order.push(`${tag}:in`);
        await new Promise((r) => setTimeout(r, 30));
        order.push(`${tag}:out`);
      });
    await Promise.all([slow("a"), slow("b")]);
    expect(order[1]).toMatch(/:out$/); // no interleaving
    await expect(withVehicleLock("v1", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(withVehicleLock("v1", async () => "free again")).resolves.toBe("free again");
  });
});
