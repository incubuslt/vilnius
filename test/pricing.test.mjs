import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { calculateStayPrice, getNightlyPrice, isValidPricingConfig } from "../pricing.js";

const configs = JSON.parse(
  await readFile(new URL("../worker/src/pricing-config.json", import.meta.url), "utf8")
);
const config = {
  baseGuests: 1,
  additionalGuestPerNightEUR: 5,
  bookingRateAdjustmentPercent: 0,
  discountPercent: 0,
  additionalDiscountPercent: 20,
  weeklyDiscountPercent: 10,
  weeklyDiscountMinimumNights: 6,
  oneNightSurchargePercent: 15
};

// A flat nightly rate for the first `count` days of December 2026.
const flatPrices = (count, price) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [
    `2026-12-${String(index + 1).padStart(2, "0")}`,
    price
  ]));

test("the bundled pricing configuration is accepted by the browser validator", () => {
  for (const propertyConfig of Object.values(configs)) {
    assert.equal(isValidPricingConfig(propertyConfig), true);
  }
  assert.equal(isValidPricingConfig({ ...config, baseGuests: 0 }), false);
  assert.equal(isValidPricingConfig({ ...config, weeklyDiscountPercent: 101 }), false);
  assert.equal(isValidPricingConfig({ ...config, oneNightSurchargePercent: "15" }), false);
  assert.equal(isValidPricingConfig(null), false);
});

test("nightly price adds extra-guest fees before the direct-booking discount", () => {
  assert.equal(getNightlyPrice(100, 1, config), 80);
  assert.equal(getNightlyPrice(100, 3, config), 88);
});

test("a one-night stay gets the surcharge and no weekly discount", () => {
  const estimate = calculateStayPrice({
    prices: flatPrices(10, 100), config, checkin: "2026-12-02", checkout: "2026-12-03", guestCount: 1
  });
  assert.equal(estimate.nights, 1);
  assert.equal(estimate.oneNightSurchargeTotal, 12);
  assert.equal(estimate.weeklyDiscountTotal, 0);
  assert.equal(estimate.total, 92);
});

test("stays at the weekly threshold get the weekly discount", () => {
  const estimate = calculateStayPrice({
    prices: flatPrices(10, 100), config, checkin: "2026-12-01", checkout: "2026-12-07", guestCount: 2
  });
  assert.equal(estimate.nights, 6);
  assert.equal(estimate.extraGuestTotal, 30);
  assert.equal(estimate.additionalDiscountTotal, 126);
  assert.equal(estimate.weeklyDiscountTotal, 50.4);
  assert.equal(estimate.total, 453.6);
});

test("the estimate is unavailable when a night has no published rate", () => {
  const prices = flatPrices(10, 100);
  delete prices["2026-12-03"];
  const estimate = calculateStayPrice({
    prices, config, checkin: "2026-12-02", checkout: "2026-12-05", guestCount: 1
  });
  assert.equal(estimate, null);
});

test("the checkout night itself is not priced", () => {
  const estimate = calculateStayPrice({
    prices: flatPrices(2, 100), config, checkin: "2026-12-01", checkout: "2026-12-02", guestCount: 1
  });
  assert.equal(estimate.baseTotal, 100);
});
