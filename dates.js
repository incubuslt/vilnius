// Date helpers. Dates are plain "YYYY-MM-DD" keys so that calculations never
// drift with the visitor's time zone or daylight-saving changes.

const PROPERTY_TIME_ZONE = "Europe/Vilnius";
const MONTHS_AHEAD = 3;

const todayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: PROPERTY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});
const dateFormatter = new Intl.DateTimeFormat("en", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric"
});
const monthFormatter = new Intl.DateTimeFormat("en", {
  timeZone: "UTC",
  month: "long",
  year: "numeric"
});

export const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const pad = (value) => String(value).padStart(2, "0");

export function toUtcDate(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

export function toDateKey(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(key, days) {
  const date = toUtcDate(key);
  date.setUTCDate(date.getUTCDate() + days);
  return toDateKey(date);
}

// "Today" at the apartments, so guests in other time zones see the same
// availability and booking window as the Worker enforces.
export function getTodayKey(now = new Date()) {
  const parts = Object.fromEntries(
    todayFormatter.formatToParts(now).map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function firstOfMonth(key) {
  return `${key.slice(0, 7)}-01`;
}

export function addMonths(monthKey, offset) {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-01`;
}

export function daysInMonth(monthKey) {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Monday-first column (0–6) of the month's first day.
export function mondayOffset(monthKey) {
  return (toUtcDate(monthKey).getUTCDay() + 6) % 7;
}

// Guests can request stays from the current month through the end of the
// third following month. The last day is available for check-out only.
export function getBookingWindow(todayKey) {
  const firstMonth = firstOfMonth(todayKey);
  const lastMonth = addMonths(firstMonth, MONTHS_AHEAD);
  const lastDate = addDays(addMonths(lastMonth, 1), -1);
  return { firstMonth, lastMonth, lastDate, lastCheckin: addDays(lastDate, -1) };
}

export function hasUnavailableNight(checkin, checkout, unavailable) {
  for (let key = checkin; key < checkout; key = addDays(key, 1)) {
    if (unavailable.has(key)) return true;
  }
  return false;
}

export function formatDate(key) {
  return key ? dateFormatter.format(toUtcDate(key)) : "Select a date";
}

export function formatMonth(monthKey) {
  return monthFormatter.format(toUtcDate(monthKey));
}
