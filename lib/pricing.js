/**
 * Shared pricing, shipping, Canadian provincial tax, and rental date utilities.
 * Used by both Express backend (app.js) and automated tests.
 */

const CANADIAN_TAX_RATES = {
  AB: { rate: 0.05, label: "GST (5%)" },
  BC: { rate: 0.12, label: "GST + PST (12%)" },
  MB: { rate: 0.12, label: "GST + PST (12%)" },
  NB: { rate: 0.15, label: "HST (15%)" },
  NL: { rate: 0.15, label: "HST (15%)" },
  NS: { rate: 0.15, label: "HST (15%)" },
  NT: { rate: 0.05, label: "GST (5%)" },
  NU: { rate: 0.05, label: "GST (5%)" },
  ON: { rate: 0.13, label: "HST (13%)" },
  PE: { rate: 0.15, label: "HST (15%)" },
  QC: { rate: 0.14975, label: "GST + QST (14.975%)" },
  SK: { rate: 0.11, label: "GST + PST (11%)" },
  YT: { rate: 0.05, label: "GST (5%)" },
};

const RENTAL_BUFFER_DAYS = 2;
const DEFAULT_RENTAL_DEPOSIT = 250;

function roundCurrency(amount) {
  return Math.round((Number(amount) || 0) * 100) / 100;
}

function getShippingFee(method) {
  if (method === "white_glove_courier") return 25;
  if (method === "canada_post_xpresspost" || method === "canada_post_returnable") return 35;
  if (method === "canada_post_post_office") return 18.5;
  return 0;
}

function getCanadianTax(provinceCode, taxableAmount) {
  const code = String(provinceCode || "ON").trim().toUpperCase();
  const config = CANADIAN_TAX_RATES[code] || CANADIAN_TAX_RATES.ON;
  const base = Math.max(0, Number(taxableAmount) || 0);
  const amount = roundCurrency(base * config.rate);
  return {
    province: CANADIAN_TAX_RATES[code] ? code : "ON",
    rate: config.rate,
    label: config.label,
    amount,
  };
}

function parseIsoDate(isoStr) {
  if (!isoStr || typeof isoStr !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoStr.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return date;
}

function addDaysIso(isoStr, deltaDays) {
  const d = parseIsoDate(isoStr);
  if (!d) return null;
  const next = new Date(d.getTime() + Number(deltaDays || 0) * 86400000);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const day = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function calculateRentalDays(startDateStr, endDateStr) {
  const d1 = parseIsoDate(startDateStr);
  const d2 = parseIsoDate(endDateStr);
  if (!d1 || !d2) return null;
  const diffDays = Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays < 1) return null;
  return diffDays;
}

function getRentalSecurityDeposit(product) {
  const raw = product?.rental_deposit ?? product?.rentalDeposit;
  if (raw !== undefined && raw !== null && raw !== "") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return roundCurrency(parsed);
    }
  }
  return DEFAULT_RENTAL_DEPOSIT;
}

function calculateRentalPrice(product, days) {
  const safeDays = Math.max(1, Number(days) || 3);
  const rawRental = product?.rental_price ?? product?.rentalPrice;
  const basePrice = rawRental
    ? Number(rawRental)
    : Math.max(120, Math.round((Number(product?.price) || 400) * 0.25));
  const dailyExtraRate = Math.max(25, Math.round(basePrice / 3));
  const securityDeposit = getRentalSecurityDeposit(product);

  let total = basePrice;
  let extraDays = 0;
  let extraCost = 0;

  if (safeDays > 3) {
    extraDays = safeDays - 3;
    extraCost = extraDays * dailyExtraRate;
    total = basePrice + extraCost;
  }

  return {
    total: roundCurrency(total),
    basePrice: roundCurrency(basePrice),
    extraDays,
    extraCost: roundCurrency(extraCost),
    dailyExtraRate,
    securityDeposit,
    days: safeDays,
  };
}

/**
 * Checks if two inclusive [start, end] ISO date ranges overlap.
 * Optional bufferDays expands range B on both sides for studio prep/cleaning/shipping.
 */
function datesOverlap(startA, endA, startB, endB, bufferDays = 0) {
  const a1 = parseIsoDate(startA);
  const a2 = parseIsoDate(endA);
  const b1 = parseIsoDate(startB);
  const b2 = parseIsoDate(endB);
  if (!a1 || !a2 || !b1 || !b2) return false;
  const bufMs = Math.max(0, Number(bufferDays) || 0) * 86400000;
  const bStartMs = b1.getTime() - bufMs;
  const bEndMs = b2.getTime() + bufMs;
  return a1.getTime() <= bEndMs && bStartMs <= a2.getTime();
}

module.exports = {
  CANADIAN_TAX_RATES,
  RENTAL_BUFFER_DAYS,
  DEFAULT_RENTAL_DEPOSIT,
  roundCurrency,
  getShippingFee,
  getCanadianTax,
  parseIsoDate,
  addDaysIso,
  calculateRentalDays,
  getRentalSecurityDeposit,
  calculateRentalPrice,
  datesOverlap,
};
