/**
 * Server-side Order Pricing, Supabase Persistence, PaymentIntent Finalization & Dispatch Logic.
 */
const crypto = require("crypto");
const {
  RENTAL_BUFFER_DAYS,
  roundCurrency,
  getCanadianTax,
  addDaysIso,
  calculateRentalDays,
  calculateRentalPrice,
  datesOverlap,
} = require("./pricing");
const {
  normalizePostalCode,
  formatPostalCode,
  getProvinceFromPostal,
  calculateParcelSpecs,
  getShippingRates,
  createShipment,
  getTrackingSummary,
  getConfig: getCanadaPostConfig,
} = require("./canadaPost");

function isMissingTableError(err) {
  if (!err) return false;
  const msg = String(err.message || "").toLowerCase();
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table")
  );
}

function isMissingColumnError(err) {
  if (!err) return false;
  const msg = String(err.message || "");
  return (
    err.code === "PGRST204" ||
    err.code === "42703" ||
    /Could not find the .* column|column .* of .* does not exist/i.test(msg)
  );
}

function generateOrderRef(isRental = false) {
  const prefix = isRental ? "MCS-RENT" : "MCS-CA";
  const now = new Date();
  const datePart =
    String(now.getFullYear()).slice(-2) +
    String(now.getMonth() + 1).padStart(2, "0") +
    String(now.getDate()).padStart(2, "0");
  const rand = crypto.randomInt(1000, 9999);
  return `${prefix}-${datePart}-${rand}`;
}

function getAvailableStock(product) {
  if (!product || product.is_sold === true) return 0;
  if (product.stock === undefined || product.stock === null) return 1;
  return Math.max(0, Math.floor(Number(product.stock) || 0));
}

async function fetchProductsByIds(supabase, ids) {
  if (!supabase || !Array.isArray(ids) || ids.length === 0) return new Map();
  const uniqueIds = [...new Set(ids.map((id) => String(id)))];
  const { data, error } = await supabase
    .from("products")
    .select("*")
    .in("id", uniqueIds);

  if (error) {
    throw new Error(`Failed to fetch products from Supabase: ${error.message}`);
  }

  const map = new Map();
  for (const row of data || []) {
    map.set(String(row.id), row);
  }
  return map;
}

const INACTIVE_RENTAL_STATUSES = new Set([
  "cancelled",
  "returned",
  "completed",
  "refunded",
]);

function isRentalBookingActive(row, nowMs = Date.now()) {
  if (!row) return false;
  const status = String(row.status || "").toLowerCase();
  const orderStatus = String(row.order_status || "").toLowerCase();
  if (INACTIVE_RENTAL_STATUSES.has(status) || INACTIVE_RENTAL_STATUSES.has(orderStatus)) {
    return false;
  }
  const PENDING_HOLD_MS = 20 * 60 * 1000;
  if (status === "pending_payment" && row.created_at) {
    const createdMs = new Date(row.created_at).getTime();
    if (Number.isFinite(createdMs) && nowMs - createdMs > PENDING_HOLD_MS) {
      return false;
    }
  }
  return true;
}

async function getBookedRentalRanges(supabase, productId, excludeOrderRef = "") {
  if (!supabase || !productId) return { ranges: [] };

  const { data, error } = await supabase
    .from("orders")
    .select("order_ref, status, order_status, rental_details, items, created_at")
    .eq("type", "rental");

  if (error) {
    if (isMissingTableError(error)) {
      console.warn(
        "⚠️ Table `orders` not yet created in Supabase — skipping rental overlap check."
      );
      return { ranges: [], tableMissing: true };
    }
    throw new Error(`Rental overlap check failed: ${error.message}`);
  }

  const nowMs = Date.now();
  const targetId = String(productId);
  const ranges = [];

  for (const row of data || []) {
    if (excludeOrderRef && row.order_ref === excludeOrderRef) continue;
    if (!isRentalBookingActive(row, nowMs)) continue;

    const details = row.rental_details || {};
    if (!details.startDate || !details.endDate) continue;
    const items = Array.isArray(row.items) ? row.items : [];
    const matchesProduct = items.some((i) => String(i.id) === targetId);
    if (!matchesProduct) continue;

    ranges.push({
      startDate: details.startDate,
      endDate: details.endDate,
      bufferedStart: addDaysIso(details.startDate, -RENTAL_BUFFER_DAYS) || details.startDate,
      bufferedEnd: addDaysIso(details.endDate, RENTAL_BUFFER_DAYS) || details.endDate,
    });
  }

  return { ranges };
}

async function checkRentalOverlap(
  supabase,
  productId,
  startDate,
  endDate,
  excludeOrderRef = ""
) {
  if (!supabase || !productId || !startDate || !endDate) {
    return { available: true };
  }

  const { ranges, tableMissing } = await getBookedRentalRanges(
    supabase,
    productId,
    excludeOrderRef
  );
  if (tableMissing) {
    return { available: true, tableMissing: true };
  }

  for (const r of ranges) {
    if (datesOverlap(startDate, endDate, r.startDate, r.endDate, RENTAL_BUFFER_DAYS)) {
      return {
        available: false,
        conflictingRange: `${r.startDate} — ${r.endDate}`,
        bufferDays: RENTAL_BUFFER_DAYS,
      };
    }
  }

  return { available: true };
}

function normalizeFulfillmentMethod(body = {}) {
  const rawFulfillment = String(body.fulfillment_method || "")
    .trim()
    .toLowerCase();
  const rawDelivery = String(body.delivery_method || "")
    .trim()
    .toLowerCase();

  if (
    rawFulfillment === "pickup" ||
    rawDelivery === "showroom_pickup" ||
    rawDelivery === "showroom_fitting" ||
    rawDelivery === "pickup"
  ) {
    return "pickup";
  }
  return "delivery";
}

function resolveShippingPostal(body = {}) {
  return String(
    body.postal_code ||
      body.shipping_address?.postalCode ||
      body.shipping_address?.postal_code ||
      ""
  ).trim();
}

function resolveShippingProvince(body = {}) {
  return String(
    body.province ||
      body.shipping_address?.province ||
      "ON"
  )
    .trim()
    .toUpperCase();
}

/**
 * Authoritative server-side order pricing & availability verification.
 * Uses Supabase product prices, stock, rental dates, and live Canada Post rates.
 */
async function validateAndPriceOrder(
  supabase,
  body = {},
  { requireShippingRate = true, fetchImpl = fetch } = {}
) {
  const {
    items,
    isRental = false,
    rentalStartDate,
    rentalEndDate,
    delivery_method,
    shipping_service_code,
    order_ref,
  } = body;

  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, status: 400, code: "EMPTY_CART", error: "Cart is empty." };
  }

  const productIds = items.map((i) => i && i.id).filter(Boolean);
  if (productIds.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_ITEMS",
      error: "Invalid product items.",
    };
  }

  const productsMap = await fetchProductsByIds(supabase, productIds);
  const verifiedItems = [];
  let subtotal = 0;
  let rentalPricing = null;

  if (isRental) {
    const firstItem = items[0];
    const product = productsMap.get(String(firstItem.id));
    if (!product) {
      return {
        ok: false,
        status: 404,
        code: "PRODUCT_NOT_FOUND",
        error: "Rental piece not found in catalog.",
      };
    }
    if (!product.rental_available) {
      return {
        ok: false,
        status: 400,
        code: "NOT_RENTABLE",
        error: "This piece is not available for rental.",
      };
    }
    if (getAvailableStock(product) < 1) {
      return {
        ok: false,
        status: 409,
        code: "OUT_OF_STOCK",
        error: "This piece has been sold and is no longer available.",
      };
    }

    const days = calculateRentalDays(rentalStartDate, rentalEndDate);
    if (!days || days < 1) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_RENTAL_DATES",
        error: "Please select valid rental start and return dates.",
      };
    }
    const minDays = Math.max(1, Number(product.min_rental_days) || 1);
    if (days < minDays) {
      return {
        ok: false,
        status: 400,
        code: "MIN_RENTAL_DAYS",
        error: `Minimum rental period for this piece is ${minDays} days.`,
      };
    }

    const overlap = await checkRentalOverlap(
      supabase,
      product.id,
      rentalStartDate,
      rentalEndDate,
      order_ref
    );
    if (!overlap.available) {
      return {
        ok: false,
        status: 409,
        code: "RENTAL_DATE_CONFLICT",
        error: `This piece is reserved for ${overlap.conflictingRange} (plus a ${overlap.bufferDays}-day studio care & transit buffer). Please choose different dates.`,
      };
    }

    const pricing = calculateRentalPrice(product, days);
    rentalPricing = pricing;
    subtotal = pricing.total;
    const firstImg = Array.isArray(product.images) ? product.images[0] : "";
    const selectedSize =
      product.details?.size || firstItem.selected_size || null;

    verifiedItems.push({
      id: product.id,
      brand: product.brand || "Monroe Archive",
      title: `[Archive Rental — ${pricing.days} Days] ${
        product.title || "Archival piece"
      }`,
      price: pricing.total,
      quantity: 1,
      selected_size: selectedSize ? String(selectedSize) : null,
      image: firstImg || "",
    });
  } else {
    for (const reqItem of items) {
      const product = productsMap.get(String(reqItem?.id));
      if (!product) {
        return {
          ok: false,
          status: 404,
          code: "PRODUCT_NOT_FOUND",
          error: `Product #${reqItem?.id} was not found in catalog.`,
        };
      }

      const qty = Math.max(1, Math.floor(Number(reqItem.quantity) || 1));
      const available = getAvailableStock(product);
      if (available < qty) {
        return {
          ok: false,
          status: 409,
          code: "OUT_OF_STOCK",
          error:
            available === 0
              ? `"${product.title}" is already sold out.`
              : `Only ${available} unit(s) of "${product.title}" available.`,
        };
      }

      const unitPrice = roundCurrency(Number(product.price) || 0);
      if (product.rental_available && unitPrice <= 0) {
        return {
          ok: false,
          status: 400,
          code: "RENTAL_ONLY_ITEM",
          error: `"${product.title}" is available for archive rental only.`,
        };
      }
      if (unitPrice <= 0) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_PRICE",
          error: `Invalid price for "${product.title}".`,
        };
      }

      subtotal = roundCurrency(subtotal + unitPrice * qty);
      const firstImg = Array.isArray(product.images) ? product.images[0] : "";
      const selectedSize =
        product.details?.size || reqItem.selected_size || null;

      verifiedItems.push({
        id: product.id,
        brand: product.brand || "",
        title: product.title || "Archival piece",
        price: unitPrice,
        quantity: qty,
        selected_size: selectedSize ? String(selectedSize) : null,
        image: firstImg || "",
      });
    }
  }

  const parcel = calculateParcelSpecs(verifiedItems, productsMap);
  const fulfillmentMethod = normalizeFulfillmentMethod(body);
  const cpConfig = getCanadaPostConfig();

  let shippingFee = 0;
  let shippingServiceCode = null;
  let shippingServiceName = null;
  let estimatedDelivery = null;
  let availableRates = [];
  let taxProvince = "ON";

  if (fulfillmentMethod === "pickup") {
    shippingFee = 0;
    shippingServiceCode = "SHOWROOM_PICKUP";
    shippingServiceName = isRental
      ? "Studio Showroom Fitting & Collection"
      : `${cpConfig.showroom.name} — Local Pickup`;
    taxProvince = cpConfig.showroom.province || "ON";
  } else if (isRental && delivery_method === "white_glove_courier") {
    shippingFee = 25;
    shippingServiceCode = "WHITE_GLOVE_GTA";
    shippingServiceName = "White Glove Toronto / GTA Courier";
    taxProvince = "ON";
  } else {
    const rawPostal = resolveShippingPostal(body);
    const normPostal = normalizePostalCode(rawPostal);
    const requestedService =
      shipping_service_code ||
      (delivery_method === "canada_post_xpresspost" ||
      delivery_method === "canada_post_returnable"
        ? "DOM.XP"
        : null);

    if (!normPostal) {
      if (requireShippingRate) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_POSTAL_CODE",
          error:
            "Please enter a valid Canadian postal code (e.g. M5V 2Z3) to calculate Canada Post shipping.",
        };
      }
      taxProvince = resolveShippingProvince(body);
    } else {
      taxProvince = getProvinceFromPostal(normPostal);
      try {
        const rateRes = await getShippingRates({
          destinationPostal: normPostal,
          weightKg: parcel.weightKg,
          dimensions: parcel.dimensions,
          serviceCode: requestedService,
          fetchImpl,
        });
        availableRates = rateRes.rates || [];

        if (requestedService) {
          const matched = availableRates.find(
            (r) => r.serviceCode === requestedService
          );
          if (!matched) {
            return {
              ok: false,
              status: 400,
              code: "UNAVAILABLE_SHIPPING_SERVICE",
              error: `Selected Canada Post service (${requestedService}) is not available for ${formatPostalCode(
                normPostal
              )}.`,
            };
          }
          shippingFee = roundCurrency(matched.price);
          shippingServiceCode = matched.serviceCode;
          shippingServiceName = `Canada Post ${matched.serviceName}`;
          estimatedDelivery =
            matched.expectedDeliveryDate || matched.transitDays || null;
        } else if (rateRes.selectedRate) {
          shippingFee = roundCurrency(rateRes.selectedRate.price);
          shippingServiceCode = rateRes.selectedRate.serviceCode;
          shippingServiceName = `Canada Post ${rateRes.selectedRate.serviceName}`;
          estimatedDelivery =
            rateRes.selectedRate.expectedDeliveryDate ||
            rateRes.selectedRate.transitDays ||
            null;
        }
      } catch (err) {
        if (requireShippingRate) {
          return {
            ok: false,
            status: err.statusCode || 503,
            code: err.code || "CANADA_POST_ERROR",
            error: err.message,
          };
        }
      }
    }
  }

  const tax = getCanadianTax(taxProvince, subtotal + shippingFee);
  const grandTotal = roundCurrency(subtotal + shippingFee + tax.amount);

  return {
    ok: true,
    verifiedItems,
    parcel,
    fulfillmentMethod,
    subtotal,
    shippingFee,
    shippingServiceCode,
    shippingServiceName,
    estimatedDelivery,
    availableRates,
    tax,
    grandTotal,
    rentalPricing,
  };
}

/**
 * Strip extended schema columns when migrating before supabase/schema.sql is applied.
 */
function buildLegacyOrderFallback(orderRecord) {
  const fallback = { ...orderRecord };
  const extendedKeys = [
    "order_number",
    "first_name",
    "last_name",
    "fulfillment_method",
    "shipping_address",
    "postal_code",
    "shipping_service_code",
    "shipping_service_name",
    "estimated_delivery",
    "payment_status",
    "order_status",
    "stripe_payment_intent_id",
    "canada_post_office_id",
    "canada_post_office_name",
    "tracking_number",
    "tracking_url",
    "paid_at",
  ];
  for (const key of extendedKeys) {
    delete fallback[key];
  }
  return fallback;
}

async function syncOrderToSupabase(supabase, orderRecord) {
  if (!supabase || !orderRecord?.order_ref) return { skipped: true };

  const { data, error } = await supabase
    .from("orders")
    .upsert([orderRecord], { onConflict: "order_ref" })
    .select("id, order_ref")
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error)) {
      console.warn(
        "⚠️ Table `orders` not found in Supabase. Run supabase/schema.sql."
      );
      return { skipped: true, tableMissing: true };
    }
    if (isMissingColumnError(error)) {
      console.warn(
        "⚠️ Extended columns missing on `orders` table — falling back to legacy columns. Run supabase/schema.sql."
      );
      const fallbackRecord = buildLegacyOrderFallback(orderRecord);
      const { data: retryData, error: retryErr } = await supabase
        .from("orders")
        .upsert([fallbackRecord], { onConflict: "order_ref" })
        .select("id, order_ref")
        .maybeSingle();
      if (!retryErr) {
        return { ok: true, usedFallbackColumns: true, row: retryData };
      }
      throw retryErr;
    }
    throw error;
  }

  // Sync normalized order_items if order id was returned
  if (data?.id && Array.isArray(orderRecord.items)) {
    try {
      await supabase.from("order_items").delete().eq("order_id", data.id);
      const itemRows = orderRecord.items.map((it) => ({
        order_id: data.id,
        product_id: String(it.id),
        product_brand: it.brand || null,
        product_name: it.title || "Archival piece",
        product_image: it.image || null,
        selected_size: it.selected_size || null,
        quantity: Math.max(1, Math.floor(Number(it.quantity) || 1)),
        unit_price: roundCurrency(it.price),
        line_total: roundCurrency(
          (Number(it.price) || 0) * Math.max(1, Number(it.quantity) || 1)
        ),
      }));
      if (itemRows.length > 0) {
        const { error: itemsErr } = await supabase
          .from("order_items")
          .insert(itemRows);
        if (itemsErr && !isMissingTableError(itemsErr)) {
          console.warn("⚠️ Could not sync order_items:", itemsErr.message);
        }
      }
    } catch (itemsCatchErr) {
      console.warn("⚠️ order_items sync skipped:", itemsCatchErr.message);
    }
  }

  return { ok: true, row: data };
}

async function decrementStockForItems(supabase, items = []) {
  if (!supabase || !Array.isArray(items) || items.length === 0) return;

  for (const item of items) {
    if (!item?.id) continue;
    const boughtQty = Math.max(1, Math.floor(Number(item.quantity) || 1));

    if (typeof supabase.rpc === "function") {
      const { data: rpcData, error: rpcErr } = await supabase.rpc(
        "decrement_product_stock",
        {
          p_product_id: String(item.id),
          p_qty: boughtQty,
        }
      );

      if (!rpcErr) {
        if (!Array.isArray(rpcData) || rpcData.length === 0) {
          console.warn(
            `⚠️ Atomic stock decrement did not match available stock for product #${item.id}`
          );
        }
        continue;
      }

      const rpcMsg = String(rpcErr.message || "").toLowerCase();
      const missingRpc =
        rpcErr.code === "42883" ||
        rpcErr.code === "PGRST202" ||
        rpcMsg.includes("could not find the function") ||
        rpcMsg.includes("does not exist");

      if (!missingRpc) {
        console.warn(
          `⚠️ Atomic stock RPC error for product #${item.id}:`,
          rpcErr.message
        );
      }
    }

    const { data: prod, error: fetchErr } = await supabase
      .from("products")
      .select("id, stock, is_sold")
      .eq("id", item.id)
      .maybeSingle();

    if (fetchErr || !prod) continue;
    const currentStock = getAvailableStock(prod);
    const nextStock = Math.max(0, currentStock - boughtQty);

    const { error: updErr } = await supabase
      .from("products")
      .update({
        stock: nextStock,
        is_sold: nextStock === 0,
      })
      .eq("id", item.id);

    if (updErr) {
      console.warn(
        `⚠️ Failed to update stock for product #${item.id}:`,
        updErr.message
      );
    }
  }
}

/**
 * Atomically & idempotently finalize a paid order from a verified Stripe PaymentIntent.
 * Shared by both /api/confirm-payment and /api/stripe-webhook.
 */
async function finalizePaidOrderFromPaymentIntent(
  supabase,
  paymentIntent,
  { sendPaidEmailFn, sentPaidRefs } = {}
) {
  if (!paymentIntent || paymentIntent.status !== "succeeded") {
    return { ok: false, reason: "PAYMENT_NOT_SUCCEEDED" };
  }

  const orderRef =
    paymentIntent.metadata?.order_ref || paymentIntent.id;
  const amountReceivedCad =
    typeof paymentIntent.amount_received === "number"
      ? roundCurrency(paymentIntent.amount_received / 100)
      : roundCurrency((paymentIntent.amount || 0) / 100);

  let existing = null;
  if (supabase) {
    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .or(
        `stripe_payment_intent_id.eq.${paymentIntent.id},order_ref.eq.${orderRef}`
      )
      .limit(1)
      .maybeSingle();

    if (error && !isMissingTableError(error)) {
      if (isMissingColumnError(error)) {
        const { data: legacyData } = await supabase
          .from("orders")
          .select("*")
          .eq("order_ref", orderRef)
          .maybeSingle();
        existing = legacyData || null;
      } else {
        throw new Error(`Order lookup failed: ${error.message}`);
      }
    } else {
      existing = data || null;
    }
  }

  if (existing) {
    const expectedCents = Math.round(Number(existing.total_amount || 0) * 100);
    const receivedCents =
      typeof paymentIntent.amount_received === "number"
        ? paymentIntent.amount_received
        : paymentIntent.amount;

    if (expectedCents > 0 && receivedCents < expectedCents) {
      throw new Error(
        `Payment amount mismatch for ${orderRef}: received ${receivedCents} cents, expected ${expectedCents} cents.`
      );
    }

    if (
      existing.payment_status === "paid" ||
      existing.status === "paid_stripe"
    ) {
      return { ok: true, alreadyPaid: true, order: existing };
    }

    const fulfillment =
      existing.fulfillment_method ||
      (existing.delivery_method === "showroom_pickup" ||
      existing.delivery_method === "showroom_fitting"
        ? "pickup"
        : "delivery");
    const nextOrderStatus =
      fulfillment === "pickup" ? "ready_for_pickup" : "confirmed";

    const updatePayload = {
      status: "paid_stripe",
      payment_status: "paid",
      order_status: nextOrderStatus,
      stripe_payment_intent_id: paymentIntent.id,
      paid_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    let updatedRow = null;
    let updateErr = null;

    ({ data: updatedRow, error: updateErr } = await supabase
      .from("orders")
      .update(updatePayload)
      .eq("order_ref", existing.order_ref)
      .neq("status", "paid_stripe")
      .select()
      .maybeSingle());

    if (updateErr && isMissingColumnError(updateErr)) {
      ({ data: updatedRow, error: updateErr } = await supabase
        .from("orders")
        .update({
          status: "paid_stripe",
          paid_at: updatePayload.paid_at,
          updated_at: updatePayload.updated_at,
        })
        .eq("order_ref", existing.order_ref)
        .neq("status", "paid_stripe")
        .select()
        .maybeSingle());
    }

    if (!updatedRow) {
      return { ok: true, alreadyPaid: true, order: existing };
    }

    const isRental =
      existing.type === "rental" ||
      existing.isRental === true ||
      paymentIntent.metadata?.is_rental === "true";

    if (!isRental) {
      await decrementStockForItems(
        supabase,
        Array.isArray(existing.items) ? existing.items : []
      );
    }

    if (
      typeof sendPaidEmailFn === "function" &&
      sentPaidRefs &&
      !sentPaidRefs.has(existing.order_ref)
    ) {
      sentPaidRefs.add(existing.order_ref);
      try {
        await sendPaidEmailFn({
          ...updatedRow,
          stage: "pay",
          status: "paid_stripe",
        });
      } catch (emailErr) {
        sentPaidRefs.delete(existing.order_ref);
        console.error("❌ Paid email notification error:", emailErr.message);
      }
    }

    return { ok: true, alreadyPaid: false, order: updatedRow };
  }

  // Fallback: reconstruct order from PaymentIntent metadata if initial DB write failed
  const isRental = paymentIntent.metadata?.is_rental === "true";
  const fulfillmentMethod =
    paymentIntent.metadata?.fulfillment_method === "pickup"
      ? "pickup"
      : "delivery";
  let parsedItems = [];
  if (paymentIntent.metadata?.item_ids) {
    try {
      parsedItems = JSON.parse(paymentIntent.metadata.item_ids);
    } catch (_) {}
  }

  const reconstructed = {
    order_ref: orderRef,
    order_number: orderRef,
    customer_name: paymentIntent.metadata?.customer_name || "Client",
    email: paymentIntent.receipt_email || paymentIntent.metadata?.email || "",
    phone: paymentIntent.metadata?.phone || "",
    fulfillment_method: fulfillmentMethod,
    delivery_method:
      paymentIntent.metadata?.delivery_method ||
      (fulfillmentMethod === "pickup" ? "showroom_pickup" : "canada_post"),
    shipping_service_code: paymentIntent.metadata?.shipping_service_code || null,
    shipping_service_name: paymentIntent.metadata?.shipping_service_name || null,
    payment_method: "stripe",
    payment_status: "paid",
    order_status:
      fulfillmentMethod === "pickup" ? "ready_for_pickup" : "confirmed",
    status: "paid_stripe",
    stripe_payment_intent_id: paymentIntent.id,
    total_amount: amountReceivedCad,
    currency: "CAD",
    items: parsedItems,
    isRental,
    type: isRental ? "rental" : "purchase",
    paid_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  if (supabase) {
    await syncOrderToSupabase(supabase, reconstructed);
    if (!isRental) {
      await decrementStockForItems(supabase, parsedItems);
    }
  }

  if (
    typeof sendPaidEmailFn === "function" &&
    sentPaidRefs &&
    !sentPaidRefs.has(orderRef)
  ) {
    sentPaidRefs.add(orderRef);
    try {
      await sendPaidEmailFn({ ...reconstructed, stage: "pay" });
    } catch (emailErr) {
      sentPaidRefs.delete(orderRef);
      console.error("❌ Paid email notification error:", emailErr.message);
    }
  }

  return { ok: true, alreadyPaid: false, order: reconstructed };
}

/**
 * Sanitize order record for public customer confirmation & lookup responses.
 */
function sanitizeOrderForCustomer(order, trackingSummary = null) {
  if (!order) return null;
  const cpCfg = getCanadaPostConfig();
  const fulfillment =
    order.fulfillment_method ||
    (order.delivery_method === "showroom_pickup" ||
    order.delivery_method === "showroom_fitting"
      ? "pickup"
      : "delivery");

  return {
    order_ref: order.order_ref,
    order_number: order.order_number || order.order_ref,
    customer_name: order.customer_name,
    first_name: order.first_name || null,
    last_name: order.last_name || null,
    email: order.email,
    phone: order.phone,
    fulfillment_method: fulfillment,
    delivery_method: order.delivery_method,
    shipping_service_code: order.shipping_service_code || null,
    shipping_service_name: order.shipping_service_name || null,
    estimated_delivery: order.estimated_delivery || null,
    shipping_address: order.shipping_address || null,
    branch_or_address: order.branch_or_address || null,
    canada_post_office_name: order.canada_post_office_name || null,
    subtotal_amount: Number(order.subtotal_amount || 0),
    shipping_fee: Number(order.shipping_fee || 0),
    tax_amount: Number(order.tax_amount || 0),
    tax_label: order.tax_label || null,
    total_amount: Number(order.total_amount || 0),
    currency: order.currency || "CAD",
    payment_method: order.payment_method,
    payment_status: order.payment_status || order.status,
    order_status: order.order_status || order.status,
    status: order.status,
    isRental: Boolean(order.isRental || order.type === "rental"),
    rental_details: order.rental_details || null,
    security_deposit: Number(order.rental_details?.securityDeposit ?? 0),
    return_tracking_number: order.return_tracking_number || order.rental_details?.returnTrackingNumber || null,
    return_tracking_url: order.return_tracking_url || order.rental_details?.returnTrackingUrl || null,
    items: Array.isArray(order.items) ? order.items : [],
    tracking_number: order.tracking_number || null,
    tracking_url: order.tracking_url || null,
    tracking: trackingSummary,
    pickup_location: fulfillment === "pickup" ? cpCfg.showroom : null,
    paid_at: order.paid_at || null,
    created_at: order.created_at || null,
  };
}

/**
 * Admin-triggered Canada Post shipment creation (never run prematurely).
 */
async function dispatchOrderShipment(supabase, orderRef, { fetchImpl = fetch } = {}) {
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }

  const { data: order, error } = await supabase
    .from("orders")
    .select("*")
    .eq("order_ref", orderRef)
    .maybeSingle();

  if (error) throw new Error(`Order lookup failed: ${error.message}`);
  if (!order) {
    const notFound = new Error(`Order #${orderRef} not found.`);
    notFound.statusCode = 404;
    throw notFound;
  }

  const fulfillment =
    order.fulfillment_method ||
    (order.delivery_method === "showroom_pickup" ||
    order.delivery_method === "showroom_fitting"
      ? "pickup"
      : "delivery");

  if (fulfillment !== "delivery") {
    const badReq = new Error("Local pickup orders do not require Canada Post shipment.");
    badReq.statusCode = 400;
    throw badReq;
  }

  const isEligibleToShip =
    order.payment_status === "paid" ||
    order.status === "paid_stripe" ||
    order.status === "confirmed_cod";
  if (!isEligibleToShip) {
    const unpaidErr = new Error(
      "Cannot dispatch an order before payment is confirmed (or Cash on Delivery confirmed)."
    );
    unpaidErr.statusCode = 400;
    throw unpaidErr;
  }

  // Return existing shipment if already created (idempotent)
  if (order.tracking_number) {
    return {
      alreadyDispatched: true,
      shipment: {
        trackingNumber: order.tracking_number,
        trackingUrl: order.tracking_url,
        serviceCode: order.shipping_service_code || "DOM.EP",
      },
      order,
    };
  }

  const items = Array.isArray(order.items) ? order.items : [];
  const productIds = items.map((i) => i?.id).filter(Boolean);
  const productsMap = await fetchProductsByIds(supabase, productIds);
  const parcel = calculateParcelSpecs(items, productsMap);

  const addr = order.shipping_address || {
    street: order.branch_or_address,
    city: order.city,
    province: order.province,
    postalCode: order.postal_code,
  };

  const serviceCode = order.shipping_service_code || "DOM.EP";
  const shipment = await createShipment({
    orderRef: order.order_ref,
    customerName: order.customer_name,
    customerPhone: order.phone,
    customerEmail: order.email,
    shippingAddress: addr,
    serviceCode,
    parcel,
    fetchImpl,
  });

  // Store in shipments table
  try {
    await supabase.from("shipments").insert([
      {
        order_id: order.id,
        shipping_provider: "Canada Post",
        shipping_service: order.shipping_service_name || serviceCode,
        service_code: serviceCode,
        canada_post_shipment_id: shipment.shipmentId,
        tracking_number: shipment.trackingNumber,
        tracking_url: shipment.trackingUrl,
        label_url: shipment.labelUrl,
        shipment_status: "dispatched",
        shipping_cost: Number(order.shipping_fee || 0),
        estimated_delivery: order.estimated_delivery || null,
        dispatched_at: new Date().toISOString(),
      },
    ]);
  } catch (shipInsertErr) {
    console.warn("⚠️ Could not insert into shipments table:", shipInsertErr.message);
  }

  const { data: updatedOrder, error: updErr } = await supabase
    .from("orders")
    .update({
      tracking_number: shipment.trackingNumber,
      tracking_url: shipment.trackingUrl,
      order_status: "shipped",
      updated_at: new Date().toISOString(),
    })
    .eq("order_ref", order.order_ref)
    .select()
    .maybeSingle();

  if (updErr && isMissingColumnError(updErr)) {
    await supabase
      .from("orders")
      .update({ updated_at: new Date().toISOString() })
      .eq("order_ref", order.order_ref);
  }

  return {
    alreadyDispatched: false,
    shipment,
    order: updatedOrder || { ...order, tracking_number: shipment.trackingNumber, tracking_url: shipment.trackingUrl },
  };
}

async function fetchTrackingForOrder(order, { fetchImpl = fetch } = {}) {
  if (!order?.tracking_number) {
    return {
      available: false,
      pending: true,
      shipmentStatus: "pending_dispatch",
      latestStatusText: "Order confirmed — awaiting studio dispatch.",
      events: [],
    };
  }
  try {
    return await getTrackingSummary({
      trackingNumber: order.tracking_number,
      fetchImpl,
    });
  } catch (err) {
    return {
      available: false,
      pending: true,
      trackingNumber: order.tracking_number,
      trackingUrl: order.tracking_url,
      shipmentStatus: "tracking_unavailable",
      latestStatusText: err.message,
      events: [],
    };
  }
}

module.exports = {
  isMissingTableError,
  isMissingColumnError,
  generateOrderRef,
  getAvailableStock,
  fetchProductsByIds,
  getBookedRentalRanges,
  checkRentalOverlap,
  normalizeFulfillmentMethod,
  validateAndPriceOrder,
  syncOrderToSupabase,
  decrementStockForItems,
  finalizePaidOrderFromPaymentIntent,
  sanitizeOrderForCustomer,
  dispatchOrderShipment,
  fetchTrackingForOrder,
};
