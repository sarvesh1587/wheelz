const { rentalRange } = require("../utils/availability");

describe("rentalRange", () => {
  it("uses the given dates for a daily rental", () => {
    const { start, end } = rentalRange({ startDate: "2027-01-10T10:00:00Z", endDate: "2027-01-12T10:00:00Z" });
    expect(start.toISOString()).toBe("2027-01-10T10:00:00.000Z");
    expect(end.toISOString()).toBe("2027-01-12T10:00:00.000Z");
  });

  it("runs an hourly rental for its hours from pickup", () => {
    const { start, end } = rentalRange({ startDate: "2027-01-10T10:00:00Z", rentalType: "hourly", hours: 4 });
    expect(end - start).toBe(4 * 3600 * 1000);
  });

  it("treats a range with no length as one day", () => {
    const { start, end } = rentalRange({ startDate: "2027-01-10T10:00:00Z", endDate: "2027-01-10T10:00:00Z" });
    expect(end - start).toBe(24 * 3600 * 1000);
  });
});
