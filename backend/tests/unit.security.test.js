const crypto = require("crypto");
const express = require("express");
require("express-async-errors");
const request = require("supertest");
const mongoose = require("mongoose");

describe("piiCrypto", () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = "test-key-that-is-long-enough-for-tests-1234";
  });
  const pii = require("../utils/piiCrypto");

  it("round-trips in the v2 format and hides the number", () => {
    const enc = pii.encrypt("123412341234");
    expect(enc.startsWith("v2:")).toBe(true);
    expect(enc).not.toContain("1234123");
    expect(pii.decrypt(enc)).toBe("123412341234");
  });

  it("reads values written with the old public fallback key, so the migration can upgrade them", () => {
    const key = crypto.scryptSync(pii.LEGACY_PUBLIC_KEY, "wheelz_salt", 32);
    const iv = crypto.randomBytes(16);
    const c = crypto.createCipheriv("aes-256-cbc", key, iv);
    const legacy = `${iv.toString("hex")}:${Buffer.concat([c.update("ABCDE1234F"), c.final()]).toString("hex")}`;
    expect(pii.decrypt(legacy)).toBe("ABCDE1234F");
  });

  it("never echoes back a plain or tampered value", () => {
    expect(pii.decrypt("123412341234")).toBeNull();
    const enc = pii.encrypt("secret");
    const tampered = enc.slice(0, -2) + (enc.endsWith("00") ? "11" : "00");
    expect(pii.decrypt(tampered)).toBeNull();
  });

  it("masks all but the last 4", () => {
    expect(pii.mask("123412349876")).toBe("••••••••9876");
  });
});

describe("checkEnv", () => {
  const { checkEnv } = require("../config/env");
  const saved = { ...process.env };
  beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));
  afterEach(() => {
    process.env = { ...saved };
    jest.restoreAllMocks();
  });

  it("refuses to start in production without real secrets", () => {
    process.env.NODE_ENV = "production";
    delete process.env.JWT_SECRET;
    process.env.ENCRYPTION_KEY = "wheelz_encrypt_key_change_in_prod";
    process.env.MONGO_URI = "mongodb://x";
    expect(() => checkEnv({ exitOnError: false })).toThrow(/JWT_SECRET is not set[\s\S]*ENCRYPTION_KEY uses a value that is published/);
  });

  it("starts in production with long secrets", () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = "x".repeat(40);
    process.env.ENCRYPTION_KEY = "y".repeat(40);
    process.env.MONGO_URI = "mongodb://x";
    jest.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => checkEnv({ exitOnError: false })).not.toThrow();
  });
});

describe("error handler", () => {
  const { errorHandler, notFound } = require("../middleware/errorHandler");
  const app = express();
  app.get("/cast", async () => {
    // What Booking.findById("abc") throws.
    throw new mongoose.Error.CastError("ObjectId", "abc", "_id");
  });
  app.get("/boom", async () => {
    throw new Error("secret db detail");
  });
  app.use(notFound);
  app.use(errorHandler);

  it("turns a bad id into a 400 instead of crashing the process", async () => {
    const res = await request(app).get("/cast");
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Invalid id");
  });

  it("hides internal error text in production", async () => {
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    jest.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app).get("/boom");
    process.env.NODE_ENV = env;
    expect(res.status).toBe(500);
    expect(res.body.message).not.toMatch(/secret/);
  });
});

describe("refund policy", () => {
  const { refundFor } = require("../services/cancellations");
  const now = new Date("2027-01-10T10:00:00Z");
  const paid = (hoursAhead) => ({ paymentStatus: "paid", finalAmount: 2000, startDate: new Date(now.getTime() + hoursAhead * 3600000) });

  it("refunds in full 24h+ before pickup", () => {
    expect(refundFor(paid(48), { now })).toEqual({ percent: 100, amount: 2000 });
  });
  it("refunds half inside 24h", () => {
    expect(refundFor(paid(5), { now })).toEqual({ percent: 50, amount: 1000 });
  });
  it("refunds in full when an admin cancels", () => {
    expect(refundFor(paid(5), { now, byAdmin: true }).percent).toBe(100);
  });
  it("refunds nothing for unpaid bookings", () => {
    expect(refundFor({ paymentStatus: "pending", finalAmount: 2000, startDate: now }, { now }).amount).toBe(0);
  });
});
