// Pure pricing helpers shared by the calendar and the booking form. The
// Worker re-validates the arithmetic of the estimate the browser sends, so
// keep the rounding rules in sync with worker/src/index.js.

import { addDays } from "./dates.js";

export const roundCurrency = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

const NUMBER_RULES = {
  bookingRateAdjustmentPercent: [0, 100],
  additionalGuestPerNightEUR: [0, Infinity],
  discountPercent: [0, 100],
  additionalDiscountPercent: [0, 100],
  weeklyDiscountPercent: [0, 100],
  oneNightSurchargePercent: [0, Infinity]
};
const INTEGER_RULES = {
  baseGuests: [1, 4],
  weeklyDiscountMinimumNights: [1, Infinity]
};

export function isValidPricingConfig(config) {
  if (!config || typeof config !== "object") return false;
  return Object.entries(NUMBER_RULES).every(([key, [min, max]]) =>
    Number.isFinite(config[key]) && config[key] >= min && config[key] <= max
  ) && Object.entries(INTEGER_RULES).every(([key, [min, max]]) =>
    Number.isInteger(config[key]) && config[key] >= min && config[key] <= max
  );
}

function nightlyPriceBeforeAdditionalDiscount(basePrice, guestCount, config) {
  const extraGuests = Math.max(0, guestCount - config.baseGuests);
  const withGuestFees = basePrice + extraGuests * config.additionalGuestPerNightEUR;
  return roundCurrency(withGuestFees * (1 - config.discountPercent / 100));
}

export function getNightlyPrice(basePrice, guestCount, config) {
  const before = nightlyPriceBeforeAdditionalDiscount(basePrice, guestCount, config);
  return roundCurrency(before * (1 - config.additionalDiscountPercent / 100));
}

export function isValidRate(price) {
  return Number.isFinite(price) && price > 0;
}

// Returns null when any night in the stay has no published rate.
export function calculateStayPrice({ prices, config, checkin, checkout, guestCount }) {
  if (!prices || !config || !checkin || !checkout || checkout <= checkin) return null;

  let baseTotal = 0;
  let preAdditionalDiscountTotal = 0;
  let finalNightlyTotal = 0;
  let additionalDiscountTotal = 0;
  let nights = 0;
  const extraGuests = Math.max(0, guestCount - config.baseGuests);

  for (let key = checkin; key < checkout; key = addDays(key, 1)) {
    const basePrice = prices[key];
    if (!isValidRate(basePrice)) return null;
    const before = nightlyPriceBeforeAdditionalDiscount(basePrice, guestCount, config);
    const nightly = getNightlyPrice(basePrice, guestCount, config);
    baseTotal += basePrice;
    preAdditionalDiscountTotal += before;
    finalNightlyTotal += nightly;
    additionalDiscountTotal += roundCurrency(before - nightly);
    nights += 1;
  }

  const roundedBaseTotal = roundCurrency(baseTotal);
  const extraGuestTotal = roundCurrency(extraGuests * config.additionalGuestPerNightEUR * nights);
  const standardDiscountTotal = roundCurrency(
    roundedBaseTotal + extraGuestTotal - preAdditionalDiscountTotal
  );

  let weeklyDiscountTotal = 0;
  let oneNightSurchargeTotal = 0;
  if (nights === 1) {
    oneNightSurchargeTotal = roundCurrency(
      finalNightlyTotal * config.oneNightSurchargePercent / 100
    );
  } else if (nights >= config.weeklyDiscountMinimumNights) {
    weeklyDiscountTotal = roundCurrency(finalNightlyTotal * config.weeklyDiscountPercent / 100);
  }

  return {
    nights,
    extraGuests,
    baseTotal: roundedBaseTotal,
    extraGuestTotal,
    standardDiscountTotal,
    weeklyDiscountTotal,
    oneNightSurchargeTotal,
    additionalDiscountTotal: roundCurrency(additionalDiscountTotal),
    total: roundCurrency(finalNightlyTotal - weeklyDiscountTotal + oneNightSurchargeTotal)
  };
}
