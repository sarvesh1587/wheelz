// Socket.IO: who hears what.
const http = require("http");
const request = require("supertest");
const { io: connectClient } = require("socket.io-client");
const { connect, clear, disconnect, makeUser, makeVehicle, days } = require("./helpers/setup");

let app, server, url, socketServer;
const clients = [];

beforeAll(async () => {
  await connect();
  app = require("../app");
  socketServer = require("../socket");
  server = http.createServer(app);
  socketServer.init(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://127.0.0.1:${server.address().port}`;
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  clients.splice(0).forEach((c) => c.close());
  await clear();
});
afterAll(async () => {
  socketServer.close();
  await new Promise((r) => server.close(r));
  await disconnect();
});

function client(token) {
  const c = connectClient(url, { auth: token ? { token } : {}, transports: ["websocket"], forceNew: true });
  clients.push(c);
  return new Promise((resolve, reject) => {
    c.on("connect", () => resolve(c));
    c.on("connect_error", reject);
  });
}

const next = (c, event, ms = 3000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no ${event} within ${ms}ms`)), ms);
    c.once(event, (data) => {
      clearTimeout(t);
      resolve(data);
    });
  });

const nothing = (c, event, ms = 300) =>
  new Promise((resolve, reject) => {
    const handler = () => reject(new Error(`unexpected ${event}`));
    c.once(event, handler);
    setTimeout(() => {
      c.off(event, handler);
      resolve();
    }, ms);
  });

const emitAck = (c, event, payload) => new Promise((resolve) => c.emit(event, payload, resolve));

describe("booking updates", () => {
  it("tells the customer and the vendor, and nobody else", async () => {
    const owner = await makeUser({ role: "vendor" });
    const vehicle = await makeVehicle(owner.user);
    const customer = await makeUser();
    const stranger = await makeUser();
    const [cs, vs, ss] = await Promise.all([client(customer.token), client(owner.token), client(stranger.token)]);

    const heard = Promise.all([next(cs, "booking:updated"), next(vs, "booking:updated"), nothing(ss, "booking:updated")]);
    await request(app)
      .post("/api/bookings")
      .set("Authorization", `Bearer ${customer.token}`)
      .send({ vehicleId: vehicle._id, pickupLocation: "Andheri", ...days(3) })
      .expect(201);
    const [toCustomer, toVendor] = await heard;
    expect(toCustomer.reason).toBe("created");
    expect(toVendor.status).toBe("pending");
    expect(toCustomer).not.toHaveProperty("customerDetails");
  });

  it("refreshes guests watching the vehicle's calendar", async () => {
    const owner = await makeUser({ role: "vendor" });
    const vehicle = await makeVehicle(owner.user);
    const customer = await makeUser();
    const guest = await client(null);
    guest.emit("vehicle:watch", String(vehicle._id));
    await new Promise((r) => setTimeout(r, 100));

    const heard = next(guest, "vehicle:availability");
    await request(app)
      .post("/api/bookings")
      .set("Authorization", `Bearer ${customer.token}`)
      .send({ vehicleId: vehicle._id, pickupLocation: "Andheri", ...days(3) })
      .expect(201);
    expect((await heard).vehicle).toBe(String(vehicle._id));
  });
});

describe("ride share rooms", () => {
  async function seat() {
    const { TripShare, TripRequest } = require("../models/TripShare");
    const driver = await makeUser();
    const passenger = await makeUser();
    const trip = await TripShare.create({
      driver: driver.user._id, fromCity: "Mumbai", toCity: "Pune", departureDate: new Date(Date.now() + 86400000),
      departureTime: "09:00", totalSeats: 3, availableSeats: 3, pricePerSeat: 400, tripType: "own_vehicle",
    });
    const req = await TripRequest.create({ trip: trip._id, passenger: passenger.user._id, seatsRequested: 1, totalAmount: 400, status: "approved" });
    return { driver, passenger, trip, req };
  }

  it("streams the driver's location to the passenger only", async () => {
    const { driver, passenger, req } = await seat();
    const outsider = await makeUser();
    const [ds, ps, os] = await Promise.all([client(driver.token), client(passenger.token), client(outsider.token)]);

    expect(await emitAck(ps, "ride:join", String(req._id))).toMatchObject({ ok: true, role: "passenger" });
    expect(await emitAck(os, "ride:join", String(req._id))).toMatchObject({ ok: false });

    const heard = next(ps, "ride:location");
    expect(await emitAck(ds, "ride:location", { requestId: String(req._id), latitude: 19.07, longitude: 72.87 })).toEqual({ ok: true });
    expect(await heard).toMatchObject({ latitude: 19.07, longitude: 72.87 });

    // The passenger can't pretend to be the driver.
    expect(await emitAck(ps, "ride:location", { requestId: String(req._id), latitude: 1, longitude: 1 })).toMatchObject({ ok: false });
  });

  it("delivers chat messages live and blocks outsiders from posting", async () => {
    const { driver, passenger, req } = await seat();
    const outsider = await makeUser();
    const ps = await client(passenger.token);
    await emitAck(ps, "ride:join", String(req._id));

    const heard = next(ps, "ride:message");
    await request(app)
      .post(`/api/rideshare/request/${req._id}/message`)
      .set("Authorization", `Bearer ${driver.token}`)
      .send({ text: "Reaching in 5 min" })
      .expect(200);
    expect((await heard).message.text).toBe("Reaching in 5 min");

    await request(app)
      .post(`/api/rideshare/request/${req._id}/message`)
      .set("Authorization", `Bearer ${outsider.token}`)
      .send({ text: "spam" })
      .expect(403);
  });
});
