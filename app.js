require("dotenv").config();
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { createClient } = require("@supabase/supabase-js");
const emailTemplate = require("./email");
const paidEmailTemplate = require("./emailPay");
const {
  roundCurrency,
  RENTAL_BUFFER_DAYS,
  calculateRentalPrice,
} = require("./lib/pricing");
const {
  getConfig: getCanadaPostConfig,
  normalizePostalCode,
  formatPostalCode,
  calculateParcelSpecs,
  findPostOffices,
  getShippingRates,
  findAddressSuggestions,
  retrieveAddressDetails,
} = require("./lib/canadaPost");
const {
  isMissingTableError,
  isMissingColumnError,
  generateOrderRef,
  fetchProductsByIds,
  getBookedRentalRanges,
  normalizeFulfillmentMethod,
  validateAndPriceOrder,
  syncOrderToSupabase,
  decrementStockForItems,
  finalizePaidOrderFromPaymentIntent,
  sanitizeOrderForCustomer,
  dispatchOrderShipment,
  fetchTrackingForOrder,
} = require("./lib/orders");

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

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

function renderCustomerEmailHtml(payload) {
  if (
    isPayStage(payload) &&
    paidEmailTemplate &&
    typeof paidEmailTemplate.renderCustomerPaidEmailHtml === "function"
  ) {
    return paidEmailTemplate.renderCustomerPaidEmailHtml(payload);
  }
  if (emailTemplate && typeof emailTemplate.renderCustomerOrderEmail === "function") {
    return emailTemplate.renderCustomerOrderEmail(payload);
  }
  return renderEmailHtml(payload);
}

function renderCustomerEmailText(payload) {
  if (
    isPayStage(payload) &&
    paidEmailTemplate &&
    typeof paidEmailTemplate.renderCustomerPaidEmailText === "function"
  ) {
    return paidEmailTemplate.renderCustomerPaidEmailText(payload);
  }
  if (emailTemplate && typeof emailTemplate.generateCustomerOrderText === "function") {
    return emailTemplate.generateCustomerOrderText(payload);
  }
  return renderEmailText(payload);
}

function isValidCustomerEmail(customerEmail, adminRecipient) {
  const clean = String(customerEmail || "").trim();
  return Boolean(
    clean &&
      /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) &&
      (!adminRecipient || clean.toLowerCase() !== adminRecipient.toLowerCase())
  );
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

async function dispatchPaidNotificationEmail(order) {
  const orderRef = order?.order_ref || order?.order_number || "MCS-CA";
  const amountTotal = Number(order?.total_amount ?? 0);
  const paidPayload = {
    ...order,
    order_ref: orderRef,
    status: "paid_stripe",
    stage: "pay",
  };
  const adminHtml = renderEmailHtml(paidPayload);
  const adminText = renderEmailText(paidPayload);

  const ownerRes = await sendOrderEmail({
    to: payEmail,
    subject: `[Monroe Archive] 💳 (Pay) Оплату підтверджено: #${orderRef} (CA$${amountTotal.toFixed(2)})`,
    html: adminHtml,
    text: adminText,
  });

  const customerEmail = String(order?.email || "").trim();
  if (isValidCustomerEmail(customerEmail, payEmail)) {
    try {
      await sendOrderEmail({
        to: customerEmail,
        subject: `Monroe Closet Studio — Payment Confirmed (#${orderRef})`,
        html: renderCustomerEmailHtml(paidPayload),
        text: renderCustomerEmailText(paidPayload),
      });
    } catch (custErr) {
      console.warn("⚠️ Customer payment confirmation email failed:", custErr.message);
    }
  }

  return ownerRes;
}

// =============================================================================
// STRIPE WEBHOOK (Raw body MUST come before express.json)
// =============================================================================
const sentPaidWebhookRefs = new Set();
const processedWebhookEventIds = new Set();

async function isWebhookEventAlreadyProcessed(eventId) {
  if (processedWebhookEventIds.has(eventId)) return true;
  if (!supabase || !eventId) return false;

  const { data, error } = await supabase
    .from("stripe_webhook_events")
    .select("event_id")
    .eq("event_id", eventId)
    .maybeSingle();

  if (error) {
    if (!isMissingTableError(error)) {
      console.warn("⚠️ Webhook idempotency lookup warning:", error.message);
    }
    return false;
  }
  return Boolean(data);
}

async function recordWebhookEventProcessed(event, paymentIntentId = null, orderRef = null) {
  processedWebhookEventIds.add(event.id);
  if (!supabase) return;
  const { error } = await supabase.from("stripe_webhook_events").upsert(
    [
      {
        event_id: event.id,
        event_type: event.type,
        payment_intent_id: paymentIntentId,
        order_ref: orderRef,
      },
    ],
    { onConflict: "event_id" }
  );
  if (error && !isMissingTableError(error)) {
    console.warn("⚠️ Could not log webhook event:", error.message);
  }
}

async function markLegacySessionPaid(orderRef, session) {
  if (!supabase || !orderRef) return { alreadyPaid: false };
  const { data: existing, error: fetchErr } = await supabase
    .from("orders")
    .select("order_ref, status, items, type")
    .eq("order_ref", orderRef)
    .maybeSingle();

  if (fetchErr && !isMissingTableError(fetchErr)) {
    console.warn("⚠️ Помилка читання замовлення з Supabase:", fetchErr.message);
  }
  if (existing && existing.status === "paid_stripe") {
    return { alreadyPaid: true };
  }

  const updatePayload = {
    status: "paid_stripe",
    payment_status: "paid",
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
    await syncOrderToSupabase(supabase, {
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
    await decrementStockForItems(supabase, itemsToDecrement);
  }
  return { alreadyPaid: false };
}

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

    if (await isWebhookEventAlreadyProcessed(event.id)) {
      return res.status(200).json({ received: true, duplicate: true });
    }

    try {
      if (event.type === "payment_intent.succeeded") {
        const paymentIntent = event.data.object;
        const result = await finalizePaidOrderFromPaymentIntent(
          supabase,
          paymentIntent,
          {
            sendPaidEmailFn: dispatchPaidNotificationEmail,
            sentPaidRefs: sentPaidWebhookRefs,
          }
        );
        await recordWebhookEventProcessed(
          event,
          paymentIntent.id,
          result?.order?.order_ref || paymentIntent.metadata?.order_ref || null
        );
      } else if (
        event.type === "payment_intent.payment_failed" ||
        event.type === "payment_intent.canceled"
      ) {
        const paymentIntent = event.data.object;
        const nextStatus =
          event.type === "payment_intent.canceled" ? "cancelled" : "payment_failed";
        const nextPayStatus =
          event.type === "payment_intent.canceled" ? "cancelled" : "failed";

        if (supabase) {
          const { error: failUpdErr } = await supabase
            .from("orders")
            .update({
              status: nextStatus,
              payment_status: nextPayStatus,
              updated_at: new Date().toISOString(),
            })
            .eq("stripe_payment_intent_id", paymentIntent.id)
            .neq("status", "paid_stripe");

          if (failUpdErr && isMissingColumnError(failUpdErr)) {
            await supabase
              .from("orders")
              .update({
                status: nextStatus,
                updated_at: new Date().toISOString(),
              })
              .eq("order_ref", paymentIntent.metadata?.order_ref || "");
          }

          try {
            const { data: failedOrder } = await supabase
              .from("orders")
              .select("*")
              .or(`stripe_payment_intent_id.eq.${paymentIntent.id},order_ref.eq.${paymentIntent.metadata?.order_ref || ""}`)
              .limit(1)
              .maybeSingle();

            const adminPayload = {
              ...(failedOrder || {
                order_ref: paymentIntent.metadata?.order_ref || paymentIntent.id,
                customer_name: paymentIntent.metadata?.customer_name || "Клієнт",
                email: paymentIntent.receipt_email || paymentIntent.metadata?.email || "",
                phone: paymentIntent.metadata?.phone || "",
                total_amount: typeof paymentIntent.amount === "number" ? Number((paymentIntent.amount / 100).toFixed(2)) : 0,
                payment_method: "stripe",
                isRental: paymentIntent.metadata?.is_rental === "true",
              }),
              status: nextStatus,
              payment_status: nextPayStatus,
              stripe_payment_intent_id: paymentIntent.id,
              failure_reason:
                paymentIntent.last_payment_error?.message ||
                (event.type === "payment_intent.canceled" ? "PaymentIntent canceled" : "Payment failed"),
              adminEventTitle:
                event.type === "payment_intent.canceled"
                  ? "Оплату скасовано (Stripe Canceled)"
                  : "Помилка оплати Stripe (Payment Failed)",
            };

            await sendOrderEmail({
              to: payEmail,
              subject: `[Monroe Archive] ⚠️ ${event.type === "payment_intent.canceled" ? "Скасовано оплату" : "Помилка оплати"}: #${adminPayload.order_ref}`,
              html: renderEmailHtml(adminPayload),
              text: renderEmailText(adminPayload),
            });
          } catch (failEmailErr) {
            console.warn("⚠️ Admin payment failure email failed:", failEmailErr.message);
          }
        }
        await recordWebhookEventProcessed(
          event,
          paymentIntent.id,
          paymentIntent.metadata?.order_ref || null
        );
      } else if (event.type === "checkout.session.completed") {
        const session = event.data.object;
        const orderRef =
          session.client_reference_id || session.metadata?.order_ref || session.id;
        const syncRes = await markLegacySessionPaid(orderRef, session);
        if (!syncRes?.alreadyPaid && !sentPaidWebhookRefs.has(orderRef)) {
          sentPaidWebhookRefs.add(orderRef);
          const amountTotal =
            typeof session.amount_total === "number"
              ? Number((session.amount_total / 100).toFixed(2))
              : 0;
          const legacyPaidPayload = {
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
          await sendOrderEmail({
            to: payEmail,
            subject: `[Monroe Archive] 💳 (Pay) Оплату підтверджено: #${orderRef} (CA$${amountTotal.toFixed(2)})`,
            html: renderEmailHtml(legacyPaidPayload),
            text: renderEmailText(legacyPaidPayload),
          });
          if (isValidCustomerEmail(legacyPaidPayload.email, payEmail)) {
            try {
              await sendOrderEmail({
                to: legacyPaidPayload.email,
                subject: `Monroe Closet Studio — Payment Confirmed (#${orderRef})`,
                html: renderCustomerEmailHtml(legacyPaidPayload),
                text: renderCustomerEmailText(legacyPaidPayload),
              });
            } catch (custErr) {
              console.warn("⚠️ Legacy customer payment email failed:", custErr.message);
            }
          }
        }
        await recordWebhookEventProcessed(event, null, orderRef);
      }
    } catch (procErr) {
      console.error("❌ Stripe webhook processing error:", procErr.message);
      return res.status(500).json({ error: "Webhook processing failed" });
    }

    return res.status(200).json({ received: true });
  }
);

// =============================================================================
// SECURITY HEADERS, RATE LIMITING & STATIC PAGES
// =============================================================================
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 240,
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
  const cpCfg = getCanadaPostConfig();
  res.json({
    status: "ok",
    stripeConfigured: Boolean(stripe),
    brevoConfigured: Boolean(brevoApiKey),
    supabaseConfigured: Boolean(supabase),
    canadaPostConfigured: cpCfg.hasCredentials,
    addressCompleteConfigured: cpCfg.hasAddressComplete,
  });
});

// =============================================================================
// CHECKOUT CONFIGURATION & AUTHORITATIVE PRICING ENDPOINTS
// =============================================================================
app.get("/api/stripe-config", (req, res) => {
  res.json({
    configured: Boolean(stripe),
    publishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim() || null,
  });
});

app.get("/api/checkout/config", (req, res) => {
  const cpCfg = getCanadaPostConfig();
  res.json({
    stripeConfigured: Boolean(stripe),
    publishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim() || null,
    canadaPostConfigured: cpCfg.hasCredentials,
    addressCompleteConfigured: cpCfg.hasAddressComplete,
    showroom: cpCfg.showroom,
    parcelDefaults: cpCfg.parcelDefaults,
  });
});

app.post("/api/checkout/calculate", async (req, res) => {
  try {
    const body = req.body || {};
    const fulfillment = normalizeFulfillmentMethod(body);
    const hasPostal = Boolean(
      normalizePostalCode(
        body.postal_code ||
          body.shipping_address?.postalCode ||
          body.shipping_address?.postal_code
      )
    );

    const result = await validateAndPriceOrder(supabase, body, {
      requireShippingRate: fulfillment === "delivery" && hasPostal,
    });

    if (!result.ok) {
      return res.status(result.status).json({
        ok: false,
        code: result.code || "VALIDATION_ERROR",
        error: result.error,
      });
    }

    return res.json({
      ok: true,
      fulfillmentMethod: result.fulfillmentMethod,
      subtotal: result.subtotal,
      shippingFee: result.shippingFee,
      shippingServiceCode: result.shippingServiceCode,
      shippingServiceName: result.shippingServiceName,
      estimatedDelivery: result.estimatedDelivery,
      availableRates: result.availableRates,
      tax: result.tax,
      grandTotal: result.grandTotal,
      parcel: result.parcel,
    });
  } catch (err) {
    console.error("❌ Checkout calculate error:", err.message);
    return res.status(500).json({
      ok: false,
      error: "Could not calculate checkout totals.",
    });
  }
});

// =============================================================================
// INVENTORY & RENTAL AVAILABILITY API
// =============================================================================
app.post("/api/check-availability", async (req, res) => {
  try {
    const result = await validateAndPriceOrder(supabase, req.body || {}, {
      requireShippingRate: false,
    });
    if (!result.ok) {
      return res
        .status(result.status)
        .json({ available: false, error: result.error });
    }
    return res.json({
      available: true,
      subtotal: result.subtotal,
      shippingFee: result.shippingFee,
      tax: result.tax,
      grandTotal: result.grandTotal,
      rentalPricing: result.rentalPricing || null,
    });
  } catch (err) {
    console.error("❌ Availability check error:", err.message);
    return res
      .status(500)
      .json({ available: false, error: "Could not verify availability." });
  }
});

app.get("/api/rental-availability/:productId", async (req, res) => {
  try {
    const productId = String(req.params.productId || "").trim();
    if (!productId) {
      return res.status(400).json({ ok: false, error: "Missing productId." });
    }
    const productsMap = await fetchProductsByIds(supabase, [productId]);
    const product = productsMap.get(productId);
    if (!product || product.is_active === false) {
      return res.status(404).json({ ok: false, error: "Product not found." });
    }

    const { ranges } = await getBookedRentalRanges(supabase, productId);
    const samplePricing = calculateRentalPrice(product, 3);
    const inStock =
      product.is_sold !== true &&
      (product.stock === undefined || product.stock === null || Number(product.stock) > 0);

    return res.json({
      ok: true,
      productId,
      rentable: Boolean(product.rental_available),
      inStock,
      bufferDays: RENTAL_BUFFER_DAYS,
      minDays: Math.max(1, Number(product.min_rental_days) || 1),
      pricing: {
        basePrice: samplePricing.basePrice,
        dailyExtraRate: samplePricing.dailyExtraRate,
        securityDeposit: samplePricing.securityDeposit,
      },
      bookedRanges: ranges,
    });
  } catch (err) {
    console.error("❌ Rental availability lookup error:", err.message);
    return res.status(500).json({ ok: false, error: "Could not load rental availability." });
  }
});

// =============================================================================
// CANADA POST API (Rating, Post Office Locator) & ADDRESS AUTOCOMPLETE
// =============================================================================
app.get("/api/canada-post/post-offices", async (req, res) => {
  try {
    const postalCode = req.query.postalCode || "";
    const max = Number(req.query.max) || 12;
    const result = await findPostOffices({ postalCode, max });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      ok: false,
      code: err.code || "CANADA_POST_ERROR",
      error: err.message || "Could not find post offices.",
    });
  }
});

app.post("/api/canada-post/rates", async (req, res) => {
  try {
    const { postalCode, weightKg, serviceCode, items } = req.body || {};
    let parcelWeight = weightKg;
    let parcelDimensions = null;

    if (Array.isArray(items) && items.length > 0 && supabase) {
      const ids = items.map((i) => i && i.id).filter(Boolean);
      const productsMap = await fetchProductsByIds(supabase, ids);
      const parcel = calculateParcelSpecs(items, productsMap);
      parcelWeight = parcel.weightKg;
      parcelDimensions = parcel.dimensions;
    }

    const result = await getShippingRates({
      destinationPostal: postalCode,
      weightKg: parcelWeight,
      dimensions: parcelDimensions,
      serviceCode,
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      ok: false,
      code: err.code || "CANADA_POST_ERROR",
      error: err.message || "Could not calculate shipping rates.",
    });
  }
});

app.get("/api/address-autocomplete/find", async (req, res) => {
  try {
    const searchTerm = req.query.q || req.query.searchTerm || "";
    const lastId = req.query.lastId || "";
    const result = await findAddressSuggestions({ searchTerm, lastId });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      ok: false,
      code: err.code || "ADDRESS_AUTOCOMPLETE_ERROR",
      error: err.message || "Address autocomplete unavailable.",
    });
  }
});

app.get("/api/address-autocomplete/retrieve", async (req, res) => {
  try {
    const id = req.query.id || "";
    const result = await retrieveAddressDetails({ id });
    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      ok: false,
      code: err.code || "ADDRESS_AUTOCOMPLETE_ERROR",
      error: err.message || "Could not retrieve address details.",
    });
  }
});

// =============================================================================
// HELPER: BUILD NORMALIZED ORDER RECORD FROM VALIDATED INPUT
// =============================================================================
function buildOrderRecord({ body, pricingResult, orderRef, paymentMethod, paymentStatus, orderStatus, legacyStatus, paymentIntentId = null }) {
  const cpCfg = getCanadaPostConfig();
  const fulfillment = pricingResult.fulfillmentMethod;
  const firstName = String(body.first_name || "").trim().slice(0, 80);
  const lastName = String(body.last_name || "").trim().slice(0, 80);
  const customerName =
    String(
      body.customer_name || [firstName, lastName].filter(Boolean).join(" ") || ""
    )
      .trim()
      .slice(0, 120) || null;

  const email = String(body.email || body.customer_email || "")
    .trim()
    .slice(0, 160);
  const phone = String(body.phone || body.customer_phone || "")
    .trim()
    .slice(0, 30);

  let shippingAddress = null;
  let branchOrAddress = null;
  let city = null;
  let postalCode = null;

  if (fulfillment === "pickup") {
    branchOrAddress = `${cpCfg.showroom.name} — ${cpCfg.showroom.address}, ${cpCfg.showroom.city}, ${cpCfg.showroom.province} ${cpCfg.showroom.postalCode}`;
    city = cpCfg.showroom.city;
    postalCode = cpCfg.showroom.postalCode;
    shippingAddress = {
      street: cpCfg.showroom.address,
      city: cpCfg.showroom.city,
      province: cpCfg.showroom.province,
      postalCode: cpCfg.showroom.postalCode,
      country: "CA",
      pickupLocation: cpCfg.showroom.name,
    };
  } else {
    const rawAddr = body.shipping_address || {};
    const street = String(rawAddr.street || body.address || "").trim().slice(0, 200);
    const unit = String(rawAddr.unit || body.unit || "").trim().slice(0, 60);
    city = String(rawAddr.city || body.city || "").trim().slice(0, 100);
    const rawPostal = String(rawAddr.postalCode || body.postal_code || "").trim();
    postalCode = formatPostalCode(rawPostal) || rawPostal.toUpperCase().slice(0, 16);

    shippingAddress = {
      street,
      unit: unit || null,
      city,
      province: pricingResult.tax.province,
      postalCode,
      country: "CA",
    };

    branchOrAddress = [
      street,
      unit,
      city,
      pricingResult.tax.province,
      postalCode,
      "Canada",
    ]
      .filter(Boolean)
      .join(", ")
      .slice(0, 300);
  }

  return {
    order_ref: orderRef,
    order_number: orderRef,
    first_name: firstName || null,
    last_name: lastName || null,
    customer_name: customerName,
    phone: phone || null,
    email: email || null,
    social_handle: body.social_handle
      ? String(body.social_handle).trim().slice(0, 100)
      : null,
    fulfillment_method: fulfillment,
    delivery_method:
      body.delivery_method ||
      (fulfillment === "pickup" ? "showroom_pickup" : "canada_post"),
    shipping_address: shippingAddress,
    shipping_service_code: pricingResult.shippingServiceCode,
    shipping_service_name: pricingResult.shippingServiceName,
    estimated_delivery: pricingResult.estimatedDelivery,
    shipping_fee: pricingResult.shippingFee,
    tax_amount: pricingResult.tax.amount,
    tax_label: pricingResult.tax.label,
    province: pricingResult.tax.province,
    city: city || null,
    postal_code: postalCode || null,
    branch_or_address: branchOrAddress || null,
    canada_post_office_id: body.canada_post_office_id
      ? String(body.canada_post_office_id).slice(0, 64)
      : null,
    canada_post_office_name: body.canada_post_office_name
      ? String(body.canada_post_office_name).slice(0, 160)
      : null,
    payment_method: paymentMethod,
    payment_status: paymentStatus,
    order_status: orderStatus,
    status: legacyStatus,
    stripe_payment_intent_id: paymentIntentId,
    notes: body.notes ? String(body.notes).trim().slice(0, 1000) : null,
    items: pricingResult.verifiedItems,
    subtotal_amount: pricingResult.subtotal,
    total_amount: pricingResult.grandTotal,
    currency: "CAD",
    isRental: Boolean(body.isRental),
    type: body.isRental ? "rental" : "purchase",
    rental_details: body.isRental
      ? {
          ...(body.rental_details || {}),
          startDate: body.rentalStartDate || body.rental_details?.startDate || null,
          endDate: body.rentalEndDate || body.rental_details?.endDate || null,
          securityDeposit:
            pricingResult.rentalPricing?.securityDeposit ??
            body.rental_details?.securityDeposit ??
            250,
          bufferDays: RENTAL_BUFFER_DAYS,
          depositStatus: body.rental_details?.depositStatus || "pending",
        }
      : body.rental_details || null,
    updated_at: new Date().toISOString(),
  };
}

// =============================================================================
// CUSTOM ON-SITE STRIPE PAYMENT INTENTS (No hosted redirect)
// =============================================================================
app.post("/api/create-payment-intent", async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({
        ok: false,
        error:
          "Stripe is not configured yet. Please add a valid STRIPE_SECRET_KEY to .env.",
      });
    }

    const body = req.body || {};
    const firstName = String(body.first_name || "").trim();
    const lastName = String(body.last_name || "").trim();
    const fullName = String(
      body.customer_name || [firstName, lastName].filter(Boolean).join(" ")
    ).trim();
    const email = String(body.email || body.customer_email || "").trim();
    const phone = String(body.phone || body.customer_phone || "").trim();

    if (!fullName || fullName.length < 2) {
      return res.status(400).json({
        ok: false,
        error: "Please enter your first and last name.",
      });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return res.status(400).json({
        ok: false,
        error: "Please enter a valid email address.",
      });
    }
    if (!phone || phone.replace(/\D/g, "").length < 10) {
      return res.status(400).json({
        ok: false,
        error: "Please enter a valid phone number.",
      });
    }

    const fulfillment = normalizeFulfillmentMethod(body);
    if (fulfillment === "delivery") {
      const addr = body.shipping_address || {};
      const street = String(addr.street || body.address || "").trim();
      const city = String(addr.city || body.city || "").trim();
      if (!street || street.length < 3 || !city || city.length < 2) {
        return res.status(400).json({
          ok: false,
          error: "Please enter your complete street address and city for delivery.",
        });
      }
    }

    const orderRef =
      String(body.order_ref || "").trim().slice(0, 64) ||
      generateOrderRef(Boolean(body.isRental));

    const pricingResult = await validateAndPriceOrder(
      supabase,
      {
        ...body,
        order_ref: orderRef,
      },
      { requireShippingRate: true }
    );

    if (!pricingResult.ok) {
      return res.status(pricingResult.status).json({
        ok: false,
        code: pricingResult.code,
        error: pricingResult.error,
      });
    }

    const amountCents = Math.round(pricingResult.grandTotal * 100);
    if (amountCents < 50) {
      return res.status(400).json({
        ok: false,
        error: "Order total must be at least CA$0.50.",
      });
    }

    const compactItems = pricingResult.verifiedItems.map((i) => ({
      id: i.id,
      title: i.title,
      price: i.price,
      quantity: i.quantity,
      selected_size: i.selected_size || null,
    }));

    const idempotencyKey =
      typeof body.idempotency_key === "string" && body.idempotency_key.trim()
        ? body.idempotency_key.trim().slice(0, 128)
        : `pi_${orderRef}_${amountCents}`;

    const paymentIntent = await stripe.paymentIntents.create(
      {
        amount: amountCents,
        currency: "cad",
        automatic_payment_methods: { enabled: true },
        receipt_email: email,
        description: `Monroe Closet Studio — ${orderRef}`,
        metadata: {
          order_ref: orderRef,
          customer_name: fullName.slice(0, 120),
          email: email.slice(0, 160),
          phone: phone.slice(0, 30),
          fulfillment_method: pricingResult.fulfillmentMethod,
          delivery_method: String(
            body.delivery_method || pricingResult.fulfillmentMethod
          ),
          shipping_service_code: String(
            pricingResult.shippingServiceCode || ""
          ),
          shipping_service_name: String(
            pricingResult.shippingServiceName || ""
          ).slice(0, 120),
          province: pricingResult.tax.province,
          is_rental: String(Boolean(body.isRental)),
          item_ids: JSON.stringify(compactItems).slice(0, 480),
        },
      },
      { idempotencyKey }
    );

    const orderRecord = buildOrderRecord({
      body: { ...body, customer_name: fullName, email, phone },
      pricingResult,
      orderRef,
      paymentMethod: "stripe",
      paymentStatus: "pending",
      orderStatus: "pending",
      legacyStatus: "pending_payment",
      paymentIntentId: paymentIntent.id,
    });

    await syncOrderToSupabase(supabase, orderRecord);

    // Notify admin immediately when a customer initiates Stripe checkout
    try {
      const checkoutPayload = {
        ...orderRecord,
        stage: "checkout",
        adminEventTitle: orderRecord.isRental
          ? "Клієнт почав оплату ОРЕНДИ (Stripe Checkout)"
          : "Клієнт почав оплату замовлення (Stripe Checkout)",
      };
      const totalFormatted = ` (CA$${Number(orderRecord.total_amount || 0).toFixed(2)})`;
      await sendOrderEmail({
        to: checkoutEmail,
        subject: `[Monroe Archive] ⏳ (Checkout) Нове замовлення очікує оплати: #${orderRef}${totalFormatted} — ${fullName}`,
        html: renderEmailHtml(checkoutPayload),
        text: renderEmailText(checkoutPayload),
      });
    } catch (checkoutEmailErr) {
      console.warn("⚠️ Admin checkout-started email failed:", checkoutEmailErr.message);
    }

    return res.json({
      ok: true,
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      orderRef,
      pricing: {
        subtotal: pricingResult.subtotal,
        shippingFee: pricingResult.shippingFee,
        shippingServiceCode: pricingResult.shippingServiceCode,
        shippingServiceName: pricingResult.shippingServiceName,
        estimatedDelivery: pricingResult.estimatedDelivery,
        tax: pricingResult.tax,
        grandTotal: pricingResult.grandTotal,
      },
    });
  } catch (err) {
    console.error("❌ Create PaymentIntent error:", err);
    return res.status(500).json({
      ok: false,
      error: err.message || "Could not initialize Stripe payment.",
    });
  }
});

app.post("/api/confirm-payment", async (req, res) => {
  try {
    if (!stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured.",
      });
    }

    const { payment_intent_id } = req.body || {};
    if (!payment_intent_id || typeof payment_intent_id !== "string") {
      return res.status(400).json({
        ok: false,
        error: "Missing payment_intent_id.",
      });
    }

    const paymentIntent = await stripe.paymentIntents.retrieve(
      payment_intent_id.trim()
    );

    if (paymentIntent.status === "processing") {
      return res.json({
        ok: true,
        pending: true,
        status: paymentIntent.status,
        orderRef: paymentIntent.metadata?.order_ref || null,
      });
    }

    if (paymentIntent.status !== "succeeded") {
      return res.status(400).json({
        ok: false,
        status: paymentIntent.status,
        error:
          paymentIntent.last_payment_error?.message ||
          "Payment has not been completed.",
      });
    }

    const result = await finalizePaidOrderFromPaymentIntent(
      supabase,
      paymentIntent,
      {
        sendPaidEmailFn: dispatchPaidNotificationEmail,
        sentPaidRefs: sentPaidWebhookRefs,
      }
    );

    return res.json({
      ok: true,
      alreadyPaid: result.alreadyPaid,
      order: sanitizeOrderForCustomer(result.order),
    });
  } catch (err) {
    console.error("❌ Confirm payment error:", err.message);
    return res.status(500).json({
      ok: false,
      error: err.message || "Could not verify payment status.",
    });
  }
});

// =============================================================================
// ORDERS API (Cash on Delivery & Rental Reservations — no premature shipment!)
// =============================================================================
app.post("/api/orders", async (req, res) => {
  try {
    const body = req.body || {};
    const paymentMethod = String(body.payment_method || "cash_on_delivery").trim();
    const isCod =
      paymentMethod === "cash_on_delivery" || paymentMethod === "cod";

    if (!isCod) {
      return res.status(400).json({
        error:
          "Only Cash on Delivery orders are accepted on this endpoint. Use /api/create-payment-intent for card payments.",
      });
    }

    const pricingResult = await validateAndPriceOrder(
      supabase,
      {
        ...body,
        rentalStartDate: body.rentalStartDate || body.rental_details?.startDate,
        rentalEndDate: body.rentalEndDate || body.rental_details?.endDate,
      },
      { requireShippingRate: true }
    );

    if (!pricingResult.ok) {
      return res.status(pricingResult.status).json({ error: pricingResult.error });
    }

    const orderRef = String(
      body.order_ref || generateOrderRef(Boolean(body.isRental))
    ).slice(0, 64);

    const orderRecord = buildOrderRecord({
      body,
      pricingResult,
      orderRef,
      paymentMethod,
      paymentStatus: "cod_pending",
      orderStatus:
        pricingResult.fulfillmentMethod === "pickup"
          ? "ready_for_pickup"
          : "confirmed",
      legacyStatus: "confirmed_cod",
    });

    const syncRes = await syncOrderToSupabase(supabase, orderRecord);

    if (!body.isRental) {
      await decrementStockForItems(supabase, pricingResult.verifiedItems);
    }

    // Server-side order notification email (do not rely on client browser)
    try {
      const emailPayload = { ...orderRecord, stage: "checkout" };
      const adminHtml = renderEmailHtml(emailPayload);
      const adminText = renderEmailText(emailPayload);
      const customerName = orderRecord.customer_name || "Клієнт";
      const totalFormatted = ` (CA$${Number(orderRecord.total_amount || 0).toFixed(2)})`;
      const subject = orderRecord.isRental
        ? `[Monroe Archive] 📅 (COD) Новий запит на ОРЕНДУ: #${orderRef}${totalFormatted} — ${customerName}`
        : `[Monroe Archive] 🛍️ (COD) Нове замовлення: #${orderRef}${totalFormatted} — ${customerName}`;

      await sendOrderEmail({
        to: checkoutEmail,
        subject,
        html: adminHtml,
        text: adminText,
      });

      const customerEmail = String(orderRecord.email || "").trim();
      if (isValidCustomerEmail(customerEmail, checkoutEmail)) {
        await sendOrderEmail({
          to: customerEmail,
          subject: orderRecord.isRental
            ? `Monroe Closet Studio — Rental Reservation Confirmed (#${orderRef})`
            : `Monroe Closet Studio — Order Confirmed (#${orderRef})`,
          html: renderCustomerEmailHtml(emailPayload),
          text: renderCustomerEmailText(emailPayload),
        });
      }
    } catch (emailErr) {
      console.warn("⚠️ Server-side COD email notification failed:", emailErr.message);
    }

    return res.status(201).json({
      status: "OK",
      synced: !syncRes?.skipped,
      order: sanitizeOrderForCustomer(orderRecord),
    });
  } catch (err) {
    console.error("❌ Order creation error:", err.message);
    return res
      .status(500)
      .json({ error: err.message || "Failed to create order." });
  }
});

// Customer-facing Order & Tracking lookup (requires matching order number + email)
app.get("/api/orders/lookup", async (req, res) => {
  try {
    if (!supabase) {
      return res.status(503).json({ ok: false, error: "Database unavailable." });
    }

    const orderNumber = String(
      req.query.orderNumber || req.query.order_ref || ""
    ).trim();
    const email = String(req.query.email || "").trim().toLowerCase();

    if (!orderNumber || !email) {
      return res.status(400).json({
        ok: false,
        error: "Both orderNumber and email are required.",
      });
    }

    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("order_ref", orderNumber)
      .maybeSingle();

    if (error) {
      return res.status(500).json({ ok: false, error: error.message });
    }
    if (!order || String(order.email || "").trim().toLowerCase() !== email) {
      return res.status(404).json({
        ok: false,
        error: "No matching order found for that order number and email.",
      });
    }

    const trackingSummary =
      order.fulfillment_method === "delivery" || order.tracking_number
        ? await fetchTrackingForOrder(order)
        : null;

    return res.json({
      ok: true,
      order: sanitizeOrderForCustomer(order, trackingSummary),
    });
  } catch (err) {
    console.error("❌ Order lookup error:", err.message);
    return res.status(500).json({ ok: false, error: "Could not look up order." });
  }
});

// =============================================================================
// PROTECTED ADMIN API (Ready to integrate with existing Monroe Closet Admin Panel)
// =============================================================================
// Allow cross-origin requests from standalone Admin Panel to /api/admin/*
app.use("/api/admin", (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-admin-token"
  );
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  return next();
});

async function requireAdminAuth(req, res, next) {
  const configuredToken = (process.env.ADMIN_API_TOKEN || "").trim();
  const authHeader = String(req.headers.authorization || "");
  const supplied = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : String(req.headers["x-admin-token"] || "").trim();

  if (!supplied) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  // 1. Static ADMIN_API_TOKEN check
  if (configuredToken) {
    const expectedBuf = Buffer.from(configuredToken, "utf8");
    const suppliedBuf = Buffer.from(supplied, "utf8");
    if (
      expectedBuf.length === suppliedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, suppliedBuf)
    ) {
      return next();
    }
  }

  // 2. Supabase Admin JWT check (for Admin Panel sessions)
  if (supabaseUrl && supabaseAnonKey && supplied.split(".").length === 3) {
    try {
      const userClient = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: `Bearer ${supplied}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: userData, error: userErr } = await userClient.auth.getUser();
      if (!userErr && userData?.user) {
        const { data: isAdmin, error: rpcErr } = await userClient.rpc("is_admin");
        if (!rpcErr && isAdmin === true) {
          req.adminUser = userData.user;
          return next();
        }
      }
    } catch (_) {}
  }

  if (!configuredToken && !supabaseUrl) {
    return res.status(503).json({
      ok: false,
      code: "ADMIN_TOKEN_NOT_CONFIGURED",
      error: "ADMIN_API_TOKEN is not configured on the server.",
    });
  }

  return res.status(401).json({ ok: false, error: "Unauthorized" });
}

const VALID_ORDER_STATUSES = new Set([
  "pending",
  "confirmed",
  "ready_for_pickup",
  "ready_to_ship",
  "shipped",
  "delivered",
  "picked_up",
  "active_rental",
  "return_in_transit",
  "returned",
  "overdue",
  "completed",
  "cancelled",
]);

app.get("/api/admin/orders", requireAdminAuth, async (req, res) => {
  try {
    if (!supabase) {
      return res.status(503).json({ ok: false, error: "Supabase unavailable." });
    }
    let query = supabase
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);

    if (req.query.fulfillment_method) {
      query = query.eq("fulfillment_method", String(req.query.fulfillment_method));
    }
    if (req.query.order_status) {
      query = query.eq("order_status", String(req.query.order_status));
    }
    if (req.query.payment_status) {
      query = query.eq("payment_status", String(req.query.payment_status));
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return res.json({ ok: true, orders: data || [] });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/admin/orders/:orderRef", requireAdminAuth, async (req, res) => {
  try {
    if (!supabase) {
      return res.status(503).json({ ok: false, error: "Supabase unavailable." });
    }
    const orderRef = String(req.params.orderRef || "").trim();
    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("order_ref", orderRef)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!order) return res.status(404).json({ ok: false, error: "Order not found." });

    let orderItems = [];
    let shipments = [];
    try {
      const itemsRes = await supabase
        .from("order_items")
        .select("*")
        .eq("order_id", order.id);
      if (!itemsRes.error) orderItems = itemsRes.data || [];
      const shipRes = await supabase
        .from("shipments")
        .select("*")
        .eq("order_id", order.id)
        .order("created_at", { ascending: false });
      if (!shipRes.error) shipments = shipRes.data || [];
    } catch (_) {}

    return res.json({ ok: true, order, orderItems, shipments });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.patch("/api/admin/orders/:orderRef/status", requireAdminAuth, async (req, res) => {
  try {
    if (!supabase) {
      return res.status(503).json({ ok: false, error: "Supabase unavailable." });
    }
    const orderRef = String(req.params.orderRef || "").trim();
    const nextStatus = String(req.body?.order_status || "").trim();
    if (!VALID_ORDER_STATUSES.has(nextStatus)) {
      return res.status(400).json({
        ok: false,
        error: `Invalid order_status. Allowed: ${[...VALID_ORDER_STATUSES].join(", ")}`,
      });
    }

    const updateFields = {
      order_status: nextStatus,
      updated_at: new Date().toISOString(),
    };
    if (nextStatus === "cancelled") {
      updateFields.status = "cancelled";
    } else if (
      nextStatus === "delivered" ||
      nextStatus === "picked_up" ||
      nextStatus === "returned" ||
      nextStatus === "completed"
    ) {
      updateFields.status = nextStatus;
    }

    let { data, error } = await supabase
      .from("orders")
      .update(updateFields)
      .eq("order_ref", orderRef)
      .select()
      .maybeSingle();

    if (error && isMissingColumnError(error) && nextStatus === "cancelled") {
      ({ data, error } = await supabase
        .from("orders")
        .update({ status: "cancelled", updated_at: new Date().toISOString() })
        .eq("order_ref", orderRef)
        .select()
        .maybeSingle());
    }

    if (error) throw new Error(error.message);
    if (!data) return res.status(404).json({ ok: false, error: "Order not found." });

    try {
      const adminPayload = {
        ...data,
        adminEventTitle: `Статус замовлення змінено на: ${nextStatus}`,
      };
      await sendOrderEmail({
        to: ownerEmail,
        subject: `[Monroe Archive] 🔄 Статус #${orderRef} → ${nextStatus}`,
        html: renderEmailHtml(adminPayload),
        text: renderEmailText(adminPayload),
      });

      const customerNotifyMap = {
        ready_for_pickup: {
          title: "Ваше замовлення готове до видачі",
          subtitle: "Чекаємо на вас у нашому шоурумі Monroe Closet Studio в Торонто.",
          subject: `Monroe Closet Studio — Ready for Pickup (#${orderRef})`,
        },
        shipped: {
          title: "Ваше замовлення відправлено",
          subtitle: "Посилка вже в дорозі до вас.",
          subject: `Monroe Closet Studio — Order Shipped (#${orderRef})`,
        },
        delivered: {
          title: "Ваше замовлення доставлено",
          subtitle: "Дякуємо, що обираєте Monroe Closet Studio.",
          subject: `Monroe Closet Studio — Order Delivered (#${orderRef})`,
        },
        picked_up: {
          title: "Замовлення видано",
          subtitle: "Дякуємо за візит до Monroe Closet Studio.",
          subject: `Monroe Closet Studio — Order Picked Up (#${orderRef})`,
        },
        returned: {
          title: "Повернення оренди підтверджено",
          subtitle: "Ми отримали виріб назад. Дякуємо!",
          subject: `Monroe Closet Studio — Rental Returned (#${orderRef})`,
        },
        completed: {
          title: "Замовлення завершено",
          subtitle: "Дякуємо, що обрали Monroe Closet Studio.",
          subject: `Monroe Closet Studio — Order Completed (#${orderRef})`,
        },
        cancelled: {
          title: "Замовлення скасовано",
          subtitle: "Якщо у вас є запитання, будь ласка, відповідайте на цей лист.",
          subject: `Monroe Closet Studio — Order Cancelled (#${orderRef})`,
        },
      };
      const custMsg = customerNotifyMap[nextStatus];
      if (custMsg && isValidCustomerEmail(data.email, ownerEmail)) {
        const custPayload = {
          ...data,
          customerTitle: custMsg.title,
          customerSubtitle: custMsg.subtitle,
        };
        await sendOrderEmail({
          to: String(data.email).trim(),
          subject: custMsg.subject,
          html: renderCustomerEmailHtml(custPayload),
          text: renderCustomerEmailText(custPayload),
        });
      }
    } catch (statusEmailErr) {
      console.warn("⚠️ Status update email failed:", statusEmailErr.message);
    }

    return res.json({ ok: true, order: data });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.patch("/api/admin/orders/:orderRef/rental", requireAdminAuth, async (req, res) => {
  try {
    if (!supabase) {
      return res.status(503).json({ ok: false, error: "Supabase unavailable." });
    }
    const orderRef = String(req.params.orderRef || "").trim();
    const { data: existing, error: fetchErr } = await supabase
      .from("orders")
      .select("*")
      .eq("order_ref", orderRef)
      .maybeSingle();

    if (fetchErr) throw new Error(fetchErr.message);
    if (!existing) return res.status(404).json({ ok: false, error: "Order not found." });

    const body = req.body || {};
    const currentDetails = existing.rental_details && typeof existing.rental_details === "object"
      ? { ...existing.rental_details }
      : {};

    if (body.deposit_status !== undefined) {
      const allowedDeposit = new Set(["pending", "held", "released", "deducted"]);
      const ds = String(body.deposit_status).trim();
      if (!allowedDeposit.has(ds)) {
        return res.status(400).json({ ok: false, error: "Invalid deposit_status." });
      }
      currentDetails.depositStatus = ds;
    }
    if (body.return_tracking_number !== undefined) {
      currentDetails.returnTrackingNumber = String(body.return_tracking_number || "").trim() || null;
    }
    if (body.return_tracking_url !== undefined) {
      currentDetails.returnTrackingUrl = String(body.return_tracking_url || "").trim() || null;
    }
    if (body.rental_notes !== undefined) {
      currentDetails.adminNotes = String(body.rental_notes || "").trim().slice(0, 500) || null;
    }
    if (body.returned_at !== undefined) {
      currentDetails.returnedAt = body.returned_at || null;
    }

    const { data, error } = await supabase
      .from("orders")
      .update({
        rental_details: currentDetails,
        updated_at: new Date().toISOString(),
      })
      .eq("order_ref", orderRef)
      .select()
      .maybeSingle();

    if (error) throw new Error(error.message);

    try {
      const adminPayload = {
        ...data,
        adminEventTitle: "Оновлено деталі оренди (депозит / повернення)",
      };
      await sendOrderEmail({
        to: ownerEmail,
        subject: `[Monroe Archive] 📅 Оновлення оренди #${orderRef}`,
        html: renderEmailHtml(adminPayload),
        text: renderEmailText(adminPayload),
      });

      const shouldNotifyCustomer =
        body.return_tracking_number !== undefined ||
        body.deposit_status === "released";
      if (shouldNotifyCustomer && isValidCustomerEmail(data.email, ownerEmail)) {
        const custPayload = {
          ...data,
          customerTitle:
            body.deposit_status === "released"
              ? "Гарантійний депозит розблоковано"
              : "Оновлення інформації щодо оренди",
          customerSubtitle:
            body.deposit_status === "released"
              ? "Ваш гарантійний депозит було повернено/розблоковано."
              : "Ми оновили деталі повернення вашого замовлення.",
        };
        await sendOrderEmail({
          to: String(data.email).trim(),
          subject: `Monroe Closet Studio — Rental Update (#${orderRef})`,
          html: renderCustomerEmailHtml(custPayload),
          text: renderCustomerEmailText(custPayload),
        });
      }
    } catch (rentalEmailErr) {
      console.warn("⚠️ Rental update email failed:", rentalEmailErr.message);
    }

    return res.json({ ok: true, order: data });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/admin/orders/:orderRef/dispatch", requireAdminAuth, async (req, res) => {
  try {
    const orderRef = String(req.params.orderRef || "").trim();
    const result = await dispatchOrderShipment(supabase, orderRef);

    if (!result.alreadyDispatched && result.order) {
      try {
        const dispatchedPayload = {
          ...result.order,
          tracking_number: result.shipment?.trackingNumber || result.order.tracking_number,
          tracking_url: result.shipment?.trackingUrl || result.order.tracking_url,
          label_url: result.shipment?.labelUrl || result.order.label_url,
          canada_post_shipment_id: result.shipment?.shipmentId || result.order.canada_post_shipment_id,
          adminEventTitle: "Відправлено через Canada Post (Створено ТТН)",
        };
        await sendOrderEmail({
          to: ownerEmail,
          subject: `[Monroe Archive] 📦 Відправлено #${orderRef} — ТТН: ${dispatchedPayload.tracking_number || "N/A"}`,
          html: renderEmailHtml(dispatchedPayload),
          text: renderEmailText(dispatchedPayload),
        });

        if (isValidCustomerEmail(result.order.email, ownerEmail)) {
          await sendOrderEmail({
            to: String(result.order.email).trim(),
            subject: `Monroe Closet Studio — Your Order Has Shipped (#${orderRef})`,
            html: renderCustomerEmailHtml({
              ...dispatchedPayload,
              customerTitle: "Ваше замовлення відправлено",
              customerSubtitle: "Посилка передана в Canada Post. Відстежуйте доставку за номером нижче.",
            }),
            text: renderCustomerEmailText(dispatchedPayload),
          });
        }
      } catch (dispatchEmailErr) {
        console.warn("⚠️ Dispatch email notification failed:", dispatchEmailErr.message);
      }
    }

    return res.json({ ok: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "DISPATCH_ERROR",
      error: err.message,
    });
  }
});

// =============================================================================
// LEGACY STRIPE CHECKOUT SESSION API (Preserved for backwards compatibility)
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

    const pricingResult = await validateAndPriceOrder(
      supabase,
      {
        items,
        isRental: Boolean(isRental),
        rentalStartDate,
        rentalEndDate,
        delivery_method,
        province,
        postal_code,
        order_ref,
      },
      { requireShippingRate: true }
    );

    if (!pricingResult.ok) {
      return res.status(pricingResult.status).json({ error: pricingResult.error });
    }

    const line_items = pricingResult.verifiedItems.map((item) => ({
      price_data: {
        currency: "cad",
        product_data: {
          name: `${item.brand ? `${item.brand} — ` : ""}${item.title || "Archival piece"}`,
          images:
            item.image && /^https?:\/\//i.test(item.image) ? [item.image] : [],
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
            name: `Shipping (${pricingResult.shippingServiceName || delivery_method || "Courier"})`,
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
    const orderRef =
      orderData.order_ref || orderData.orderRef || orderData.ref || "MCS-CA";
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
  const orderData =
    body.order && typeof body.order === "object" ? body.order : body;
  if (!orderData || typeof orderData !== "object") {
    return res.status(400).json({ error: "No order payload provided" });
  }

  const orderRef = String(
    orderData.order_ref || orderData.orderRef || orderData.ref || ""
  ).trim();
  if (!orderRef) {
    return res.status(400).json({ error: "Missing order_ref" });
  }

  if (supabase) {
    const { data: existingOrder, error: lookupErr } = await supabase
      .from("orders")
      .select("*")
      .eq("order_ref", orderRef)
      .maybeSingle();
    if (lookupErr && !isMissingTableError(lookupErr)) {
      return res.status(500).json({ error: "Could not verify order." });
    }
    if (!existingOrder) {
      return res.status(404).json({ error: "Order not found." });
    }
    const explicitStage = body.stage || body.action || body.event || "";
    return handleSendOrderEmail(existingOrder, res, explicitStage);
  }

  const explicitStage = body.stage || body.action || body.event || "";
  return handleSendOrderEmail(orderData, res, explicitStage);
});

app.post("/send", emailLimiter, requireAdminAuth, async (req, res) => {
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

    return res.status(200).json({
      status: "OK",
      recipient: recipientEmail,
      message: info?.skipped
        ? "Email skipped (no BREVO_API_KEY)"
        : "Email sent via Brevo",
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
