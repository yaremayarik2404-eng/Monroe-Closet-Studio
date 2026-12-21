/**
 * Official Canada Post REST API Integration:
 * - Rating API (/rs/ship/price)
 * - Post Office Locator (/rs/postoffice)
 * - Non-Contract & Contract Shipment Creation (/rs/{customer}/ncshipment or /rs/{customer}/{customer}/shipment)
 * - Tracking API (/vis/track/pin/{pin}/detail)
 * - AddressComplete Interactive Find & Retrieve (ws1.postescanada-canadapost.ca)
 *
 * Strictly configuration-driven via .env:
 * - Never fabricates shipping rates, tracking numbers, or address suggestions.
 * - Throws a typed configuration error when credentials are absent.
 */

const CANADA_POST_HOSTS = {
  sandbox: "ct.soa-gw.canadapost.ca",
  production: "soa-gw.canadapost.ca",
};

const CANADA_POST_DEVPORTAL_BASE =
  "https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs";

const CANADA_POST_OAUTH_TOKEN_URL =
  `${CANADA_POST_DEVPORTAL_BASE}/cpc-api-native-oauth-provider/oauth2/token`;

let oauthTokenCache = {
  cacheKey: "",
  accessToken: "",
  expiresAt: 0,
};

const ADDRESS_COMPLETE_BASE =
  "https://ws1.postescanada-canadapost.ca/AddressComplete/Interactive";

const ORIGIN_POSTAL_DEFAULT = "M5V2Z3";

class CanadaPostConfigError extends Error {
  constructor(message = "Canada Post API credentials are not configured.") {
    super(message);
    this.name = "CanadaPostConfigError";
    this.code = "CANADA_POST_NOT_CONFIGURED";
    this.statusCode = 503;
  }
}

class CanadaPostApiError extends Error {
  constructor(message, statusCode = 502, code = "CANADA_POST_API_ERROR") {
    super(message);
    this.name = "CanadaPostApiError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

class AddressCompleteConfigError extends Error {
  constructor(
    message = "Canada Post AddressComplete API key is not configured."
  ) {
    super(message);
    this.name = "AddressCompleteConfigError";
    this.code = "ADDRESS_AUTOCOMPLETE_NOT_CONFIGURED";
    this.statusCode = 503;
  }
}

function getPositiveNumber(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function getConfig() {
  const env =
    (process.env.CANADA_POST_ENV || "sandbox").toLowerCase() === "production"
      ? "production"
      : "sandbox";
  const apiKey = (process.env.CANADA_POST_API_KEY || "").trim();
  const apiSecret = (process.env.CANADA_POST_API_SECRET || "").trim();
  const customerNumber = (process.env.CANADA_POST_CUSTOMER_NUMBER || "").trim();
  const contractId = (process.env.CANADA_POST_CONTRACT_ID || "").trim();
  const originPostal =
    normalizePostalCode(
      process.env.CANADA_POST_ORIGIN_POSTAL || ORIGIN_POSTAL_DEFAULT
    ) || ORIGIN_POSTAL_DEFAULT;

  const addressCompleteKey = (
    process.env.CANADA_POST_ADDRESSCOMPLETE_KEY || ""
  ).trim();

  const parcelDefaults = {
    weightKg: getPositiveNumber(process.env.DEFAULT_PARCEL_WEIGHT_KG, 1.2),
    lengthCm: getPositiveNumber(process.env.DEFAULT_PARCEL_LENGTH_CM, 35),
    widthCm: getPositiveNumber(process.env.DEFAULT_PARCEL_WIDTH_CM, 28),
    heightCm: getPositiveNumber(process.env.DEFAULT_PARCEL_HEIGHT_CM, 10),
  };

  const showroom = {
    name: (process.env.SHOWROOM_NAME || "Monroe Studio Showroom").trim(),
    address: (process.env.SHOWROOM_ADDRESS || "Queen St W").trim(),
    city: (process.env.SHOWROOM_CITY || "Toronto").trim(),
    province: (process.env.SHOWROOM_PROVINCE || "ON").trim(),
    postalCode:
      formatPostalCode(process.env.SHOWROOM_POSTAL || originPostal) || "M5V 2Z3",
    instructions: (
      process.env.SHOWROOM_PICKUP_INSTRUCTIONS || "Pickup by appointment."
    ).trim(),
    phone: (process.env.SHOWROOM_PHONE || "").trim(),
    email: (
      process.env.SHOWROOM_CONTACT_EMAIL || "monroeclosetstudio@gmail.com"
    ).trim(),
  };

  return {
    env,
    host: CANADA_POST_HOSTS[env],
    apiKey,
    apiSecret,
    customerNumber,
    contractId,
    originPostal,
    addressCompleteKey,
    parcelDefaults,
    showroom,
    hasBasicAuth: Boolean(apiKey && apiSecret),
    hasCredentials: Boolean(apiKey && apiSecret && customerNumber),
    hasAddressComplete: Boolean(addressCompleteKey),
  };
}

function normalizePostalCode(postal) {
  if (!postal || typeof postal !== "string") return null;
  const cleaned = postal.replace(/\s+/g, "").toUpperCase();
  if (!/^[ABCEGHJKLMNPRSTVXY]\d[ABCEGHJKLMNPRSTVWXYZ]\d[ABCEGHJKLMNPRSTVWXYZ]\d$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function formatPostalCode(postal) {
  const norm = normalizePostalCode(postal);
  if (!norm) return "";
  return `${norm.slice(0, 3)} ${norm.slice(3)}`;
}

function getProvinceFromPostal(postal) {
  const norm = normalizePostalCode(postal);
  if (!norm) return "ON";
  const first = norm[0];
  const map = {
    A: "NL",
    B: "NS",
    C: "PE",
    E: "NB",
    G: "QC",
    H: "QC",
    J: "QC",
    K: "ON",
    L: "ON",
    M: "ON",
    N: "ON",
    P: "ON",
    R: "MB",
    S: "SK",
    T: "AB",
    V: "BC",
    X: "NT",
    Y: "YT",
  };
  return map[first] || "ON";
}

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(str) {
  return String(str ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractXmlTag(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i");
  const match = re.exec(String(xml || ""));
  return match ? unescapeXml(match[1].trim()) : "";
}

function extractAllXmlBlocks(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, "gi");
  return String(xml || "").match(re) || [];
}

function extractXmlLinkHref(xml, relValue) {
  const re = new RegExp(
    `<link[^>]*\\brel=["']${relValue}["'][^>]*\\bhref=["']([^"']+)["'][^>]*>`,
    "i"
  );
  const match = re.exec(String(xml || ""));
  if (match) return unescapeXml(match[1]);

  const reAlt = new RegExp(
    `<link[^>]*\\bhref=["']([^"']+)["'][^>]*\\brel=["']${relValue}["'][^>]*>`,
    "i"
  );
  const matchAlt = reAlt.exec(String(xml || ""));
  return matchAlt ? unescapeXml(matchAlt[1]) : "";
}

function parseWeightKg(rawWeight) {
  if (typeof rawWeight === "number" && Number.isFinite(rawWeight) && rawWeight > 0) {
    return rawWeight;
  }
  if (!rawWeight || typeof rawWeight !== "string") return null;
  const str = rawWeight.trim().toLowerCase();
  const numMatch = /([\d.]+)/.exec(str);
  if (!numMatch) return null;
  const val = Number(numMatch[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  if (str.includes("kg")) return val;
  if (str.includes("g")) return val / 1000;
  if (str.includes("lb")) return val * 0.453592;
  return val;
}

/**
 * Compute aggregate parcel weight and dimensions from order items + Supabase products.
 * Uses documented fallback values from .env when product dimensions/weights are absent.
 */
function calculateParcelSpecs(items = [], productsMap = new Map()) {
  const cfg = getConfig();
  const defaults = cfg.parcelDefaults;

  let totalWeightKg = 0;
  let maxLengthCm = 0;
  let maxWidthCm = 0;
  let totalHeightCm = 0;
  let usedFallback = false;

  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    return {
      weightKg: defaults.weightKg,
      dimensions: {
        lengthCm: defaults.lengthCm,
        widthCm: defaults.widthCm,
        heightCm: defaults.heightCm,
      },
      usedFallback: true,
    };
  }

  for (const item of list) {
    const qty = Math.max(1, Math.floor(Number(item?.quantity) || 1));
    const prod = productsMap.get(String(item?.id || "")) || {};
    const details = prod.details && typeof prod.details === "object" ? prod.details : {};

    const itemWeight =
      parseWeightKg(prod.weight_kg ?? details.weight_kg ?? details.weight) ||
      null;
    if (itemWeight) {
      totalWeightKg += itemWeight * qty;
    } else {
      usedFallback = true;
      totalWeightKg += defaults.weightKg * qty;
    }

    const l = getPositiveNumber(prod.length_cm ?? details.length_cm, 0);
    const w = getPositiveNumber(prod.width_cm ?? details.width_cm, 0);
    const h = getPositiveNumber(prod.height_cm ?? details.height_cm, 0);

    if (l > 0 && w > 0 && h > 0) {
      maxLengthCm = Math.max(maxLengthCm, l);
      maxWidthCm = Math.max(maxWidthCm, w);
      totalHeightCm += h * qty;
    } else {
      usedFallback = true;
      maxLengthCm = Math.max(maxLengthCm, defaults.lengthCm);
      maxWidthCm = Math.max(maxWidthCm, defaults.widthCm);
      totalHeightCm += defaults.heightCm * qty;
    }
  }

  return {
    weightKg: Math.round(Math.max(0.1, Math.min(30, totalWeightKg)) * 100) / 100,
    dimensions: {
      lengthCm: Math.round(Math.max(1, Math.min(200, maxLengthCm)) * 10) / 10,
      widthCm: Math.round(Math.max(1, Math.min(200, maxWidthCm)) * 10) / 10,
      heightCm: Math.round(Math.max(1, Math.min(200, totalHeightCm)) * 10) / 10,
    },
    usedFallback,
  };
}

function maskCredential(value) {
  const s = String(value || "").trim();
  if (!s) return "none";
  if (s.length <= 8) return `len=${s.length}`;
  return `${s.slice(0, 4)}...${s.slice(-4)} (len=${s.length})`;
}

function buildBasicAuthHeader(cfg) {
  return `Basic ${Buffer.from(`${cfg.apiKey}:${cfg.apiSecret}`).toString("base64")}`;
}

function buildCanadaPostHeaders(cfg, extra = {}, bearerToken = null) {
  return {
    Authorization: bearerToken
      ? `Bearer ${bearerToken}`
      : buildBasicAuthHeader(cfg),
    "Accept-language": "en-CA",
    "User-Agent": "MonroeClosetStudio/1.0",
    ...extra,
  };
}

/**
 * Exchange new Developer Portal API Key & Secret for an OAuth 2.0 Bearer token.
 */
async function getOAuthAccessToken(cfg, fetchImpl = fetch) {
  const cacheKey = `${cfg.env}:${cfg.apiKey}`;
  if (
    oauthTokenCache.cacheKey === cacheKey &&
    oauthTokenCache.accessToken &&
    Date.now() < oauthTokenCache.expiresAt
  ) {
    return oauthTokenCache.accessToken;
  }

  const tokenUrl =
    (process.env.CANADA_POST_OAUTH_TOKEN_URL || "").trim() ||
    CANADA_POST_OAUTH_TOKEN_URL;

  const scope = (process.env.CANADA_POST_OAUTH_SCOPE || "merchant").trim();
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    scope,
    client_id: cfg.apiKey,
    client_secret: cfg.apiSecret,
  });

  let res;
  try {
    res = await fetchImpl(tokenUrl, {
      method: "POST",
      headers: {
        Authorization: buildBasicAuthHeader(cfg),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": "MonroeClosetStudio/1.0",
      },
      body: body.toString(),
    });
  } catch (err) {
    console.error(`[CanadaPost] OAuth token network error: ${err.message}`);
    return null;
  }

  const text = await res.text();
  if (!res.ok) {
    console.error(
      `[CanadaPost] OAuth token HTTP ${res.status} (url=${tokenUrl}, scope=${scope}): ${text.slice(0, 400)}`
    );
    return null;
  }

  try {
    const data = JSON.parse(text);
    if (!data?.access_token) {
      console.error(
        `[CanadaPost] OAuth token response missing access_token: ${text.slice(0, 400)}`
      );
      return null;
    }
    const expiresInSec = Number(data.expires_in) || 1800;
    oauthTokenCache = {
      cacheKey,
      accessToken: data.access_token,
      expiresAt: Date.now() + Math.max(60, expiresInSec - 60) * 1000,
    };
    return data.access_token;
  } catch {
    return null;
  }
}

function isLikelyOAuthClient(cfg) {
  const mode = (process.env.CANADA_POST_API_MODE || "auto").trim().toLowerCase();
  if (mode === "oauth") return true;
  if (mode === "legacy") return false;
  // New Developer Portal OAuth credentials are typically 32-char hex strings
  return /^[a-f0-9]{24,}$/i.test(cfg.apiKey) && /^[a-f0-9]{24,}$/i.test(cfg.apiSecret);
}

/**
 * Execute a Canada Post REST request:
 * - Uses New Developer Portal OAuth 2.0 + JSON endpoints when OAuth credentials are configured
 *   (or when legacy Basic Auth returns 401 E002 and OAuth token exchange succeeds).
 * - Preserves Legacy Basic Auth + XML endpoints for legacy credentials and XML unit-test mocks.
 */
async function executeCanadaPostRequest(
  cfg,
  {
    method = "GET",
    legacyUrl,
    legacyHeaders = {},
    legacyBody,
    modernPath,
    modernBody,
  },
  fetchImpl = fetch
) {
  const devPortalBase =
    (process.env.CANADA_POST_DEVPORTAL_BASE || "").trim().replace(/\/+$/, "") ||
    CANADA_POST_DEVPORTAL_BASE;

  const callModern = async (bearerToken) => {
    const url = `${devPortalBase}${modernPath}`;
    const headers = {
      Authorization: `Bearer ${bearerToken}`,
      Accept: "application/json",
      "Accept-language": "en-CA",
      "User-Agent": "MonroeClosetStudio/1.0",
      ...(modernBody !== undefined ? { "Content-Type": "application/json" } : {}),
    };
    const res = await fetchImpl(url, {
      method,
      headers,
      ...(modernBody !== undefined ? { body: JSON.stringify(modernBody) } : {}),
    });
    const text = await res.text();
    return { res, text, protocol: "json" };
  };

  if (modernPath && isLikelyOAuthClient(cfg)) {
    const bearerToken = await getOAuthAccessToken(cfg, fetchImpl);
    if (bearerToken) {
      return callModern(bearerToken);
    }
  }

  let res = await fetchImpl(legacyUrl, {
    method,
    headers: buildCanadaPostHeaders(cfg, legacyHeaders),
    ...(legacyBody !== undefined ? { body: legacyBody } : {}),
  });
  let text = await res.text();

  if (res.status === 401 && text.includes("E002") && modernPath) {
    console.warn(
      `[CanadaPost] Legacy Basic Auth returned 401 E002 (env=${cfg.env}, host=${cfg.host}, key=${maskCredential(cfg.apiKey)}); switching to Developer Portal OAuth 2.0...`
    );
    const bearerToken = await getOAuthAccessToken(cfg, fetchImpl);
    if (bearerToken) {
      return callModern(bearerToken);
    }
    console.warn(
      `[CanadaPost] OAuth fallback did not yield a token; returning original 401 E002.`
    );
  }

  return { res, text, protocol: "xml" };
}

function parseCanadaPostErrorMessage(body, fallbackMsg) {
  const raw = String(body || "");
  const desc = extractXmlTag(raw, "description");
  const code = extractXmlTag(raw, "code");
  if (desc) return code ? `Canada Post (${code}): ${desc}` : `Canada Post: ${desc}`;

  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const item = Array.isArray(parsed) ? parsed[0] : parsed;
      const jsonMsg =
        item?.moreInformation ||
        item?.errorDescription ||
        item?.errorMessage ||
        item?.fault?.faultstring ||
        item?.error_description ||
        item?.message ||
        item?.error ||
        item?.detail;
      if (jsonMsg && typeof jsonMsg === "string") {
        return `Canada Post: ${jsonMsg}`;
      }
    } catch {
      // Ignore malformed JSON and fall back below.
    }
  }

  if (trimmed && !trimmed.startsWith("<") && trimmed.length <= 240) {
    return `${fallbackMsg}: ${trimmed}`;
  }

  return fallbackMsg;
}

/**
 * Log safe Canada Post HTTP failure diagnostics (without secrets) and throw CanadaPostApiError.
 */
function throwCanadaPostHttpError(operation, cfg, res, body, fallbackMsg) {
  const snippet = String(body || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
  console.error(
    `[CanadaPost] ${operation} HTTP ${res.status} (env=${cfg.env}, host=${cfg.host}, key=${maskCredential(cfg.apiKey)}, customer=${cfg.customerNumber || "none"}, contract=${cfg.contractId || "none"}): ${snippet || "<empty body>"}`
  );
  throw new CanadaPostApiError(
    parseCanadaPostErrorMessage(body, fallbackMsg),
    res.status >= 400 && res.status < 500 ? 400 : 502
  );
}

function parseRatingResponse(rawBody, requestedServiceCode = null) {
  const trimmed = String(rawBody || "").trim();
  let quotes = [];

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed?.priceQuotes || parsed?.["price-quotes"] || [];
      quotes = list
        .map((item) => {
          const std = item?.serviceStandard || item?.["service-standard"] || {};
          const rawTransit =
            std.expectedTransitTime ?? std["expected-transit-time"] ?? null;
          const expectedTransitTime =
            rawTransit !== null && rawTransit !== "" ? Number(rawTransit) : null;
          const transitDays = expectedTransitTime
            ? `${expectedTransitTime} business ${expectedTransitTime === 1 ? "day" : "days"}`
            : null;
          const dueRaw =
            item?.priceDetails?.due ?? item?.["price-details"]?.due ?? 0;
          return {
            serviceCode: item?.serviceCode || item?.["service-code"] || "",
            serviceName: item?.serviceName || item?.["service-name"] || "",
            price: Math.round((Number(dueRaw) || 0) * 100) / 100,
            expectedDeliveryDate:
              std.expectedDeliveryDate || std["expected-delivery-date"] || null,
            expectedTransitTime,
            transitDays,
            guaranteed: Boolean(
              std.guaranteedDelivery ?? std["guaranteed-delivery"] === "true"
            ),
          };
        })
        .filter((q) => q.serviceCode && q.price > 0)
        .sort((a, b) => a.price - b.price);
    } catch {
      quotes = [];
    }
  } else {
    quotes = extractAllXmlBlocks(trimmed, "price-quote")
      .map((block) => {
        const expectedDeliveryDate =
          extractXmlTag(block, "expected-delivery-date") || null;
        const expectedTransitTime =
          extractXmlTag(block, "expected-transit-time") || null;
        const transitDays = expectedTransitTime
          ? `${expectedTransitTime} business ${Number(expectedTransitTime) === 1 ? "day" : "days"}`
          : null;

        return {
          serviceCode: extractXmlTag(block, "service-code"),
          serviceName: extractXmlTag(block, "service-name"),
          price: Math.round((Number(extractXmlTag(block, "due")) || 0) * 100) / 100,
          expectedDeliveryDate,
          expectedTransitTime: expectedTransitTime ? Number(expectedTransitTime) : null,
          transitDays,
          guaranteed: extractXmlTag(block, "guaranteed-delivery") === "true",
        };
      })
      .filter((q) => q.serviceCode && q.price > 0)
      .sort((a, b) => a.price - b.price);
  }

  const selectedRate = requestedServiceCode
    ? quotes.find((q) => q.serviceCode === requestedServiceCode) || null
    : quotes[0] || null;

  return { quotes, selectedRate };
}

function parseTrackingResponse(rawBody, trackingNumber) {
  const trimmed = String(rawBody || "").trim();
  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed);
      const pin = data.pin || trackingNumber;
      const serviceName = data.serviceName || "Canada Post";
      const expectedDeliveryDate = data.expectedDeliveryDate || null;
      const actualDeliveryDate = data.actualDeliveryDate || null;
      const attemptedDate = data.attemptedDate || null;
      const rawEvents = Array.isArray(data.significantEvents)
        ? data.significantEvents
        : [];
      const occurrences = rawEvents.map((ev) => ({
        date: ev?.eventDate || "",
        time: ev?.eventTime || "",
        description: ev?.eventDescription || "",
        location: [ev?.eventSite, ev?.eventProvince].filter(Boolean).join(", "),
      }));

      const latestEvent = occurrences[0] || null;
      let shipmentStatus = "in_transit";
      if (actualDeliveryDate) {
        shipmentStatus = "delivered";
      } else if (attemptedDate) {
        shipmentStatus = "delivery_attempted";
      } else if (occurrences.length === 0) {
        shipmentStatus = "label_created";
      }

      return {
        available: true,
        pending: occurrences.length === 0,
        trackingNumber: pin,
        trackingUrl: buildTrackingUrl(pin),
        serviceName,
        shipmentStatus,
        latestStatusText:
          latestEvent?.description ||
          (actualDeliveryDate ? "Delivered" : "Awaiting carrier scan"),
        expectedDeliveryDate,
        actualDeliveryDate,
        events: occurrences,
      };
    } catch {
      // Fall through to XML parsing
    }
  }

  const pin = extractXmlTag(trimmed, "pin") || trackingNumber;
  const serviceName = extractXmlTag(trimmed, "service-name") || "Canada Post";
  const expectedDeliveryDate =
    extractXmlTag(trimmed, "expected-delivery-date") || null;
  const actualDeliveryDate =
    extractXmlTag(trimmed, "actual-delivery-date") || null;
  const attemptedDate = extractXmlTag(trimmed, "attempted-date") || null;

  const occurrences = extractAllXmlBlocks(trimmed, "occurrence").map((block) => {
    const date = extractXmlTag(block, "event-date");
    const time = extractXmlTag(block, "event-time");
    const description = extractXmlTag(block, "event-description");
    const site = extractXmlTag(block, "event-site");
    const province = extractXmlTag(block, "event-province");
    return {
      date,
      time,
      description,
      location: [site, province].filter(Boolean).join(", "),
    };
  });

  const latestEvent = occurrences[0] || null;
  let shipmentStatus = "in_transit";
  if (actualDeliveryDate) {
    shipmentStatus = "delivered";
  } else if (attemptedDate) {
    shipmentStatus = "delivery_attempted";
  } else if (occurrences.length === 0) {
    shipmentStatus = "label_created";
  }

  return {
    available: true,
    pending: occurrences.length === 0,
    trackingNumber: pin,
    trackingUrl: buildTrackingUrl(pin),
    serviceName,
    shipmentStatus,
    latestStatusText:
      latestEvent?.description ||
      (actualDeliveryDate ? "Delivered" : "Awaiting carrier scan"),
    expectedDeliveryDate,
    actualDeliveryDate,
    events: occurrences,
  };
}

function buildTrackingUrl(trackingNumber) {
  return `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${encodeURIComponent(
    trackingNumber
  )}`;
}

/**
 * Retrieve live shipping rates from the official Canada Post Rating API.
 */
async function getShippingRates({
  destinationPostal,
  weightKg,
  dimensions,
  serviceCode = null,
  fetchImpl = fetch,
} = {}) {
  const destNorm = normalizePostalCode(destinationPostal);
  if (!destNorm) {
    throw new CanadaPostApiError(
      "Invalid Canadian postal code. Expected format: A1A 1A1",
      400,
      "INVALID_POSTAL_CODE"
    );
  }

  const cfg = getConfig();
  if (!cfg.hasCredentials) {
    throw new CanadaPostConfigError(
      "Canada Post shipping rates require CANADA_POST_API_KEY, CANADA_POST_API_SECRET, and CANADA_POST_CUSTOMER_NUMBER in .env."
    );
  }

  const safeWeight = Math.max(
    0.1,
    Math.min(30, Number(weightKg) || cfg.parcelDefaults.weightKg)
  );
  const lengthCm = getPositiveNumber(
    dimensions?.lengthCm,
    cfg.parcelDefaults.lengthCm
  );
  const widthCm = getPositiveNumber(
    dimensions?.widthCm,
    cfg.parcelDefaults.widthCm
  );
  const heightCm = getPositiveNumber(
    dimensions?.heightCm,
    cfg.parcelDefaults.heightCm
  );

  const hasContract = Boolean(cfg.contractId);
const hasCustomer = Boolean(cfg.customerNumber);

const quoteType = hasContract ? 'commercial' : 'counter';

const customerXml =
  quoteType === 'commercial' && hasCustomer
    ? `  <customer-number>${escapeXml(cfg.customerNumber)}</customer-number>\n`
    : '';

const contractXml = hasContract
  ? `  <contract-id>${escapeXml(cfg.contractId)}</contract-id>\n`
  : '';

const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<mailing-scenario xmlns="http://www.canadapost.ca/ws/ship/rate-v4">
${customerXml}${contractXml}  <quote-type>${quoteType}</quote-type>
  <parcel-characteristics>
    <weight>${safeWeight.toFixed(2)}</weight>
    <dimensions>
      <length>${lengthCm.toFixed(1)}</length>
      <width>${widthCm.toFixed(1)}</width>
      <height>${heightCm.toFixed(1)}</height>
    </dimensions>
  </parcel-characteristics>
  <origin-postal-code>${escapeXml(cfg.originPostal)}</origin-postal-code>
  <destination>
    <domestic>
      <postal-code>${escapeXml(destNorm)}</postal-code>
    </domestic>
  </destination>
</mailing-scenario>`;

  const modernBody = {
    ...(cfg.contractId && cfg.customerNumber
      ? { customerNumber: cfg.customerNumber }
      : {}),
    ...(cfg.contractId
      ? { contractId: cfg.contractId, quoteType: "commercial" }
      : { quoteType: "counter" }),
    originPostalCode: cfg.originPostal,
    destination: {
      domestic: {
        postalCode: destNorm,
      },
    },
    parcelCharacteristics: {
      weight: Number(safeWeight.toFixed(2)),
      dimensions: {
        length: Number(lengthCm.toFixed(1)),
        width: Number(widthCm.toFixed(1)),
        height: Number(heightCm.toFixed(1)),
      },
    },
  };
  console.log(xmlBody)

  const { res, text: rawBody } = await executeCanadaPostRequest(
    cfg,
    {
      method: "POST",
      legacyUrl: `https://${cfg.host}/rs/ship/price`,
      legacyHeaders: {
        "Content-Type": "application/vnd.cpc.ship.rate-v4+xml",
        Accept: "application/vnd.cpc.ship.rate-v4+xml",
      },
      legacyBody: xmlBody,
      modernPath: "/rating/v1/prices",
      modernBody,
    },
    fetchImpl
  );

  if (!res.ok) {
    throwCanadaPostHttpError(
      "Rating API",
      cfg,
      res,
      rawBody,
      `Canada Post Rating API returned HTTP ${res.status}`
    );
  }

  const { quotes, selectedRate } = parseRatingResponse(rawBody, serviceCode);
  if (quotes.length === 0) {
    throw new CanadaPostApiError(
      "Canada Post returned no eligible shipping services for this postal code.",
      400,
      "NO_RATES_AVAILABLE"
    );
  }

  return {
    rates: quotes,
    selectedRate: selectedRate || quotes[0],
    originPostal: formatPostalCode(cfg.originPostal),
    destinationPostal: formatPostalCode(destNorm),
    parcel: { weightKg: safeWeight, lengthCm, widthCm, heightCm },
    source: "canada_post_api",
  };
}

/**
 * Find Canada Post outlets via official Post Office Locator API.
 */
async function findPostOffices(postalCodeOrOptions, maybeOpts = {}) {
  let postalCode = "";
  let max = 10;
  let fetchImpl = fetch;

  if (postalCodeOrOptions && typeof postalCodeOrOptions === "object") {
    postalCode = String(postalCodeOrOptions.postalCode || "").trim();
    max = Number(postalCodeOrOptions.max) || 10;
    fetchImpl = postalCodeOrOptions.fetchImpl || fetch;
  } else {
    postalCode = String(postalCodeOrOptions || "").trim();
    max = Number(maybeOpts.max) || 10;
    fetchImpl = maybeOpts.fetchImpl || fetch;
  }

  const norm = normalizePostalCode(postalCode);
  if (!norm) {
    throw new CanadaPostApiError(
      "Please enter a valid Canadian postal code (e.g. M5V 2Z3).",
      400,
      "INVALID_POSTAL_CODE"
    );
  }

  const cfg = getConfig();
  if (!cfg.hasBasicAuth) {
    throw new CanadaPostConfigError(
      "Canada Post Post Office Locator requires CANADA_POST_API_KEY and CANADA_POST_API_SECRET in .env."
    );
  }

  const maxCount = Math.min(20, Math.max(1, max));
  const legacyUrl = `https://${cfg.host}/rs/postoffice?postalCode=${encodeURIComponent(
    norm
  )}&maximum=${maxCount}`;
  const modernPath = `/postoffice/v1/post-offices?postalCode=${encodeURIComponent(
    norm
  )}&maximum=${maxCount}`;

  const { res, text: rawBody } = await executeCanadaPostRequest(
    cfg,
    {
      method: "GET",
      legacyUrl,
      legacyHeaders: {
        Accept: "application/vnd.cpc.postoffice+xml",
      },
      modernPath,
    },
    fetchImpl
  );
  if (!res.ok) {
    throwCanadaPostHttpError(
      "Post Office API",
      cfg,
      res,
      rawBody,
      `Canada Post Post Office API returned HTTP ${res.status}`
    );
  }

  let offices = [];
  const trimmed = String(rawBody || "").trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed?.postOfficeList || parsed?.postOffices || parsed?.["post-office"] || [];
      offices = list
        .map((o) => ({
          officeId: o?.officeId || o?.["office-id"] || "",
          name: o?.name || "Canada Post Office",
          location: o?.location || "",
          address: o?.officeAddress || o?.["office-address"] || o?.address || "",
          city: o?.city || "",
          province: o?.province || "",
          postalCode: formatPostalCode(o?.postalCode || o?.["postal-code"] || norm),
          distanceKm: Number(o?.distance) || 0,
        }))
        .filter((o) => o.officeId);
    } catch {
      offices = [];
    }
  } else {
    const blocks = extractAllXmlBlocks(trimmed, "post-office");
    offices = blocks
      .map((block) => ({
        officeId: extractXmlTag(block, "office-id"),
        name: extractXmlTag(block, "name") || "Canada Post Office",
        location: extractXmlTag(block, "location") || "",
        address:
          extractXmlTag(block, "office-address") ||
          extractXmlTag(block, "address"),
        city: extractXmlTag(block, "city"),
        province: extractXmlTag(block, "province"),
        postalCode: formatPostalCode(
          extractXmlTag(block, "postal-code") || norm
        ),
        distanceKm: Number(extractXmlTag(block, "distance")) || 0,
      }))
      .filter((o) => o.officeId);
  }

  return {
    offices,
    source: "canada_post_api",
    postalCode: formatPostalCode(norm),
  };
}

/**
 * Create an official Canada Post shipment (called ONLY when admin dispatches an order).
 * Uses Contract Shipping when CANADA_POST_CONTRACT_ID is set, otherwise Non-Contract Shipping.
 */
async function createShipment({
  orderRef,
  customerName,
  customerPhone,
  customerEmail,
  shippingAddress,
  serviceCode = "DOM.EP",
  parcel,
  fetchImpl = fetch,
} = {}) {
  const cfg = getConfig();
  if (!cfg.hasCredentials) {
    throw new CanadaPostConfigError(
      "Cannot create Canada Post shipment: CANADA_POST_API_KEY, CANADA_POST_API_SECRET, and CANADA_POST_CUSTOMER_NUMBER must be configured in .env."
    );
  }

  const destPostal = normalizePostalCode(
    shippingAddress?.postalCode || shippingAddress?.postal_code || ""
  );
  if (!destPostal) {
    throw new CanadaPostApiError(
      "Valid Canadian destination postal code is required to create a shipment.",
      400,
      "INVALID_POSTAL_CODE"
    );
  }

  const safeWeight = Math.max(
    0.1,
    Math.min(30, Number(parcel?.weightKg) || cfg.parcelDefaults.weightKg)
  );
  const lengthCm = getPositiveNumber(
    parcel?.lengthCm,
    cfg.parcelDefaults.lengthCm
  );
  const widthCm = getPositiveNumber(
    parcel?.widthCm,
    cfg.parcelDefaults.widthCm
  );
  const heightCm = getPositiveNumber(
    parcel?.heightCm,
    cfg.parcelDefaults.heightCm
  );

  const addressLine1 = String(
    shippingAddress?.street || shippingAddress?.address || ""
  ).trim();
  const addressLine2 = String(shippingAddress?.unit || "").trim();
  const city = String(shippingAddress?.city || "").trim();
  const province = String(
    shippingAddress?.province || getProvinceFromPostal(destPostal)
  )
    .trim()
    .toUpperCase();

  if (!addressLine1 || !city || !province) {
    throw new CanadaPostApiError(
      "Complete destination street, city, and province are required to create a shipment.",
      400,
      "INCOMPLETE_ADDRESS"
    );
  }

  const senderPhone = cfg.showroom.phone || "4165550100";
  const recipientPhone = String(customerPhone || senderPhone)
    .replace(/[^\d+xX\-\s()]/g, "")
    .slice(0, 25);

  const isContract = Boolean(cfg.contractId);
  const url = isContract
    ? `https://${cfg.host}/rs/${encodeURIComponent(
        cfg.customerNumber
      )}/${encodeURIComponent(cfg.customerNumber)}/shipment`
    : `https://${cfg.host}/rs/${encodeURIComponent(
        cfg.customerNumber
      )}/ncshipment`;

  const contentType = isContract
    ? "application/vnd.cpc.shipment-v8+xml"
    : "application/vnd.cpc.ncshipment-v4+xml";

  const rootTag = isContract ? "shipment" : "non-contract-shipment";
  const xmlNs = isContract
    ? "http://www.canadapost.ca/ws/shipment-v8"
    : "http://www.canadapost.ca/ws/ncshipment-v4";

  const senderBlock = `
    <sender>
      <name>${escapeXml(cfg.showroom.name)}</name>
      <company>${escapeXml(cfg.showroom.name)}</company>
      <contact-phone>${escapeXml(senderPhone)}</contact-phone>
      <address-details>
        <address-line-1>${escapeXml(cfg.showroom.address)}</address-line-1>
        <city>${escapeXml(cfg.showroom.city)}</city>
        <prov-state>${escapeXml(cfg.showroom.province)}</prov-state>
        <postal-zip-code>${escapeXml(cfg.originPostal)}</postal-zip-code>
      </address-details>
    </sender>`;

  const destinationBlock = `
    <destination>
      <name>${escapeXml(customerName || "Monroe Closet Client")}</name>
      <client-voice-number>${escapeXml(recipientPhone)}</client-voice-number>
      <address-details>
        <address-line-1>${escapeXml(addressLine1.slice(0, 44))}</address-line-1>
        ${addressLine2 ? `<address-line-2>${escapeXml(addressLine2.slice(0, 44))}</address-line-2>` : ""}
        <city>${escapeXml(city.slice(0, 40))}</city>
        <prov-state>${escapeXml(province.slice(0, 2))}</prov-state>
        <country-code>CA</country-code>
        <postal-zip-code>${escapeXml(destPostal)}</postal-zip-code>
      </address-details>
    </destination>`;

  const parcelBlock = `
    <parcel-characteristics>
      <weight>${safeWeight.toFixed(2)}</weight>
      <dimensions>
        <length>${lengthCm.toFixed(1)}</length>
        <width>${widthCm.toFixed(1)}</width>
        <height>${heightCm.toFixed(1)}</height>
      </dimensions>
    </parcel-characteristics>`;

  const notificationBlock = customerEmail
    ? `
    <notification>
      <email>${escapeXml(customerEmail)}</email>
      <on-shipment>true</on-shipment>
      <on-exception>true</on-exception>
      <on-delivery>true</on-delivery>
    </notification>`
    : "";

  const xmlBody = isContract
    ? `<?xml version="1.0" encoding="UTF-8"?>
<${rootTag} xmlns="${xmlNs}">
  <requested-shipping-point>${escapeXml(cfg.originPostal)}</requested-shipping-point>
  <delivery-spec>
    <service-code>${escapeXml(serviceCode)}</service-code>
    ${senderBlock}
    ${destinationBlock}
    ${parcelBlock}
    ${notificationBlock}
    <preferences>
      <show-packing-instructions>true</show-packing-instructions>
    </preferences>
    <references>
      <customer-ref-1>${escapeXml(orderRef || "")}</customer-ref-1>
    </references>
    <settlement-info>
      <contract-id>${escapeXml(cfg.contractId)}</contract-id>
      <intended-method-of-payment>Account</intended-method-of-payment>
    </settlement-info>
  </delivery-spec>
</${rootTag}>`
    : `<?xml version="1.0" encoding="UTF-8"?>
<${rootTag} xmlns="${xmlNs}">
  <requested-shipping-point>${escapeXml(cfg.originPostal)}</requested-shipping-point>
  <delivery-spec>
    <service-code>${escapeXml(serviceCode)}</service-code>
    ${senderBlock}
    ${destinationBlock}
    ${parcelBlock}
    ${notificationBlock}
    <preferences>
      <show-packing-instructions>true</show-packing-instructions>
    </preferences>
    <references>
      <customer-ref-1>${escapeXml(orderRef || "")}</customer-ref-1>
    </references>
  </delivery-spec>
</${rootTag}>`;

  const modernPath = `/shipping/v1/${encodeURIComponent(
    cfg.customerNumber
  )}/${encodeURIComponent(cfg.customerNumber)}/shipments`;

  const modernBody = {
    requestedShippingPoint: cfg.originPostal,
    deliverySpec: {
      serviceCode,
      sender: {
        name: cfg.showroom.name,
        company: cfg.showroom.name,
        contactPhone: senderPhone,
        addressDetails: {
          addressLine1: cfg.showroom.address,
          city: cfg.showroom.city,
          provState: cfg.showroom.province,
          postalZipCode: cfg.originPostal,
        },
      },
      destination: {
        name: customerName || "Monroe Closet Client",
        clientVoiceNumber: recipientPhone,
        addressDetails: {
          addressLine1: addressLine1.slice(0, 44),
          ...(addressLine2 ? { addressLine2: addressLine2.slice(0, 44) } : {}),
          city: city.slice(0, 40),
          provState: province.slice(0, 2),
          countryCode: "CA",
          postalZipCode: destPostal,
        },
      },
      parcelCharacteristics: {
        weight: Number(safeWeight.toFixed(2)),
        dimensions: {
          length: Number(lengthCm.toFixed(1)),
          width: Number(widthCm.toFixed(1)),
          height: Number(heightCm.toFixed(1)),
        },
      },
      ...(customerEmail
        ? {
            notification: {
              email: customerEmail,
              onShipment: true,
              onException: true,
              onDelivery: true,
            },
          }
        : {}),
      preferences: {
        showPackingInstructions: true,
      },
      references: {
        customerRef1: orderRef || "",
      },
      ...(cfg.contractId
        ? {
            settlementInfo: {
              contractId: cfg.contractId,
              intendedMethodOfPayment: "Account",
            },
          }
        : {}),
    },
  };

  const { res, text: rawBody } = await executeCanadaPostRequest(
    cfg,
    {
      method: "POST",
      legacyUrl: url,
      legacyHeaders: {
        "Content-Type": contentType,
        Accept: contentType,
      },
      legacyBody: xmlBody,
      modernPath,
      modernBody,
    },
    fetchImpl
  );
  if (!res.ok) {
    throwCanadaPostHttpError(
      "Shipment API",
      cfg,
      res,
      rawBody,
      `Canada Post Shipment API returned HTTP ${res.status}`
    );
  }

  let shipmentId = "";
  let trackingNumber = "";
  let labelUrl = null;
  const trimmed = String(rawBody || "").trim();

  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed);
      shipmentId = data?.shipmentId || data?.["shipment-id"] || "";
      trackingNumber = data?.trackingPin || data?.["tracking-pin"] || "";
      const links = Array.isArray(data?.links) ? data.links : [];
      const labelLink = links.find((l) => l?.rel === "label");
      labelUrl = labelLink?.href || null;
    } catch {
      // ignore
    }
  } else {
    shipmentId = extractXmlTag(trimmed, "shipment-id");
    trackingNumber = extractXmlTag(trimmed, "tracking-pin");
    labelUrl = extractXmlLinkHref(trimmed, "label") || null;
  }

  if (!trackingNumber) {
    throw new CanadaPostApiError(
      "Canada Post shipment created without a tracking PIN in response.",
      502,
      "MISSING_TRACKING_PIN"
    );
  }

  return {
    orderRef,
    shipmentId: shipmentId || null,
    trackingNumber,
    trackingUrl: buildTrackingUrl(trackingNumber),
    labelUrl,
    serviceCode,
    shippingProvider: "Canada Post",
    source: "canada_post_api",
  };
}

/**
 * Retrieve real-time shipment tracking from Canada Post Tracking REST API.
 */
async function getTrackingSummary({ trackingNumber, fetchImpl = fetch } = {}) {
  const cleanPin = String(trackingNumber || "").trim();
  if (!cleanPin) {
    throw new CanadaPostApiError(
      "Tracking number is required.",
      400,
      "MISSING_TRACKING_NUMBER"
    );
  }

  const cfg = getConfig();
  if (!cfg.hasBasicAuth) {
    throw new CanadaPostConfigError(
      "Canada Post Tracking API requires CANADA_POST_API_KEY and CANADA_POST_API_SECRET in .env."
    );
  }

  const legacyUrl = `https://${cfg.host}/vis/track/pin/${encodeURIComponent(
    cleanPin
  )}/detail`;
  const modernPath = `/tracking/v1/pins/${encodeURIComponent(cleanPin)}/details`;

  const { res, text: rawBody } = await executeCanadaPostRequest(
    cfg,
    {
      method: "GET",
      legacyUrl,
      legacyHeaders: {
        Accept: "application/vnd.cpc.track-v2+xml",
      },
      modernPath,
    },
    fetchImpl
  );
  if (res.status === 404) {
    return {
      available: false,
      pending: true,
      trackingNumber: cleanPin,
      trackingUrl: buildTrackingUrl(cleanPin),
      shipmentStatus: "pending_carrier_scan",
      latestStatusText: "Tracking details are pending initial Canada Post scan.",
      events: [],
    };
  }

  if (!res.ok) {
    throwCanadaPostHttpError(
      "Tracking API",
      cfg,
      res,
      rawBody,
      `Canada Post Tracking API returned HTTP ${res.status}`
    );
  }

  return parseTrackingResponse(rawBody, cleanPin);
}

/**
 * Official Canada Post AddressComplete Interactive Find (v2.10).
 */
async function findAddressSuggestions({
  searchTerm,
  lastId = "",
  fetchImpl = fetch,
} = {}) {
  const cfg = getConfig();
  if (!cfg.hasAddressComplete) {
    throw new AddressCompleteConfigError(
      "Canada Post AddressComplete requires CANADA_POST_ADDRESSCOMPLETE_KEY in .env."
    );
  }

  const query = String(searchTerm || "").trim();
  if (query.length < 2) {
    return { suggestions: [] };
  }

  const params = new URLSearchParams({
    Key: cfg.addressCompleteKey,
    SearchTerm: query,
    Country: "CAN",
    LanguagePreference: "EN",
    MaxSuggestions: "7",
  });
  if (lastId) params.set("LastId", String(lastId));

  const res = await fetchImpl(
    `${ADDRESS_COMPLETE_BASE}/Find/v2.10/json3.ws?${params.toString()}`
  );
  if (!res.ok) {
    throw new CanadaPostApiError(
      `AddressComplete Find returned HTTP ${res.status}`,
      502
    );
  }

  const data = await res.json();
  const items = Array.isArray(data?.Items) ? data.Items : [];
  if (items.length > 0 && items[0]?.Error) {
    throw new CanadaPostApiError(
      items[0].Description || "AddressComplete lookup error",
      502
    );
  }

  return {
    suggestions: items.map((item) => ({
      id: item.Id || "",
      text: item.Text || "",
      description: item.Description || "",
      next: item.Next || "Retrieve",
      highlight: item.Highlight || "",
    })),
  };
}

/**
 * Official Canada Post AddressComplete Interactive Retrieve (v2.10).
 */
async function retrieveAddressDetails({ id, fetchImpl = fetch } = {}) {
  const cfg = getConfig();
  if (!cfg.hasAddressComplete) {
    throw new AddressCompleteConfigError(
      "Canada Post AddressComplete requires CANADA_POST_ADDRESSCOMPLETE_KEY in .env."
    );
  }

  const cleanId = String(id || "").trim();
  if (!cleanId) {
    throw new CanadaPostApiError("Address suggestion ID is required.", 400);
  }

  const params = new URLSearchParams({
    Key: cfg.addressCompleteKey,
    Id: cleanId,
  });

  const res = await fetchImpl(
    `${ADDRESS_COMPLETE_BASE}/Retrieve/v2.10/json3.ws?${params.toString()}`
  );
  if (!res.ok) {
    throw new CanadaPostApiError(
      `AddressComplete Retrieve returned HTTP ${res.status}`,
      502
    );
  }

  const data = await res.json();
  const items = Array.isArray(data?.Items) ? data.Items : [];
  if (items.length > 0 && items[0]?.Error) {
    throw new CanadaPostApiError(
      items[0].Description || "AddressComplete retrieve error",
      502
    );
  }

  const preferred =
    items.find((i) => String(i.Language || "").toUpperCase().startsWith("ENG")) ||
    items[0];
  if (!preferred) {
    throw new CanadaPostApiError("Address details not found.", 404);
  }

  const street = [
    preferred.BuildingNumber,
    preferred.Street,
    preferred.Line1,
  ]
    .filter(Boolean)
    .length
    ? preferred.Line1 ||
      [preferred.BuildingNumber, preferred.Street].filter(Boolean).join(" ")
    : "";

  const unit = preferred.SubBuilding || preferred.Line2 || "";
  const postalCode =
    formatPostalCode(preferred.PostalCode || "") ||
    String(preferred.PostalCode || "").trim().toUpperCase();

  return {
    address: {
      street: street.trim(),
      unit: unit.trim(),
      city: String(preferred.City || "").trim(),
      province: String(preferred.ProvinceCode || preferred.Province || "")
        .trim()
        .toUpperCase(),
      postalCode,
      country: preferred.CountryIso2 || "CA",
    },
  };
}

module.exports = {
  CanadaPostConfigError,
  CanadaPostApiError,
  AddressCompleteConfigError,
  getConfig,
  normalizePostalCode,
  formatPostalCode,
  getProvinceFromPostal,
  calculateParcelSpecs,
  parseRatingResponse,
  parseTrackingResponse,
  parseRatingResponseXml: parseRatingResponse,
  parseTrackingResponseXml: parseTrackingResponse,
  buildTrackingUrl,
  findPostOffices,
  getShippingRates,
  createShipment,
  getTrackingSummary,
  findAddressSuggestions,
  retrieveAddressDetails,
};
