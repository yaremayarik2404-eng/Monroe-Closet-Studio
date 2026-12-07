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
  const user = (process.env.CANADA_POST_API_USER || "").trim();
  const password = (process.env.CANADA_POST_API_PASSWORD || "").trim();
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
    user,
    password,
    customerNumber,
    contractId,
    originPostal,
    addressCompleteKey,
    parcelDefaults,
    showroom,
    hasBasicAuth: Boolean(user && password),
    hasCredentials: Boolean(user && password && customerNumber),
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

function buildBasicAuthHeader(cfg) {
  return `Basic ${Buffer.from(`${cfg.user}:${cfg.password}`).toString("base64")}`;
}

function parseCanadaPostErrorMessage(xml, fallbackMsg) {
  const desc = extractXmlTag(xml, "description");
  const code = extractXmlTag(xml, "code");
  if (desc) return code ? `Canada Post (${code}): ${desc}` : `Canada Post: ${desc}`;
  return fallbackMsg;
}

function parseRatingResponseXml(xml, requestedServiceCode = null) {
  const quotes = extractAllXmlBlocks(xml, "price-quote")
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

  const selectedRate = requestedServiceCode
    ? quotes.find((q) => q.serviceCode === requestedServiceCode) || null
    : quotes[0] || null;

  return { quotes, selectedRate };
}

function parseTrackingResponseXml(xml, trackingNumber) {
  const pin = extractXmlTag(xml, "pin") || trackingNumber;
  const serviceName = extractXmlTag(xml, "service-name") || "Canada Post";
  const expectedDeliveryDate =
    extractXmlTag(xml, "expected-delivery-date") || null;
  const actualDeliveryDate =
    extractXmlTag(xml, "actual-delivery-date") || null;
  const attemptedDate = extractXmlTag(xml, "attempted-date") || null;

  const occurrences = extractAllXmlBlocks(xml, "occurrence").map((block) => {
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
      "Canada Post shipping rates require CANADA_POST_API_USER, CANADA_POST_API_PASSWORD, and CANADA_POST_CUSTOMER_NUMBER in .env."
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

  const commercialBlock = cfg.contractId
    ? `<contract-id>${escapeXml(cfg.contractId)}</contract-id>\n  <quote-type>commercial</quote-type>`
    : `<quote-type>counter</quote-type>`;

  const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<mailing-scenario xmlns="http://www.canadapost.ca/ws/ship/rate-v4">
  <customer-number>${escapeXml(cfg.customerNumber)}</customer-number>
  ${commercialBlock}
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

  const res = await fetchImpl(`https://${cfg.host}/rs/ship/price`, {
    method: "POST",
    headers: {
      Authorization: buildBasicAuthHeader(cfg),
      "Content-Type": "application/vnd.cpc.ship.rate-v4+xml",
      Accept: "application/vnd.cpc.ship.rate-v4+xml",
      "Accept-language": "en-CA",
    },
    body: xmlBody,
  });

  const xml = await res.text();
  if (!res.ok) {
    throw new CanadaPostApiError(
      parseCanadaPostErrorMessage(
        xml,
        `Canada Post Rating API returned HTTP ${res.status}`
      ),
      res.status >= 400 && res.status < 500 ? 400 : 502
    );
  }

  const { quotes, selectedRate } = parseRatingResponseXml(xml, serviceCode);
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
      "Canada Post Post Office Locator requires CANADA_POST_API_USER and CANADA_POST_API_PASSWORD in .env."
    );
  }

  const url = `https://${cfg.host}/rs/postoffice?postalCode=${encodeURIComponent(
    norm
  )}&maximum=${Math.min(20, Math.max(1, max))}`;

  const res = await fetchImpl(url, {
    headers: {
      Authorization: buildBasicAuthHeader(cfg),
      Accept: "application/vnd.cpc.postoffice+xml",
      "Accept-language": "en-CA",
    },
  });

  const xml = await res.text();
  if (!res.ok) {
    throw new CanadaPostApiError(
      parseCanadaPostErrorMessage(
        xml,
        `Canada Post Post Office API returned HTTP ${res.status}`
      ),
      res.status >= 400 && res.status < 500 ? 400 : 502
    );
  }

  const blocks = extractAllXmlBlocks(xml, "post-office");
  const offices = blocks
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
      "Cannot create Canada Post shipment: CANADA_POST_API_USER, CANADA_POST_API_PASSWORD, and CANADA_POST_CUSTOMER_NUMBER must be configured in .env."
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

  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: buildBasicAuthHeader(cfg),
      "Content-Type": contentType,
      Accept: contentType,
      "Accept-language": "en-CA",
    },
    body: xmlBody,
  });

  const xml = await res.text();
  if (!res.ok) {
    throw new CanadaPostApiError(
      parseCanadaPostErrorMessage(
        xml,
        `Canada Post Shipment API returned HTTP ${res.status}`
      ),
      res.status >= 400 && res.status < 500 ? 400 : 502
    );
  }

  const shipmentId = extractXmlTag(xml, "shipment-id");
  const trackingNumber = extractXmlTag(xml, "tracking-pin");
  const labelUrl = extractXmlLinkHref(xml, "label") || null;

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
      "Canada Post Tracking API requires CANADA_POST_API_USER and CANADA_POST_API_PASSWORD in .env."
    );
  }

  const url = `https://${cfg.host}/vis/track/pin/${encodeURIComponent(
    cleanPin
  )}/detail`;

  const res = await fetchImpl(url, {
    headers: {
      Authorization: buildBasicAuthHeader(cfg),
      Accept: "application/vnd.cpc.track-v2+xml",
      "Accept-language": "en-CA",
    },
  });

  const xml = await res.text();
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
    throw new CanadaPostApiError(
      parseCanadaPostErrorMessage(
        xml,
        `Canada Post Tracking API returned HTTP ${res.status}`
      ),
      res.status >= 400 && res.status < 500 ? 400 : 502
    );
  }

  return parseTrackingResponseXml(xml, cleanPin);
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
  parseRatingResponseXml,
  parseTrackingResponseXml,
  buildTrackingUrl,
  findPostOffices,
  getShippingRates,
  createShipment,
  getTrackingSummary,
  findAddressSuggestions,
  retrieveAddressDetails,
};
