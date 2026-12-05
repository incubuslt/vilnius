import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
const pricingConfigs = JSON.parse(
  await readFile(new URL("../src/pricing-config.json", import.meta.url), "utf8")
);
const bundledSource = source.replace(
  'import pricingConfigs from "./pricing-config.json";',
  `const pricingConfigs = ${JSON.stringify(pricingConfigs)};`
);
const { default: worker } = await import(
  `data:text/javascript;base64,${Buffer.from(bundledSource).toString("base64")}`
);

function makeCalendar(start, end) {
  return [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    "END:VEVENT",
    "END:VCALENDAR"
  ].join("\r\n");
}

function makeEnv() {
  return {
    BOOKING_ICAL_URL: "https://ical.booking.com/smolensko.ics",
    AIRBNB_ICAL_URL: "https://www.airbnb.com/calendar/smolensko.ics",
    KAVOL_BOOK_ICAL_URL: "https://ical.booking.com/kavoliuko.ics",
    KAVOL_AIRBNB_ICAL_URL: "https://www.airbnb.com/calendar/kavoliuko.ics",
    TELEGRAM_BOT_TOKEN: "123:test-token",
    TELEGRAM_CHAT_ID: "12345",
    BOOKING_RATE_LIMITER: {
      limit: async () => ({ success: true })
    }
  };
}

function makeRequest(path, { method = "GET", body, origin = "https://mmt.lt" } = {}) {
  return new Request(`https://worker.test${path}`, {
    method,
    headers: {
      Origin: origin,
      "CF-Connecting-IP": "203.0.113.1",
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
}

function futureDate(daysAhead) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Vilnius",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const date = new Date(Date.UTC(values.year, values.month - 1, Number(values.day) + daysAhead));
  return date.toISOString().slice(0, 10);
}

const compactDate = (date) => date.replaceAll("-", "");

async function withMockedFetch(t, mockFetch) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

test("calendar requests use only the selected property's two feeds", async (t) => {
  const requestedUrls = [];
  await withMockedFetch(t, async (input) => {
    const url = new URL(input);
    requestedUrls.push(url.href);
    if (url.pathname.includes("smolensko")) {
      return new Response(makeCalendar("20300101", "20300102"));
    }
    return new Response(makeCalendar("20400101", "20400102"));
  });

  const env = makeEnv();
  const smolensko = await worker.fetch(makeRequest("/api/calendar"), env);
  const smolenskoBody = await smolensko.json();
  assert.equal(smolensko.status, 200);
  assert.equal(smolenskoBody.propertyId, "smolensko-35");
  assert.deepEqual(smolenskoBody.unavailableDates, ["2030-01-01"]);

  requestedUrls.length = 0;
  const kavoliuko = await worker.fetch(
    makeRequest("/api/calendar?propertyId=kavoliuko-14"),
    env
  );
  const kavoliukoBody = await kavoliuko.json();
  assert.equal(kavoliuko.status, 200);
  assert.equal(kavoliukoBody.propertyId, "kavoliuko-14");
  assert.deepEqual(kavoliukoBody.unavailableDates, ["2040-01-01"]);
  assert.equal(requestedUrls.length, 2);
  assert.ok(requestedUrls.every((url) => url.includes("kavoliuko.ics")));
});

test("a blocked first night can be used as checkout but not check-in", async (t) => {
  const blockedStart = futureDate(20);
  await withMockedFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "api.telegram.org") {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(makeCalendar(compactDate(blockedStart), compactDate(futureDate(22))));
  });

  const baseBooking = {
    propertyId: "smolensko-35",
    name: "Test Guest",
    email: "guest@example.com",
    phone: "+37060000000",
    adults: 1,
    children: 0,
    message: "",
    website: ""
  };

  const blockedCheckin = await worker.fetch(
    makeRequest("/api/booking", {
      method: "POST",
      body: { ...baseBooking, checkin: blockedStart, checkout: futureDate(21) }
    }),
    makeEnv()
  );
  assert.equal(blockedCheckin.status, 409);

  const blockedCheckout = await worker.fetch(
    makeRequest("/api/booking", {
      method: "POST",
      body: { ...baseBooking, checkin: futureDate(19), checkout: blockedStart }
    }),
    makeEnv()
  );
  assert.equal(blockedCheckout.status, 200, await blockedCheckout.clone().text());
});

test("booking rejects dates outside the booking window without fetching feeds", async (t) => {
  let fetchCount = 0;
  await withMockedFetch(t, async () => {
    fetchCount += 1;
    throw new Error("Unexpected external request");
  });

  const baseBooking = {
    propertyId: "smolensko-35",
    name: "Test Guest",
    email: "guest@example.com",
    phone: "+37060000000",
    adults: 1,
    children: 0
  };
  for (const [checkin, checkout] of [
    ["2099-01-01", "2099-01-02"],
    [futureDate(-1), futureDate(1)]
  ]) {
    const response = await worker.fetch(
      makeRequest("/api/booking", { method: "POST", body: { ...baseBooking, checkin, checkout } }),
      makeEnv()
    );
    assert.equal(response.status, 400);
  }
  assert.equal(fetchCount, 0);
});

test("GET /api/booking is not served as a calendar request", async (t) => {
  await withMockedFetch(t, async () => {
    throw new Error("Unexpected external request");
  });
  const response = await worker.fetch(makeRequest("/api/booking"), makeEnv());
  assert.equal(response.status, 405);
});

test("cancelled iCal events do not block dates", async (t) => {
  const start = compactDate(futureDate(5));
  const end = compactDate(futureDate(7));
  await withMockedFetch(t, async () => new Response([
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "STATUS:CANCELLED",
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    "END:VEVENT",
    "END:VCALENDAR"
  ].join("\r\n")));
  const response = await worker.fetch(makeRequest("/api/calendar"), makeEnv());
  assert.deepEqual((await response.json()).unavailableDates, []);
});

test("price requests return only available positive nightly rates for Smolensko", async (t) => {
  const requests = [];
  await withMockedFetch(t, async (input, init) => {
    const url = new URL(input);
    assert.equal(url.hostname, "www.booking.com");
    const payload = JSON.parse(init.body);
    const { startDate, amountOfDays } = payload.variables.input.searchConfig.searchConfigDate;
    requests.push({ url, payload, startDate, amountOfDays });

    const nextDate = new Date(`${startDate}T00:00:00Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    const nextDateKey = nextDate.toISOString().slice(0, 10);
    return new Response(JSON.stringify({
      data: {
        availabilityCalendar: {
          hotelId: 17547944,
          days: [
            { checkin: startDate, available: true, avgPriceFormatted: "€\u00a094" },
            { checkin: nextDateKey, available: false, avgPriceFormatted: "€\u00a0100" },
            { checkin: nextDateKey, available: true, avgPriceFormatted: "€\u00a00" }
          ]
        }
      }
    }));
  });

  const response = await worker.fetch(
    makeRequest("/api/prices?propertyId=smolensko-35"),
    makeEnv()
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.propertyId, "smolensko-35");
  assert.equal(body.pricingSupported, true);
  assert.deepEqual(body.pricingConfig, pricingConfigs["smolensko-35"]);
  const adjustedStartPrice = Math.round((
    94 * (1 - pricingConfigs["smolensko-35"].bookingRateAdjustmentPercent / 100) +
    Number.EPSILON
  ) * 100) / 100;
  assert.ok(requests.length >= 2 && requests.length <= 3);
  assert.ok(requests.every(({ url, payload, amountOfDays }) =>
    payload.variables.input.searchConfig.nbAdults === 1 &&
    url.searchParams.get("group_adults") === "1" &&
    amountOfDays > 0 &&
    amountOfDays <= 61
  ));
  for (const { startDate } of requests) {
    assert.equal(body.prices[startDate], adjustedStartPrice);
    const nextDate = new Date(`${startDate}T00:00:00Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    assert.equal(body.prices[nextDate.toISOString().slice(0, 10)], undefined);
  }
});

test("Kavoliuko booking notifications identify the selected apartment", async (t) => {
  const requestedUrls = [];
  let telegramMessage = "";
  await withMockedFetch(t, async (input, init) => {
    const url = new URL(input);
    requestedUrls.push(url.href);
    if (url.hostname === "api.telegram.org") {
      telegramMessage = JSON.parse(init.body).text;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR");
  });

  const booking = {
    propertyId: "kavoliuko-14",
    name: "Test Guest",
    email: "guest@example.com",
    phone: "+37060000000",
    checkin: futureDate(30),
    checkout: futureDate(31),
    adults: 2,
    children: 0,
    message: "",
    website: "",
    priceEstimate: {
      nights: 1,
      guests: 2,
      baseTotal: 100,
      extraGuestTotal: 5,
      directBookingDiscountTotal: 0,
      weeklyDiscountTotal: 0,
      oneNightSurchargeTotal: 12.6,
      additionalDiscountTotal: 21,
      total: 96.6
    }
  };
  const response = await worker.fetch(
    makeRequest("/api/booking", { method: "POST", body: booking }),
    makeEnv()
  );

  assert.equal(response.status, 200, await response.clone().text());
  assert.ok(requestedUrls.some((url) => url.includes("kavoliuko.ics")));
  assert.ok(requestedUrls.every((url) => !url.includes("smolensko.ics")));
  assert.match(telegramMessage, /New booking request — Kavoliuko 14/);
  assert.match(telegramMessage, /Property: Kavoliuko 14/);
  assert.match(telegramMessage, /Price estimate \(1 night · 2 guests\):/);
  assert.match(telegramMessage, /Booking\.com base rate \(1 guest\): €100/);
  assert.match(telegramMessage, /Extra guests \(1 × €5 × 1 night\): \+€5/);
  assert.match(telegramMessage, /Direct booking discount: −€21/);
  assert.match(telegramMessage, /Estimated stay total: €97/);
});

test("Kavoliuko price requests use its configured one-guest rate", async (t) => {
  const requests = [];
  await withMockedFetch(t, async (input, init) => {
    const url = new URL(input);
    const payload = JSON.parse(init.body);
    const { startDate, amountOfDays } = payload.variables.input.searchConfig.searchConfigDate;
    requests.push({ url, payload, startDate, amountOfDays });

    return new Response(JSON.stringify({
      data: {
        availabilityCalendar: {
          hotelId: 11041395,
          days: [
            { checkin: startDate, available: true, avgPriceFormatted: "€\u00a0107" }
          ]
        }
      }
    }));
  });

  const response = await worker.fetch(
    makeRequest("/api/prices?propertyId=kavoliuko-14"),
    makeEnv()
  );
  const body = await response.json();
  const config = pricingConfigs["kavoliuko-14"];
  const expectedRate = Math.round((
    107 * (1 - config.bookingRateAdjustmentPercent / 100) +
    Number.EPSILON
  ) * 100) / 100;

  assert.equal(expectedRate, 83);
  assert.equal(response.status, 200);
  assert.equal(body.propertyId, "kavoliuko-14");
  assert.equal(body.pricingSupported, true);
  assert.deepEqual(body.pricingConfig, config);
  assert.ok(requests.length >= 2 && requests.length <= 3);
  assert.ok(requests.every(({ url, payload, amountOfDays }) =>
    payload.variables.input.searchConfig.nbAdults === 1 &&
    url.searchParams.get("group_adults") === "1" &&
    !url.searchParams.has("all_sr_blocks") &&
    amountOfDays > 0 &&
    amountOfDays <= 61
  ));
  for (const { startDate } of requests) {
    assert.equal(body.prices[startDate], expectedRate);
  }
});

test("Smolensko booking notifications include the itemized price estimate", async (t) => {
  const pricingConfig = pricingConfigs["smolensko-35"];
  let telegramMessage = "";
  await withMockedFetch(t, async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "api.telegram.org") {
      telegramMessage = JSON.parse(init.body).text;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR");
  });

  const roundCurrency = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
  const baseTotal = 100;
  const directBookingDiscountTotal = roundCurrency(
    baseTotal * pricingConfig.discountPercent / 100
  );
  const beforeAdditionalDiscount = baseTotal - directBookingDiscountTotal;
  const additionalDiscountTotal = roundCurrency(
    beforeAdditionalDiscount * pricingConfig.additionalDiscountPercent / 100
  );
  const discountedTotal = beforeAdditionalDiscount - additionalDiscountTotal;
  const oneNightSurchargeTotal = roundCurrency(
    discountedTotal * pricingConfig.oneNightSurchargePercent / 100
  );
  const total = roundCurrency(discountedTotal + oneNightSurchargeTotal);
  const booking = {
    propertyId: "smolensko-35",
    name: "Test Guest",
    email: "guest@example.com",
    phone: "+37060000000",
    checkin: futureDate(30),
    checkout: futureDate(31),
    adults: 1,
    children: 0,
    message: "",
    priceEstimate: {
      nights: 1,
      guests: 1,
      baseTotal,
      extraGuestTotal: 0,
      directBookingDiscountTotal,
      weeklyDiscountTotal: 0,
      oneNightSurchargeTotal,
      additionalDiscountTotal,
      total
    }
  };
  const response = await worker.fetch(
    makeRequest("/api/booking", { method: "POST", body: booking }),
    makeEnv()
  );

  assert.equal(response.status, 200, await response.clone().text());
  assert.match(telegramMessage, /\n\nPrice estimate \(1 night · 1 guest\):/);
  assert.match(telegramMessage, /Booking\.com base rate \(1 guest\): €100/);
  assert.match(telegramMessage, /Direct booking discount: −/);
  assert.doesNotMatch(telegramMessage, /additional discount/i);
  if (oneNightSurchargeTotal > 0) {
    assert.match(
      telegramMessage,
      new RegExp(`One-night surcharge \\(${pricingConfig.oneNightSurchargePercent}%\\): \\+`)
    );
  }
  assert.doesNotMatch(telegramMessage, /additional discount/i);
  assert.ok(telegramMessage.endsWith(
    `Estimated stay total: ${new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: "EUR",
      maximumFractionDigits: 0
    }).format(total)}`
  ));
});

test("booking rejects inconsistent price estimates before fetching calendars", async (t) => {
  let fetchCount = 0;
  await withMockedFetch(t, async () => {
    fetchCount += 1;
    throw new Error("Unexpected external request");
  });

  const response = await worker.fetch(
    makeRequest("/api/booking", {
      method: "POST",
      body: {
        propertyId: "smolensko-35",
        name: "Test Guest",
        email: "guest@example.com",
        phone: "+37060000000",
        checkin: futureDate(30),
        checkout: futureDate(31),
        adults: 1,
        children: 0,
        priceEstimate: {
          nights: 1,
          guests: 1,
          baseTotal: 100,
          extraGuestTotal: 0,
          directBookingDiscountTotal: 0,
          weeklyDiscountTotal: 0,
          oneNightSurchargeTotal: 0,
          additionalDiscountTotal: 0,
          total: 99
        }
      }
    }),
    makeEnv()
  );

  assert.equal(response.status, 400);
  assert.equal(fetchCount, 0);
});

test("unknown property IDs are rejected without fetching feeds", async (t) => {
  let fetchCount = 0;
  await withMockedFetch(t, async () => {
    fetchCount += 1;
    throw new Error("Unexpected external request");
  });

  const response = await worker.fetch(
    makeRequest("/api/calendar?propertyId=unknown-property"),
    makeEnv()
  );

  assert.equal(response.status, 400);
  assert.equal(fetchCount, 0);

  const bookingResponse = await worker.fetch(
    makeRequest("/api/booking", {
      method: "POST",
      body: { propertyId: "unknown-property", website: "" }
    }),
    makeEnv()
  );
  assert.equal(bookingResponse.status, 400);
  assert.equal(fetchCount, 0);
});
