const { split, stage } = require("../utils/earnings");

describe("split", () => {
  it("takes the commission and rounds to paise", () => {
    expect(split(1000, 15)).toEqual({ commissionAmount: 150, vendorEarning: 850 });
    expect(split(999.99, 10)).toEqual({ commissionAmount: 100, vendorEarning: 899.99 });
  });
});

describe("stage", () => {
  const now = new Date("2027-01-20T00:00:00Z");
  it("is unpaid before payment", () => {
    expect(stage({ status: "pending", paymentStatus: "pending" }, now)).toBe("unpaid");
  });
  it("is on hold while a dispute is open", () => {
    expect(stage({ status: "completed", paymentStatus: "paid", endDate: "2027-01-01" }, now, true)).toBe("on_hold");
  });
  it("is ready 24h after a recorded return", () => {
    const b = { status: "completed", paymentStatus: "paid", returnReport: { at: "2027-01-18T00:00:00Z" } };
    expect(stage(b, now)).toBe("ready");
  });
  it("is cancelled when refunded", () => {
    expect(stage({ status: "confirmed", paymentStatus: "refunded" }, now)).toBe("cancelled");
  });
});
