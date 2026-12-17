import { dayOf, endOfDay, startOfDay, startOfMonth } from "./report-clock.ts";

const IST = 330;

describe("report clock", () => {
  it("puts an instant on its IST day", () => {
    expect(dayOf("2026-12-16T18:29:59Z", IST)).toBe("2026-12-16");
    expect(dayOf("2026-12-16T18:30:00Z", IST)).toBe("2026-12-17");
  });

  it("bounds a day and a month at IST midnight", () => {
    expect(startOfDay("2026-12-17", IST).toISOString()).toBe("2026-12-16T18:30:00.000Z");
    expect(endOfDay("2026-12-17", IST).toISOString()).toBe("2026-12-17T18:30:00.000Z");
    // 31 December 19:00 UTC is already January in India
    expect(startOfMonth(new Date("2026-12-31T19:00:00Z"), IST).toISOString()).toBe("2026-12-31T18:30:00.000Z");
    expect(startOfMonth(new Date("2026-12-17T00:00:00Z"), IST, 1).toISOString()).toBe("2026-12-31T18:30:00.000Z");
  });
});
