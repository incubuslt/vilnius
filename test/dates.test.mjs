import assert from "node:assert/strict";
import test from "node:test";
import {
  addDays,
  addMonths,
  daysInMonth,
  getBookingWindow,
  getTodayKey,
  hasUnavailableNight,
  mondayOffset
} from "../dates.js";

test("getTodayKey uses the apartment's time zone", () => {
  // 22:30 UTC on 31 Dec is already 1 Jan in Vilnius (UTC+2).
  assert.equal(getTodayKey(new Date("2026-12-31T22:30:00Z")), "2027-01-01");
  assert.equal(getTodayKey(new Date("2026-07-01T20:59:00Z")), "2026-07-01");
  assert.equal(getTodayKey(new Date("2026-07-01T21:00:00Z")), "2026-07-02");
});

test("date arithmetic is calendar-correct across month, year and leap boundaries", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-03-29", 1), "2026-03-30");
  assert.equal(addMonths("2026-11-01", 3), "2027-02-01");
  assert.equal(addMonths("2026-01-01", -1), "2025-12-01");
  assert.equal(daysInMonth("2028-02-01"), 29);
  assert.equal(mondayOffset("2026-12-01"), 1);
  assert.equal(mondayOffset("2026-11-01"), 6);
});

test("the booking window spans the current month plus three, check-out only on the last day", () => {
  assert.deepEqual(getBookingWindow("2026-12-05"), {
    firstMonth: "2026-12-01",
    lastMonth: "2027-03-01",
    lastDate: "2027-03-31",
    lastCheckin: "2027-03-30"
  });
  assert.equal(getBookingWindow("2026-10-31").lastDate, "2027-01-31");
});

test("a stay conflicts only when one of its nights is unavailable", () => {
  const unavailable = new Set(["2026-12-10", "2026-12-11"]);
  assert.equal(hasUnavailableNight("2026-12-09", "2026-12-10", unavailable), false);
  assert.equal(hasUnavailableNight("2026-12-09", "2026-12-11", unavailable), true);
  assert.equal(hasUnavailableNight("2026-12-11", "2026-12-12", unavailable), true);
  assert.equal(hasUnavailableNight("2026-12-12", "2026-12-14", unavailable), false);
});
