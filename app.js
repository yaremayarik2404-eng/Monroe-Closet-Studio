require("dotenv").config();
const express = require("express");
const path = require("path");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { createClient } = require("@supabase/supabase-js");
const emailTemplate = require("./email");
const paidEmailTemplate = require("./emailPay");
const {
  roundCurrency,
  getShippingFee,
  getCanadianTax,
  calculateRentalDays,
  calculateRentalPrice,
  datesOverlap,
} = require("./lib/pricing");
const {
  findPostOffices,
  getShippingRates,
  createShipment,
} = require("./lib/canadaPost");

const app = express();
const port = Number(process.env.PORT) || 3000;

// =============================================================================
// SUPABASE SETUP (Server-side pricing, orders & inventory)
// =============================================================================
const supabaseUrl = (
  process.env.SUPABASE_URL || "https://ngftaomykqwfwyzrtlwj.supabase.co"
).trim();
const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const supabaseAnonKey = (
  process.env.SUPABASE_ANON_KEY ||
  "sb_publishable_9oJ3_8ZEiX76-l_LQvvtxQ_A7lp-PxF"
).trim();
const supabaseKey = supabaseServiceKey || supabaseAnonKey;
const supabase =
  supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

if (!supabaseServiceKey) {
  console.warn(
    "⚠️ SUPABASE_SERVICE_ROLE_KEY не задано — сервер використовує публічний ключ (оновлення stock/orders можуть обмежуватися RLS)."
  );
}

// =============================================================================
// STRIPE SETUP
// =============================================================================
const stripeSecretKey = (process.env.STRIPE_SECRET_KEY || "").trim();
const isStripeConfigured = Boolean(
  stripeSecretKey &&
  !stripeSecretKey.includes("replace_with_your_stripe_secret_key")
);
const stripe = isStripeConfigured ? require("stripe")(stripeSecretKey) : null;

// =============================================================================
// EMAIL SETUP (Brevo HTTP API)
// =============================================================================
const ownerEmail = (process.env.MAIN_USER || "yaremayarik2404@gmail.com").trim();
const checkoutEmail = (process.env.CHECKOUT_EMAIL || ownerEmail).trim();
const payEmail = (process.env.PAY_EMAIL || ownerEmail).trim();
const mailFrom = (process.env.MAIL_FROM || ownerEmail).trim();
const brevoApiKey = (process.env.BREVO_API_KEY || "").trim();

function normalizeStage(payload = {}) {
  const rawStage = String(
    payload.stage || payload.action || payload.event || ""
  )
    .trim()
    .toLowerCase();

  if (
    rawStage === "checkout" ||
    rawStage === "proceed_to_checkout" ||
    rawStage === "proceed-to-checkout"
  ) {
    return "checkout";
  }
  if (rawStage === "pay" || rawStage === "payment") {
    return "pay";
  }
  return "default";
}

function resolveRecipientEmail(payload = {}) {
  const stage = normalizeStage(payload);
  if (stage === "checkout") return checkoutEmail;
  if (stage === "pay") return payEmail;
  return ownerEmail;
}

function isPayStage(payload) {
  if (!payload || typeof payload !== "object") return false;
  const stage = String(payload.stage || "").trim().toLowerCase();
  return stage === "pay" || payload.status === "paid_stripe";
}

function renderEmailHtml(payload) {
  if (
    isPayStage(payload) &&
    paidEmailTemplate &&
    typeof paidEmailTemplate.renderPaidEmailHtml === "function"
  ) {
    return paidEmailTemplate.renderPaidEmailHtml(payload);
  }
  if (typeof emailTemplate === "function") {
    return emailTemplate(payload);
  }
  if (emailTemplate && typeof emailTemplate.generateOrderHtml === "function") {
    return emailTemplate.generateOrderHtml(payload);
  }
  return `<pre>${escapeHtml(
    typeof payload === "string" ? payload : JSON.stringify(payload, null, 2)
  )}</pre>`;
}

function renderEmailText(payload) {
  if (
    isPayStage(payload) &&
    paidEmailTemplate &&
    typeof paidEmailTemplate.renderPaidEmailText === "function"
  ) {
    return paidEmailTemplate.renderPaidEmailText(payload);
  }
  if (emailTemplate && typeof emailTemplate.generateOrderText === "function") {
    return emailTemplate.generateOrderText(payload);
  }
  return typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sendOrderEmail({ to, subject, html, text }) {
  if (!brevoApiKey) {
    console.warn("⚠️ BREVO_API_KEY не задано — лист не відправлено");
    return { skipped: true, messageId: null };
  }

  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      accept: "application/json",
      "api-key": brevoApiKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      sender: {
        name: "Monroe Closet Studio",
        email: mailFrom,
      },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Brevo API error (${res.status}): ${errText}`);
  }

  return res.json();
}

// =============================================================================
// SUPABASE INVENTORY, RENTAL OVERLAP & ORDER SYNC HELPERS
// =============================================================================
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

async function fetchProductsByIds(ids) {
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

function getAvailableStock(product) {
  if (!product || product.is_sold === true) return 0;
  if (product.stock === undefined || product.stock === null) return 1;
  return Math.max(0, Math.floor(Number(product.stock) || 0));
}

async function checkRentalOverlap(productId, startDate, endDate, excludeOrderRef = "") {
  if (!supabase || !productId || !startDate || !endDate) {
    return { available: true };
  }

  const { data, error } = await supabase
    .from("orders")
    .select("order_ref, status, rental_details, items")
    .eq("type", "rental")
    .in("status", ["pending_payment", "paid_stripe", "confirmed", "confirmed_cod"]);

  if (error) {
    if (isMissingTableError(error)) {
      console.warn("⚠️ Таблиця `orders` ще не створена в Supabase — перевірку дат оренди пропущено.");
      return { available: true, tableMissing: true };
    }
    throw new Error(`Rental overlap check failed: ${error.message}`);
  }

  const targetId = String(productId);
  for (const row of data || []) {
    if (excludeOrderRef && row.order_ref === excludeOrderRef) continue;
    const details = row.rental_details || {};
    const items = Array.isArray(row.items) ? row.items : [];
    const matchesProduct = items.some((i) => String(i.id) === targetId);
    if (!matchesProduct) continue;

    if (datesOverlap(startDate, endDate, details.startDate, details.endDate)) {
      return {
        available: false,
        conflictingRange: `${details.startDate} — ${details.endDate}`,
      };
    }
  }

  return { available: true };
}

async function validateAndPriceOrder(body = {}) {
  const {
    items,
    isRental = false,
    rentalStartDate,
    rentalEndDate,
    delivery_method,
    province,
    postal_code,
    order_ref,
  } = body;

  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, status: 400, error: "Cart is empty." };
  }

  const productIds = items.map((i) => i && i.id).filter(Boolean);
  if (productIds.length === 0) {
    return { ok: false, status: 400, error: "Invalid product items." };
  }

  const productsMap = await fetchProductsByIds(productIds);
  const verifiedItems = [];
  let subtotal = 0;

  if (isRental) {
    const firstItem = items[0];
    const product = productsMap.get(String(firstItem.id));
    if (!product) {
      return { ok: false, status: 404, error: "Rental piece not found in catalog." };
    }
    if (!product.rental_available) {
      return { ok: false, status: 400, error: "This piece is not available for rental." };
    }
    if (getAvailableStock(product) < 1) {
      return { ok: false, status: 409, error: "This piece has been sold and is no longer available." };
    }

    const days = calculateRentalDays(rentalStartDate, rentalEndDate);
    if (!days || days < 1) {
      return { ok: false, status: 400, error: "Please select valid rental start and return dates." };
    }

    const overlap = await checkRentalOverlap(
      product.id,
      rentalStartDate,
      rentalEndDate,
      order_ref
    );
    if (!overlap.available) {
      return {
        ok: false,
        status: 409,
        error: `This piece is already reserved for ${overlap.conflictingRange}. Please choose different dates.`,
      };
    }

    const pricing = calculateRentalPrice(product, days);
    subtotal = pricing.total;

    const firstImg = Array.isArray(product.images) ? product.images[0] : "";
    verifiedItems.push({
      id: product.id,
      brand: product.brand || "Monroe Archive",
      title: `[Archive Rental — ${pricing.days} Days] ${product.title || "Archival piece"}`,
      price: pricing.total,
      quantity: 1,
      image: firstImg || "",
    });
  } else {
    for (const reqItem of items) {
      const product = productsMap.get(String(reqItem.id));
      if (!product) {
        return {
          ok: false,
          status: 404,
          error: `Product #${reqItem.id} was not found in catalog.`,
        };
      }

      const qty = Math.max(1, Math.floor(Number(reqItem.quantity) || 1));
      const available = getAvailableStock(product);
      if (available < qty) {
        return {
          ok: false,
          status: 409,
          error:
            available === 0
              ? `"${product.title}" is already sold out.`
              : `Only ${available} unit(s) of "${product.title}" available.`,
        };
      }

      const unitPrice = roundCurrency(Number(product.price) || 0);
      if (unitPrice <= 0) {
        return { ok: false, status: 400, error: `Invalid price for "${product.title}".` };
      }

      subtotal = roundCurrency(subtotal + unitPrice * qty);
      const firstImg = Array.isArray(product.images) ? product.images[0] : "";
      verifiedItems.push({
        id: product.id,
        brand: product.brand || "",
        title: product.title || "Archival piece",
        price: unitPrice,
        quantity: qty,
        image: firstImg || "",
      });
    }
  }

  let shippingFee = getShippingFee(delivery_method);
  if (delivery_method === "canada_post_post_office" && postal_code) {
    try {
      const rateRes = await getShippingRates({ destinationPostal: postal_code, serviceCode: "DOM.EP" });
      if (rateRes?.selectedRate?.price > 0) {
        shippingFee = roundCurrency(rateRes.selectedRate.price);
      }
    } catch (_) {}
  }
  const tax = getCanadianTax(province, subtotal + shippingFee);
  const grandTotal = roundCurrency(subtotal + shippingFee + tax.amount);

  return {
    ok: true,
    verifiedItems,
    subtotal,
    shippingFee,
    tax,
    grandTotal,
  };
}

async function syncOrderToSupabase(orderRecord) {
  if (!supabase || !orderRecord?.order_ref) return { skipped: true };

  const { error } = await supabase
    .from("orders")
    .upsert([orderRecord], { onConflict: "order_ref" });

  if (error) {
    if (isMissingTableError(error)) {
      console.warn("⚠️ Таблиця `orders` не знайдена в Supabase. Виконайте supabase/schema.sql.");
      return { skipped: true, tableMissing: true };
    }
    const msg = String(error.message || "");
    const isMissingColumn =
      error.code === "PGRST204" ||
      error.code === "42703" ||
      /Could not find the .* column|column .* of .* does not exist/i.test(msg);

    if (isMissingColumn) {
      const fallbackRecord = { ...orderRecord };
      delete fallbackRecord.canada_post_office_id;
      delete fallbackRecord.canada_post_office_name;
      delete fallbackRecord.tracking_number;
      delete fallbackRecord.tracking_url;
      const { error: retryErr } = await supabase
        .from("orders")
        .upsert([fallbackRecord], { onConflict: "order_ref" });
      if (!retryErr) {
        return { ok: true, usedFallbackColumns: true };
      }
      throw retryErr;
    }
    throw error;
  }
  return { ok: true };
}

async function decrementStockForItems(items = []) {
  if (!supabase || !Array.isArray(items) || items.length === 0) return;

  for (const item of items) {
    if (!item?.id) continue;
    const { data: prod, error: fetchErr } = await supabase
      .from("products")
      .select("id, stock, is_sold")
      .eq("id", item.id)
      .maybeSingle();

    if (fetchErr || !prod) continue;
    const currentStock = getAvailableStock(prod);
    const boughtQty = Math.max(1, Math.floor(Number(item.quantity) || 1));
    const nextStock = Math.max(0, currentStock - boughtQty);

    const { error: updErr } = await supabase
      .from("products")
      .update({
        stock: nextStock,
        is_sold: nextStock === 0,
      })
      .eq("id", item.id);

    if (updErr) {
      console.warn(`⚠️ Не вдалося оновити stock для товару #${item.id}:`, updErr.message);
    }
  }
}

async function markOrderPaidInSupabase(orderRef, session) {
  if (!supabase || !orderRef) return { alreadyPaid: false };

  const { data: existing, error: fetchErr } = await supabase
    .from("orders")
    .select("order_ref, status, items, type")
    .eq("order_ref", orderRef)
    .maybeSingle();

  if (fetchErr) {
    if (isMissingTableError(fetchErr)) {
      console.warn("⚠️ Таблиця `orders` не знайдена в Supabase.");
      return { alreadyPaid: false, tableMissing: true };
    }
    console.warn("⚠️ Помилка читання замовлення з Supabase:", fetchErr.message);
  }

  if (existing && existing.status === "paid_stripe") {
    return { alreadyPaid: true };
  }

  const updatePayload = {
    status: "paid_stripe",
    stripe_session_id: session.id,
    paid_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  if (existing) {
    await supabase.from("orders").update(updatePayload).eq("order_ref", orderRef);
  } else {
    const amountTotal =
      typeof session.amount_total === "number"
        ? roundCurrency(session.amount_total / 100)
        : 0;
    await syncOrderToSupabase({
      order_ref: orderRef,
      customer_name:
        session.metadata?.customer_name || session.customer_details?.name || "Клієнт",
      email: session.customer_details?.email || session.customer_email || "",
      phone: session.metadata?.phone || session.customer_details?.phone || "",
      delivery_method: session.metadata?.delivery_method || "Stripe Checkout",
      payment_method: "stripe",
      total_amount: amountTotal,
      currency: (session.currency || "cad").toUpperCase(),
      isRental: session.metadata?.is_rental === "true",
      type: session.metadata?.is_rental === "true" ? "rental" : "purchase",
      ...updatePayload,
    });
  }

  const isRental =
    existing?.type === "rental" || session.metadata?.is_rental === "true";

  if (!isRental) {
    let itemsToDecrement = Array.isArray(existing?.items) ? existing.items : [];
    if (itemsToDecrement.length === 0 && session.metadata?.item_ids) {
      try {
        itemsToDecrement = JSON.parse(session.metadata.item_ids);
      } catch (_) {}
    }
    await decrementStockForItems(itemsToDecrement);
  }

  return { alreadyPaid: false };
}

// =============================================================================
// STRIPE WEBHOOK (Raw body MUST come before express.json)
// =============================================================================
const sentPaidWebhookRefs = new Set();

app.post(
  "/api/stripe-webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
    const signature = req.headers["stripe-signature"];

    if (!stripe) {
      return res.status(503).json({ error: "Stripe is not configured" });
    }
    if (!webhookSecret || !signature) {
      return res
        .status(400)
        .json({ error: "Missing webhook secret or stripe-signature header" });
    }

    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch (err) {
      console.error("❌ Stripe webhook signature error:", err.message);
      return res
        .status(400)
        .json({ error: `Webhook signature failed: ${err.message}` });
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      const orderRef =
        session.client_reference_id || session.metadata?.order_ref || session.id;

      let dbAlreadyPaid = false;
      try {
        const syncRes = await markOrderPaidInSupabase(orderRef, session);
        dbAlreadyPaid = Boolean(syncRes?.alreadyPaid);
      } catch (dbErr) {
        console.error("❌ Помилка оновлення замовлення в Supabase:", dbErr.message);
      }

      if (!dbAlreadyPaid && !sentPaidWebhookRefs.has(orderRef)) {
        sentPaidWebhookRefs.add(orderRef);

        const amountTotal =
          typeof session.amount_total === "number"
            ? Number((session.amount_total / 100).toFixed(2))
            : 0;

        const paidPayload = {
          order_ref: orderRef,
          customer_name:
            session.metadata?.customer_name ||
            session.customer_details?.name ||
            "Клієнт",
          email:
            session.customer_details?.email || session.customer_email || "",
          phone:
            session.metadata?.phone || session.customer_details?.phone || "",
          delivery_method:
            session.metadata?.delivery_method || "Stripe Checkout",
          payment_method: "stripe",
          status: "paid_stripe",
          stage: "pay",
          total_amount: amountTotal,
          currency: (session.currency || "cad").toUpperCase(),
          isRental: session.metadata?.is_rental === "true",
          type: session.metadata?.is_rental === "true" ? "rental" : "purchase",
        };

        try {
          await sendOrderEmail({
            to: payEmail,
            subject: `[Monroe Archive] 💳 (Pay) Оплату підтверджено: #${orderRef} (CA$${amountTotal.toFixed(2)})`,
            html: renderEmailHtml(paidPayload),
            text: renderEmailText(paidPayload),
          });
          console.log(
            `✅ Webhook надіслав лист оплати на ${payEmail} для #${orderRef}`
          );
        } catch (err) {
          sentPaidWebhookRefs.delete(orderRef);
          console.error("❌ Помилка відправки листа з webhook:", err.message);
          return res
            .status(500)
            .json({ error: "Failed to send paid notification email" });
        }
      }
    }

    return res.status(200).json({ received: true });
  }
);

// =============================================================================
// SECURITY HEADERS, RATE LIMITING & STATIC PAGES
// =============================================================================
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later." },
});

const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many email notifications, please try again later." },
});

app.use("/api/", apiLimiter);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

const pageRoutes = [
  ["/", "index.html"],
  ["/shop", "shop.html"],
  ["/product", "product.html"],
  ["/rental", "rental.html"],
  ["/styling", "styling.html"],
  ["/about", "about.html"],
  ["/checkout", "checkout.html"],
  ["/privacy", "privacy.html"],
  ["/terms", "terms.html"],
  ["/shipping-returns", "shipping-returns.html"],
  ["/rental-agreement", "rental-agreement.html"],
];

for (const [route, fileName] of pageRoutes) {
  app.get(route, (req, res) => {
    res.sendFile(path.join(__dirname, "public", fileName));
  });
}

// Healthcheck / quick check
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    stripeConfigured: Boolean(stripe),
    brevoConfigured: Boolean(brevoApiKey),
    supabaseConfigured: Boolean(supabase),
  });
});

// =============================================================================
// INVENTORY & RENTAL AVAILABILITY API
// =============================================================================
app.post("/api/check-availability", async (req, res) => {
  try {
    const result = await validateAndPriceOrder(req.body || {});
    if (!result.ok) {
      return res.status(result.status).json({ available: false, error: result.error });
    }
    return res.json({
      available: true,
      subtotal: result.subtotal,
      shippingFee: result.shippingFee,
      tax: result.tax,
      grandTotal: result.grandTotal,
    });
  } catch (err) {
    console.error("❌ Availability check error:", err.message);
    return res.status(500).json({ available: false, error: "Could not verify availability." });
  }
});

// =============================================================================
// CANADA POST API (Post Office Locator & Shipping Rates)
// =============================================================================
app.get("/api/canada-post/post-offices", async (req, res) => {
  try {
    const city = req.query.city || "";
    const postalCode = req.query.postalCode || "";
    const max = Number(req.query.max) || 12;
    const result = await findPostOffices({ city, postalCode, max });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message || "Could not find post offices." });
  }
});

app.post("/api/canada-post/rates", async (req, res) => {
  try {
    const { postalCode, weightKg, serviceCode } = req.body || {};
    const result = await getShippingRates({
      destinationPostal: postalCode,
      weightKg,
      serviceCode,
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message || "Could not calculate shipping rates." });
  }
});

// =============================================================================
// ORDERS API (Server-side validation + Supabase persistence + Stock decrement)
// =============================================================================
app.post("/api/orders", async (req, res) => {
  try {
    const body = req.body || {};
    const pricingResult = await validateAndPriceOrder({
      items: body.items,
      isRental: Boolean(body.isRental),
      rentalStartDate: body.rental_details?.startDate,
      rentalEndDate: body.rental_details?.endDate,
      delivery_method: body.delivery_method,
      province: body.province,
      postal_code: body.postal_code,
      order_ref: body.order_ref,
    });

    if (!pricingResult.ok) {
      return res.status(pricingResult.status).json({ error: pricingResult.error });
    }

    const paymentMethod = String(body.payment_method || "stripe").trim();
    const isCod = paymentMethod === "cash_on_delivery" || paymentMethod === "cod";
    const orderRef = String(body.order_ref || `MCS-CA-${Date.now()}`).slice(0, 64);

    const isCanadaPost = String(body.delivery_method || "").startsWith("canada_post_");
    const serviceCode = body.delivery_method === "canada_post_xpresspost" || body.delivery_method === "canada_post_returnable"
      ? "DOM.XP"
      : "DOM.EP";
    const shipment = isCanadaPost
      ? createShipment({
          orderRef,
          officeId: body.canada_post_office_id || null,
          serviceCode,
        })
      : null;

    const officeName = body.canada_post_office_name ? String(body.canada_post_office_name).slice(0, 160) : null;
    const rawAddress = body.branch_or_address ? String(body.branch_or_address).slice(0, 300) : "";
    const resolvedBranchOrAddress = officeName && !rawAddress.includes(officeName)
      ? `${officeName}${rawAddress ? ` (${rawAddress})` : ""}`.slice(0, 300)
      : (rawAddress || null);

    const rawNotes = body.notes ? String(body.notes) : "";
    const trackingNote = shipment ? `[Canada Post Tracking: ${shipment.trackingNumber}]` : "";
    const resolvedNotes = [rawNotes, trackingNote].filter(Boolean).join(" | ").slice(0, 1000) || null;

    const orderRecord = {
      order_ref: orderRef,
      customer_name: body.customer_name ? String(body.customer_name).slice(0, 120) : null,
      phone: body.phone ? String(body.phone).slice(0, 30) : null,
      email: body.email ? String(body.email).slice(0, 160) : null,
      social_handle: body.social_handle ? String(body.social_handle).slice(0, 100) : null,
      delivery_method: body.delivery_method || null,
      shipping_fee: pricingResult.shippingFee,
      tax_amount: pricingResult.tax.amount,
      tax_label: pricingResult.tax.label,
      province: pricingResult.tax.province,
      city: body.city ? String(body.city).slice(0, 100) : null,
      branch_or_address: resolvedBranchOrAddress,
      canada_post_office_id: body.canada_post_office_id ? String(body.canada_post_office_id).slice(0, 64) : null,
      canada_post_office_name: officeName,
      tracking_number: shipment ? shipment.trackingNumber : null,
      tracking_url: shipment ? shipment.trackingUrl : null,
      payment_method: paymentMethod,
      notes: resolvedNotes,
      items: pricingResult.verifiedItems,
      subtotal_amount: pricingResult.subtotal,
      total_amount: pricingResult.grandTotal,
      currency: "CAD",
      status: isCod ? "confirmed_cod" : "pending_payment",
      isRental: Boolean(body.isRental),
      type: body.isRental ? "rental" : "purchase",
      rental_details: body.rental_details || null,
    };

    const syncRes = await syncOrderToSupabase(orderRecord);

    if (isCod && !body.isRental) {
      await decrementStockForItems(pricingResult.verifiedItems);
    }

    return res.status(201).json({
      status: "OK",
      synced: !syncRes?.skipped,
      order: orderRecord,
    });
  } catch (err) {
    console.error("❌ Order creation error:", err.message);
    return res.status(500).json({ error: err.message || "Failed to create order." });
  }
});

// =============================================================================
// STRIPE CHECKOUT SESSION API (Server-verified CAD pricing, shipping & taxes)
// =============================================================================
app.post("/api/create-checkout-session", async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({
        error:
          "Stripe is not configured yet. Please add a valid STRIPE_SECRET_KEY to environment variables.",
      });
    }

    const {
      items,
      customer_email,
      order_ref,
      success_url,
      cancel_url,
      isRental,
      rentalStartDate,
      rentalEndDate,
      delivery_method,
      province,
      postal_code,
      metadata = {},
    } = req.body || {};

    const pricingResult = await validateAndPriceOrder({
      items,
      isRental: Boolean(isRental),
      rentalStartDate,
      rentalEndDate,
      delivery_method,
      province,
      postal_code,
      order_ref,
    });

    if (!pricingResult.ok) {
      return res.status(pricingResult.status).json({ error: pricingResult.error });
    }

    const line_items = pricingResult.verifiedItems.map((item) => ({
      price_data: {
        currency: "cad",
        product_data: {
          name: `${item.brand ? `${item.brand} — ` : ""}${item.title || "Archival piece"}`,
          images: item.image && /^https?:\/\//i.test(item.image) ? [item.image] : [],
        },
        unit_amount: Math.max(50, Math.round(item.price * 100)),
      },
      quantity: item.quantity,
    }));

    if (pricingResult.shippingFee > 0) {
      line_items.push({
        price_data: {
          currency: "cad",
          product_data: {
            name: `Shipping (${delivery_method || "Courier"})`,
          },
          unit_amount: Math.round(pricingResult.shippingFee * 100),
        },
        quantity: 1,
      });
    }

    if (pricingResult.tax.amount > 0) {
      line_items.push({
        price_data: {
          currency: "cad",
          product_data: {
            name: `Canadian Sales Tax — ${pricingResult.tax.province} ${pricingResult.tax.label}`,
          },
          unit_amount: Math.round(pricingResult.tax.amount * 100),
        },
        quantity: 1,
      });
    }

    const forwardedProto = req.headers["x-forwarded-proto"];
    const protocol = Array.isArray(forwardedProto)
      ? forwardedProto[0]
      : (forwardedProto || req.protocol || "https").split(",")[0].trim();
    const host = req.get("host") || `localhost:${port}`;
    const defaultBaseUrl = `${protocol}://${host}`;

    const safeSuccessUrl =
      typeof success_url === "string" && /^https?:\/\//i.test(success_url)
        ? success_url
        : `${defaultBaseUrl}/checkout.html?stripe_status=success&ref=${encodeURIComponent(order_ref || "")}`;

    const safeCancelUrl =
      typeof cancel_url === "string" && /^https?:\/\//i.test(cancel_url)
        ? cancel_url
        : `${defaultBaseUrl}/checkout.html?stripe_status=cancelled&ref=${encodeURIComponent(order_ref || "")}`;

    const compactItems = pricingResult.verifiedItems.map((i) => ({
      id: i.id,
      quantity: i.quantity,
    }));

    const session = await stripe.checkout.sessions.create({
      allowed_payment_method_types: ["card"],
      line_items,
      mode: "payment",
      customer_email: customer_email || undefined,
      client_reference_id: order_ref,
      metadata: {
        order_ref: String(order_ref || ""),
        customer_name: String(metadata.customer_name || "").slice(0, 120),
        phone: String(metadata.phone || "").slice(0, 30),
        is_rental: String(Boolean(isRental)),
        delivery_method: String(delivery_method || ""),
        province: pricingResult.tax.province,
        rental_start_date: String(rentalStartDate || ""),
        rental_end_date: String(rentalEndDate || ""),
        item_ids: JSON.stringify(compactItems).slice(0, 450),
      },
      billing_address_collection: "auto",
      shipping_address_collection: {
        allowed_countries: ["CA", "US", "GB", "UA", "FR", "DE", "IT", "ES"],
      },
      success_url: safeSuccessUrl,
      cancel_url: safeCancelUrl,
    });

    return res.json({ url: session.url, id: session.id });
  } catch (err) {
    console.error("❌ Stripe Session Error:", err);
    return res.status(500).json({
      error: err.message || "Failed to create Stripe Checkout session",
    });
  }
});

app.get("/api/stripe-config", (req, res) => {
  res.json({
    configured: Boolean(stripe),
    publishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim() || null,
  });
});

// =============================================================================
// ORDER NOTIFICATIONS (Brevo API — rate limited)
// =============================================================================
async function handleSendOrderEmail(orderData, res, explicitStage = "") {
  try {
    const stage = normalizeStage({
      stage: explicitStage || orderData.stage || orderData.action || orderData.event,
    });
    const recipientEmail = resolveRecipientEmail({ stage });
    const stageLabel =
      stage === "checkout"
        ? "Proceed to checkout"
        : stage === "pay"
          ? "Pay"
          : "Order";

    const isRental = Boolean(
      orderData.isRental ||
      orderData.type === "rental" ||
      orderData.rental_details
    );
    const orderRef = orderData.order_ref || orderData.orderRef || orderData.ref || "MCS-CA";
    const customer = orderData.customer_name || orderData.name || "Клієнт";
    const totalAmount = orderData.total_amount ?? orderData.totalAmount ?? "";
    const totalFormatted =
      totalAmount !== "" && !Number.isNaN(Number(totalAmount))
        ? ` (CA$${Number(totalAmount).toFixed(2)})`
        : "";

    const subject = isRental
      ? `[Monroe Archive] 📅 (${stageLabel}) Новий запит на ОРЕНДУ: #${orderRef}${totalFormatted} — ${customer}`
      : `[Monroe Archive] 🛍️ (${stageLabel}) Нове замовлення: #${orderRef}${totalFormatted} — ${customer}`;

    const payloadForTemplate = {
      ...orderData,
      stage,
    };

    const htmlBody = renderEmailHtml(payloadForTemplate);
    const textBody = renderEmailText(payloadForTemplate);

    console.log(
      `📩 Відправка email [${stageLabel}] на ${recipientEmail} для замовлення #${orderRef} (${isRental ? "ОРЕНДА" : "КУПІВЛЯ"})...`
    );

    const info = await sendOrderEmail({
      to: recipientEmail,
      subject,
      html: htmlBody,
      text: textBody,
    });

    if (info?.skipped) {
      return res.status(200).json({
        status: "OK",
        skipped: true,
        stage,
        recipient: recipientEmail,
        message: "Email skipped because BREVO_API_KEY is not configured",
      });
    }

    console.log("✅ Email успішно надіслано через Brevo! Message ID:", info?.messageId || "");
    return res.status(200).json({
      status: "OK",
      stage,
      recipient: recipientEmail,
      message: "Order notification email successfully sent",
      messageId: info?.messageId || null,
    });
  } catch (error) {
    console.error("❌ Помилка при відправці email:", error.message);
    return res.status(500).json({
      status: "ERROR",
      message: error.message,
    });
  }
}

app.post("/api/send-order-email", emailLimiter, async (req, res) => {
  const body = req.body || {};
  const orderData = body.order && typeof body.order === "object" ? body.order : body;
  if (!orderData || typeof orderData !== "object") {
    return res.status(400).json({ error: "No order payload provided" });
  }
  const explicitStage = body.stage || body.action || body.event || "";
  return handleSendOrderEmail(orderData, res, explicitStage);
});

app.post("/send", emailLimiter, async (req, res) => {
  console.log("📩 Запит /send отримано");
  const payload = req.body || {};
  const explicitStage = payload.stage || payload.action || payload.event || "";

  if (payload.order || (payload.customer_name && payload.items)) {
    return handleSendOrderEmail(payload.order || payload, res, explicitStage);
  }

  const recipientEmail = resolveRecipientEmail(payload);
  const message = payload.message || "Повідомлення від Monroe Closet Studio";

  try {
    const info = await sendOrderEmail({
      to: recipientEmail,
      subject: "Monroe Closet Studio — Нове повідомлення",
      html: renderEmailHtml(message),
      text: renderEmailText(message),
    });

    console.log("✅ Brevo response:", info?.messageId || "OK");
    return res.status(200).json({
      status: "OK",
      recipient: recipientEmail,
      message: info?.skipped ? "Email skipped (no BREVO_API_KEY)" : "Email sent via Brevo",
      messageId: info?.messageId || null,
    });
  } catch (error) {
    console.error("❌ Помилка:", error.message);
    return res.status(500).json({
      status: "ERROR",
      message: error.message,
    });
  }
});

// =============================================================================
// 404 HANDLER & GLOBAL ERROR HANDLER
// =============================================================================
app.use("/api", (req, res) => {
  res.status(404).json({ error: "API endpoint not found" });
});

app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, "public", "404.html"));
});

app.use((err, req, res, next) => {
  console.error("❌ Unhandled Express error:", err);
  if (res.headersSent) {
    return next(err);
  }
  return res.status(500).json({
    error: "Internal Server Error",
    message: err.message || "Unexpected server error",
  });
});

// =============================================================================
// START SERVER (only when run directly, so tests can import app cleanly)
// =============================================================================
if (require.main === module) {
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Server is running on port ${port}`);
  });

  server.on("error", (error) => {
    console.error("❌ Server listen error:", error);
    process.exit(1);
  });
}

module.exports = app;
