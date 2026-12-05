import {
  DATE_KEY_PATTERN,
  addMonths,
  daysInMonth,
  firstOfMonth,
  formatDate,
  formatMonth,
  getBookingWindow,
  getTodayKey,
  hasUnavailableNight,
  mondayOffset
} from "./dates.js";
import {
  calculateStayPrice,
  getNightlyPrice,
  isValidPricingConfig,
  isValidRate,
  roundCurrency
} from "./pricing.js";

const API_BASE_URL = "https://smolensko-calendar-api.vilnius-mmt.workers.dev/api";
const REQUEST_TIMEOUT_MS = 15000;
const BOOKING_TIMEOUT_MS = 30000;
const MAX_GUESTS = 4;
const MAX_CHILDREN = 3;
const MAX_MESSAGE_LENGTH = 300;
const DEFAULT_PROPERTY_ID = "smolensko-35";
const NETWORK_ERROR = "Could not reach the server. Please check your connection and try again.";

const properties = new Map([
  ["smolensko-35", { name: "Smolensko 35" }],
  ["kavoliuko-14", { name: "Kavoliuko 14" }]
]);

const state = {
  propertyId: DEFAULT_PROPERTY_ID,
  unavailableDates: null,
  prices: null,
  pricingConfig: null,
  pricingLoading: true,
  pricingError: false,
  calendarLoading: true,
  calendarError: "",
  requestId: 0,
  submitting: false,
  monthKey: firstOfMonth(getTodayKey()),
  checkin: "",
  checkout: ""
};

const $ = (id) => document.getElementById(id);
const elements = {
  propertyTabs: [...document.querySelectorAll("[data-property-id]")],
  bookingPanel: $("booking-panel"),
  calendarHeading: $("calendar-heading"),
  calendarDays: $("calendar-days"),
  calendarStatus: $("calendar-status"),
  calendarPriceNote: $("calendar-price-note"),
  retryCalendar: $("retry-calendar"),
  monthTitle: $("month-title"),
  previousMonth: $("previous-month"),
  nextMonth: $("next-month"),
  checkinSummary: $("checkin-summary"),
  checkoutSummary: $("checkout-summary"),
  clearDates: $("clear-dates"),
  priceSummary: $("price-summary"),
  priceTotal: $("price-total"),
  priceMeta: $("price-meta"),
  priceDetails: $("price-details"),
  checkinInput: $("checkin-input"),
  checkoutInput: $("checkout-input"),
  adultCount: $("adult-count"),
  childCount: $("child-count"),
  message: $("guest-message"),
  messageCharacterCount: $("message-character-count"),
  submitButton: $("submit-button"),
  submitButtonPrice: $("booking-submit-price"),
  form: $("booking-form"),
  feedback: $("form-feedback")
};

const currencyFormatters = new Map();
function formatCurrency(value, maximumFractionDigits = 2) {
  if (!currencyFormatters.has(maximumFractionDigits)) {
    currencyFormatters.set(maximumFractionDigits, new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: "EUR",
      minimumFractionDigits: 0,
      maximumFractionDigits
    }));
  }
  return currencyFormatters.get(maximumFractionDigits).format(value);
}

const plural = (count, singular, pluralForm = `${singular}s`) =>
  `${count} ${count === 1 ? singular : pluralForm}`;

async function fetchJson(path, { params, timeout = REQUEST_TIMEOUT_MS, ...options } = {}) {
  const url = new URL(`${API_BASE_URL}/${path}`);
  for (const [name, value] of Object.entries(params || {})) url.searchParams.set(name, value);

  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: { Accept: "application/json", ...options.headers },
      signal: AbortSignal.timeout(timeout)
    });
  } catch (cause) {
    throw new Error(NETWORK_ERROR, { cause });
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    // Reported below with the HTTP status.
  }
  if (!response.ok) throw new Error(body?.error || `The server returned HTTP ${response.status}.`);
  if (body === null) throw new Error("The server returned an unreadable response.");
  return body;
}

function getGuestCount() {
  const adults = Number(elements.adultCount.value) || state.pricingConfig?.baseGuests || 1;
  return adults + (Number(elements.childCount.value) || 0);
}

/* ---------- Data loading ---------- */

function isStale(requestId) {
  return requestId !== state.requestId;
}

async function loadPrices(propertyId, requestId) {
  try {
    const result = await fetchJson("prices", { params: { propertyId } });
    const { prices, pricingConfig } = result;
    if (result.propertyId !== propertyId ||
        result.pricingSupported !== true ||
        !prices || typeof prices !== "object" || Array.isArray(prices) ||
        !isValidPricingConfig(pricingConfig) ||
        !Object.entries(prices).every(([date, price]) =>
          DATE_KEY_PATTERN.test(date) && isValidRate(price)
        )) {
      throw new Error("Price service returned invalid pricing data");
    }
    if (isStale(requestId)) return;
    state.prices = prices;
    state.pricingConfig = pricingConfig;
  } catch (error) {
    if (isStale(requestId)) return;
    console.error(`Unable to load rates for ${properties.get(propertyId).name}:`, error);
    state.prices = {};
    state.pricingConfig = null;
    state.pricingError = true;
  } finally {
    if (!isStale(requestId)) {
      state.pricingLoading = false;
      renderCalendar();
    }
  }
}

async function loadAvailability(propertyId, requestId) {
  try {
    const calendar = await fetchJson("calendar", { params: { propertyId } });
    if (isStale(requestId)) return;
    if (calendar.propertyId !== propertyId ||
        !Array.isArray(calendar.unavailableDates) ||
        !calendar.unavailableDates.every((date) => DATE_KEY_PATTERN.test(date))) {
      throw new Error("Calendar service returned invalid availability data");
    }
    state.unavailableDates = new Set(calendar.unavailableDates);
  } catch (error) {
    if (isStale(requestId)) return;
    console.error(`Unable to load availability for ${properties.get(propertyId).name}:`, error);
    state.calendarError = "Availability could not be loaded. Please try again.";
  } finally {
    if (!isStale(requestId)) {
      state.calendarLoading = false;
      renderCalendar();
    }
  }
}

function loadProperty() {
  const requestId = ++state.requestId;
  Object.assign(state, {
    unavailableDates: null,
    prices: null,
    pricingConfig: null,
    pricingLoading: true,
    pricingError: false,
    calendarLoading: true,
    calendarError: ""
  });
  renderCalendar();
  void loadPrices(state.propertyId, requestId);
  void loadAvailability(state.propertyId, requestId);
}

/* ---------- Calendar rendering ---------- */

function renderStatus(bookingWindow) {
  const status = elements.calendarStatus;
  status.classList.toggle("error", Boolean(state.calendarError));
  elements.retryCalendar.hidden = !state.calendarError;
  if (state.calendarError) {
    status.textContent = state.calendarError;
  } else if (state.calendarLoading || !state.unavailableDates) {
    status.textContent = "Checking availability… Dates are disabled until it loads.";
  } else {
    status.textContent =
      `Choose your check-in and check-out dates. Requests are open through ${formatDate(bookingWindow.lastDate)}.`;
  }
}

function renderPriceNote() {
  const note = elements.calendarPriceNote;
  note.hidden = false;
  if (state.pricingError) {
    note.textContent = "Rates could not be loaded and are temporarily unavailable.";
  } else if (state.pricingLoading || !state.pricingConfig) {
    note.textContent = "Loading rates…";
  } else {
    const guestCount = getGuestCount();
    note.textContent =
      `Nightly rates shown for ${plural(guestCount, "guest")}; ` +
      `${formatCurrency(state.pricingConfig.additionalGuestPerNightEUR)} per extra guest/night. ` +
      "Stay adjustments appear in the estimate.";
  }
}

function describeDay({ booked, past, outsideWindow, checkoutOnly, unknown, blockedCheckoutAvailable }) {
  if (booked && blockedCheckoutAvailable) return "booked night, available for check-out";
  if (booked) return "booked";
  if (past) return "past";
  if (outsideWindow) return "outside the booking window";
  if (checkoutOnly) return "available for check-out only";
  if (unknown) return "availability not loaded";
  return "available";
}

function renderDay(key, dayNumber, context) {
  const { today, bookingWindow, unavailable, guestCount } = context;
  const booked = Boolean(unavailable?.has(key));
  const past = key < today;
  const outsideWindow = key > bookingWindow.lastDate;
  const selected = key === state.checkin || key === state.checkout;
  const inRange = Boolean(state.checkin && state.checkout && key > state.checkin && key < state.checkout);
  const unknown = !unavailable;
  const startsNewSelection = !state.checkin || Boolean(state.checkout) || key <= state.checkin;
  const checkoutOnly = key === bookingWindow.lastDate && startsNewSelection;
  const blockedCheckoutAvailable = Boolean(
    unavailable && state.checkin && !state.checkout && key > state.checkin &&
    !hasUnavailableNight(state.checkin, key, unavailable)
  );
  const disabled = past || unknown || outsideWindow || checkoutOnly ||
    (booked && !blockedCheckoutAvailable);

  const basePrice = state.prices?.[key];
  const nightly = state.pricingConfig && isValidRate(basePrice)
    ? getNightlyPrice(basePrice, guestCount, state.pricingConfig)
    : null;
  const priceText = nightly ? formatCurrency(nightly, 0) : "";

  const classes = ["day"];
  if (booked) classes.push("booked");
  if (booked && blockedCheckoutAvailable) classes.push("checkout-available");
  if (past) classes.push("past");
  if (outsideWindow || checkoutOnly) classes.push("outside-window");
  if (selected) classes.push("selected");
  else if (inRange) classes.push("in-range");
  if (unknown && !past) classes.push("unknown");

  const availability = describeDay({
    booked, past, outsideWindow, checkoutOnly, unknown, blockedCheckoutAvailable
  });
  const priceLabel = priceText ? `, ${priceText} per night for ${plural(guestCount, "guest")}` : "";
  const label = `${formatDate(key)}, ${availability}${priceLabel}`;
  return `<button class="${classes.join(" ")}" type="button" data-date="${key}" ` +
    `aria-label="${label}"${disabled ? " disabled" : ""}${selected ? ' aria-pressed="true"' : ""}>` +
    `<span class="day-number">${dayNumber}</span>` +
    `${priceText ? `<span class="day-price">${priceText}</span>` : ""}</button>`;
}

function renderCalendar() {
  const today = getTodayKey();
  const bookingWindow = getBookingWindow(today);
  const hadFocus = elements.calendarDays.contains(document.activeElement);
  const focusedDate = hadFocus ? document.activeElement.dataset.date : null;

  elements.monthTitle.textContent = formatMonth(state.monthKey);
  elements.previousMonth.disabled = state.monthKey <= bookingWindow.firstMonth;
  elements.nextMonth.disabled = state.monthKey >= bookingWindow.lastMonth;
  renderStatus(bookingWindow);
  renderPriceNote();

  const context = {
    today,
    bookingWindow,
    unavailable: state.unavailableDates,
    guestCount: getGuestCount()
  };
  const monthPrefix = state.monthKey.slice(0, 8);
  const leadingBlanks = mondayOffset(state.monthKey);
  const monthLength = daysInMonth(state.monthKey);
  const cellCount = Math.ceil((leadingBlanks + monthLength) / 7) * 7;
  let html = "";
  for (let index = 0; index < cellCount; index += 1) {
    const dayNumber = index - leadingBlanks + 1;
    html += dayNumber < 1 || dayNumber > monthLength
      ? '<span class="day outside" aria-hidden="true"></span>'
      : renderDay(`${monthPrefix}${String(dayNumber).padStart(2, "0")}`, dayNumber, context);
  }
  elements.calendarDays.innerHTML = html;

  // Rebuilding the grid drops keyboard focus; put it back on the same date.
  if (focusedDate) {
    const button = elements.calendarDays.querySelector(`[data-date="${focusedDate}"]:not(:disabled)`);
    button?.focus();
  }

  elements.checkinSummary.textContent = formatDate(state.checkin);
  elements.checkoutSummary.textContent = formatDate(state.checkout);
  elements.clearDates.hidden = !state.checkin;
  renderPriceSummary();

  elements.checkinInput.value = state.checkin;
  elements.checkoutInput.value = state.checkout;
  elements.checkinInput.min = today;
  elements.checkinInput.max = bookingWindow.lastCheckin;
  elements.checkoutInput.min = state.checkin || today;
  elements.checkoutInput.max = bookingWindow.lastDate;
}

function setPriceSummary(total, meta, rows = []) {
  elements.priceTotal.textContent = total;
  elements.priceMeta.textContent = meta;
  elements.priceDetails.replaceChildren(...rows.map(({ label, amount, prefix = "" }) => {
    const row = document.createElement("div");
    row.className = "price-detail-row";
    const labelElement = document.createElement("span");
    labelElement.textContent = label;
    const amountElement = document.createElement("span");
    amountElement.textContent = `${prefix}${formatCurrency(amount, 0)}`;
    row.append(labelElement, amountElement);
    return row;
  }));
}

function getPriceRows(estimate) {
  const config = state.pricingConfig;
  const rows = [{
    label: `Booking.com base rate (${plural(config.baseGuests, "guest")})`,
    amount: estimate.baseTotal
  }];
  if (estimate.extraGuestTotal > 0) {
    rows.push({
      label: `Extra guests (${estimate.extraGuests} × ${formatCurrency(config.additionalGuestPerNightEUR)} × ${plural(estimate.nights, "night")})`,
      amount: estimate.extraGuestTotal,
      prefix: "+"
    });
  }
  const directDiscount = estimate.standardDiscountTotal + estimate.additionalDiscountTotal;
  if (directDiscount > 0) {
    rows.push({ label: "Direct booking discount", amount: roundCurrency(directDiscount), prefix: "−" });
  }
  if (estimate.weeklyDiscountTotal > 0) {
    rows.push({
      label: `Weekly discount (${config.weeklyDiscountPercent}%)`,
      amount: estimate.weeklyDiscountTotal,
      prefix: "−"
    });
  }
  if (estimate.oneNightSurchargeTotal > 0) {
    rows.push({
      label: `One-night surcharge (${config.oneNightSurchargePercent}%)`,
      amount: estimate.oneNightSurchargeTotal,
      prefix: "+"
    });
  }
  return rows;
}

function renderPriceSummary() {
  elements.submitButtonPrice.textContent = "";

  if (!state.checkin || !state.checkout) {
    setPriceSummary("—", "Choose check-in and check-out to see your estimate.");
  } else if (state.pricingLoading) {
    setPriceSummary("Loading…", "Fetching nightly rates.");
  } else if (state.pricingError || !state.pricingConfig) {
    setPriceSummary("Unavailable", "Rates could not be loaded. You can still send a request.");
  } else {
    const guestCount = getGuestCount();
    const estimate = calculateStayPrice({
      prices: state.prices,
      config: state.pricingConfig,
      checkin: state.checkin,
      checkout: state.checkout,
      guestCount
    });
    if (!estimate) {
      setPriceSummary("Unavailable", "A rate is missing for one or more selected nights. You can still send a request.");
      return;
    }
    const total = formatCurrency(estimate.total, 0);
    elements.submitButtonPrice.textContent = ` · ${total}`;
    setPriceSummary(
      total,
      `${plural(estimate.nights, "night")} · ${plural(guestCount, "guest")}`,
      getPriceRows(estimate)
    );
  }
}

/* ---------- Selection ---------- */

function selectDate(dateKey) {
  const unavailable = state.unavailableDates;
  const today = getTodayKey();
  const bookingWindow = getBookingWindow(today);
  if (!unavailable || dateKey < today || dateKey > bookingWindow.lastDate) return;

  const startsNewSelection = !state.checkin || Boolean(state.checkout) || dateKey <= state.checkin;
  if (startsNewSelection) {
    if (dateKey > bookingWindow.lastCheckin || unavailable.has(dateKey)) return;
    state.checkin = dateKey;
    state.checkout = "";
  } else if (hasUnavailableNight(state.checkin, dateKey, unavailable)) {
    // The range crosses a booked night, so treat the click as a fresh check-in.
    state.checkin = dateKey;
    state.checkout = "";
  } else {
    state.checkout = dateKey;
  }
  hideFormMessage();
  renderCalendar();
}

function clearDates() {
  state.checkin = "";
  state.checkout = "";
  hideFormMessage();
  renderCalendar();
}

function changeMonth(offset) {
  const bookingWindow = getBookingWindow(getTodayKey());
  const monthKey = addMonths(state.monthKey, offset);
  if (monthKey < bookingWindow.firstMonth || monthKey > bookingWindow.lastMonth) return;

  state.monthKey = monthKey;
  renderCalendar();
  // A disabled button cannot hold focus; hand it to the opposite control.
  if (elements.previousMonth.disabled && document.activeElement === document.body) {
    elements.nextMonth.focus();
  } else if (elements.nextMonth.disabled && document.activeElement === document.body) {
    elements.previousMonth.focus();
  }
}

function setActiveProperty(propertyId, { updateUrl = true } = {}) {
  const property = properties.get(propertyId);
  if (!property) return;

  state.propertyId = propertyId;
  state.checkin = "";
  state.checkout = "";
  document.documentElement.dataset.property = propertyId;
  document.title = `${property.name} | Stay in Vilnius`;
  elements.calendarHeading.textContent = `${property.name} availability`;
  for (const tab of elements.propertyTabs) {
    const selected = tab.dataset.propertyId === propertyId;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected) elements.bookingPanel.setAttribute("aria-labelledby", tab.id);
  }
  if (updateUrl) {
    const url = new URL(location.href);
    if (propertyId === DEFAULT_PROPERTY_ID) url.searchParams.delete("property");
    else url.searchParams.set("property", propertyId);
    history.replaceState(null, "", url);
  }
  hideFormMessage();
  loadProperty();
}

/* ---------- Form ---------- */

function updateGuestOptions() {
  const adults = Number(elements.adultCount.value);
  elements.adultCount.classList.toggle("has-selection", adults > 0);
  const maxChildren = adults > 0 ? Math.min(MAX_CHILDREN, MAX_GUESTS - adults) : MAX_CHILDREN;
  const previous = Number(elements.childCount.value) || 0;
  const selected = previous <= maxChildren ? previous : 0;

  const options = [];
  for (let count = 0; count <= maxChildren; count += 1) {
    const option = new Option(count === 0 ? "No children" : plural(count, "child", "children"), String(count));
    option.selected = count === selected;
    options.push(option);
  }
  elements.childCount.replaceChildren(...options);
  elements.childCount.disabled = maxChildren === 0;
}

function updateMessageCount() {
  elements.messageCharacterCount.textContent = `${elements.message.value.length} / ${MAX_MESSAGE_LENGTH}`;
}

function showFormMessage(message, isError = false) {
  elements.feedback.textContent = message;
  elements.feedback.classList.toggle("error", isError);
  elements.feedback.classList.add("visible");
  elements.feedback.setAttribute("role", isError ? "alert" : "status");
}

function hideFormMessage() {
  elements.feedback.classList.remove("visible");
}

function setSubmitting(submitting) {
  state.submitting = submitting;
  elements.submitButton.disabled = submitting;
  elements.submitButton.setAttribute("aria-busy", String(submitting));
  for (const tab of elements.propertyTabs) tab.disabled = submitting;
}

function resetForm() {
  elements.form.reset();
  state.checkin = "";
  state.checkout = "";
  updateGuestOptions();
  updateMessageCount();
  renderCalendar();
}

function getBookingError({ checkin, checkout, adults, children, message }) {
  const bookingWindow = getBookingWindow(getTodayKey());
  if (message.length > MAX_MESSAGE_LENGTH) {
    return `Please keep your message to ${MAX_MESSAGE_LENGTH} characters or fewer.`;
  }
  if (!Number.isInteger(adults) || adults < 1 || adults > MAX_GUESTS ||
      !Number.isInteger(children) || children < 0 || children > MAX_CHILDREN ||
      adults + children > MAX_GUESTS) {
    return `The total number of adults and children cannot exceed ${MAX_GUESTS}.`;
  }
  if (!state.unavailableDates) {
    return "Availability is not loaded, so we can’t verify the selected dates yet. Please try again shortly.";
  }
  if (!DATE_KEY_PATTERN.test(checkin) || !DATE_KEY_PATTERN.test(checkout) || checkout <= checkin) {
    return "Please select a valid check-in and a later check-out date.";
  }
  if (checkin < getTodayKey()) return "Check-in cannot be in the past.";
  if (checkin > bookingWindow.lastCheckin || checkout > bookingWindow.lastDate) {
    return `Please choose dates within the booking window, through ${formatDate(bookingWindow.lastDate)}.`;
  }
  if (hasUnavailableNight(checkin, checkout, state.unavailableDates)) {
    return "Those dates include a booked night. Please choose another date range.";
  }
  return "";
}

async function submitBooking(event) {
  event.preventDefault();
  if (state.submitting) return;

  const propertyId = state.propertyId;
  const formData = new FormData(elements.form);
  const adults = Number(elements.adultCount.value);
  const children = Number(elements.childCount.value) || 0;
  const booking = {
    checkin: String(formData.get("checkin") || ""),
    checkout: String(formData.get("checkout") || ""),
    adults,
    children,
    message: String(formData.get("message") || "")
  };
  const error = getBookingError(booking);
  if (error) {
    showFormMessage(error, true);
    return;
  }

  const guests = adults + children;
  const estimate = calculateStayPrice({
    prices: state.prices,
    config: state.pricingConfig,
    checkin: booking.checkin,
    checkout: booking.checkout,
    guestCount: guests
  });
  const priceEstimate = estimate && {
    nights: estimate.nights,
    guests,
    baseTotal: estimate.baseTotal,
    extraGuestTotal: estimate.extraGuestTotal,
    directBookingDiscountTotal: estimate.standardDiscountTotal,
    weeklyDiscountTotal: estimate.weeklyDiscountTotal,
    oneNightSurchargeTotal: estimate.oneNightSurchargeTotal,
    additionalDiscountTotal: estimate.additionalDiscountTotal,
    total: estimate.total
  };

  setSubmitting(true);
  showFormMessage("Sending your request securely…");
  try {
    const result = await fetchJson("booking", {
      method: "POST",
      timeout: BOOKING_TIMEOUT_MS,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        propertyId,
        name: formData.get("name"),
        email: formData.get("email"),
        phone: formData.get("phone"),
        website: formData.get("website"),
        ...booking,
        guests,
        priceEstimate
      })
    });
    resetForm();
    showFormMessage(result.message || "Your request was sent. We’ll contact you soon.");
  } catch (submitError) {
    console.error("Unable to submit booking request:", submitError);
    showFormMessage(submitError.message || "We could not send your request. Please try again later.", true);
  } finally {
    setSubmitting(false);
  }
}

// Keeps the form's date fields and the calendar selection in sync, reverting a
// field to the calendar's value whenever the typed date is not bookable.
function handleDateInput(input) {
  const reject = (message) => {
    showFormMessage(message, true);
    renderCalendar();
  };
  const unavailable = state.unavailableDates;
  if (!unavailable) return reject("Availability is still loading. Please try again in a moment.");

  const today = getTodayKey();
  const bookingWindow = getBookingWindow(today);
  const windowMessage = `Please choose dates within the booking window, through ${formatDate(bookingWindow.lastDate)}.`;
  const value = input.value;
  if (value && !DATE_KEY_PATTERN.test(value)) return reject("Please enter a valid date.");

  let { checkin, checkout } = state;
  if (input === elements.checkinInput) {
    if (value) {
      if (value < today) return reject("Check-in cannot be in the past.");
      if (value > bookingWindow.lastCheckin) return reject(windowMessage);
      if (unavailable.has(value)) return reject("That date is already booked. Please choose an available date.");
    }
    checkin = value;
    // Moving check-in past or across a booked night just clears the old check-out.
    if (!checkin || checkout <= checkin || hasUnavailableNight(checkin, checkout, unavailable)) {
      checkout = "";
    }
    if (checkin) state.monthKey = firstOfMonth(checkin);
  } else {
    if (value) {
      if (!checkin) return reject("Please choose a check-in date first.");
      if (value <= checkin) return reject("Check-out must be later than check-in.");
      if (value > bookingWindow.lastDate) return reject(windowMessage);
      if (hasUnavailableNight(checkin, value, unavailable)) {
        return reject("Your date range includes a booked night. Please choose different dates.");
      }
    }
    checkout = value;
  }

  state.checkin = checkin;
  state.checkout = checkout;
  hideFormMessage();
  renderCalendar();
}

/* ---------- Events ---------- */

elements.previousMonth.addEventListener("click", () => changeMonth(-1));
elements.nextMonth.addEventListener("click", () => changeMonth(1));
elements.clearDates.addEventListener("click", clearDates);
elements.retryCalendar.addEventListener("click", loadProperty);
elements.calendarDays.addEventListener("click", (event) => {
  const button = event.target.closest("[data-date]");
  if (button && !button.disabled) selectDate(button.dataset.date);
});
elements.form.addEventListener("submit", submitBooking);
elements.message.addEventListener("input", updateMessageCount);
for (const select of [elements.adultCount, elements.childCount]) {
  select.addEventListener("change", () => {
    updateGuestOptions();
    renderCalendar();
  });
}
for (const input of [elements.checkinInput, elements.checkoutInput]) {
  input.addEventListener("change", () => handleDateInput(input));
}

elements.propertyTabs.forEach((tab, index, tabs) => {
  tab.addEventListener("click", () => {
    if (tab.dataset.propertyId !== state.propertyId) setActiveProperty(tab.dataset.propertyId);
  });
  tab.addEventListener("keydown", (event) => {
    const targets = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1
    };
    if (!(event.key in targets)) return;
    event.preventDefault();
    const nextTab = tabs[targets[event.key]];
    nextTab.focus();
    if (nextTab.dataset.propertyId !== state.propertyId) setActiveProperty(nextTab.dataset.propertyId);
  });
});

/* ---------- Start ---------- */

const requestedProperty = new URLSearchParams(location.search).get("property");
updateGuestOptions();
updateMessageCount();
setActiveProperty(properties.has(requestedProperty) ? requestedProperty : DEFAULT_PROPERTY_ID, {
  updateUrl: false
});
