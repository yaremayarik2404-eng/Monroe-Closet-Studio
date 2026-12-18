/**
 * MONROE CLOSET STUDIO — PREMIUM CHECKOUT & STRIPE ELEMENTS INTEGRATION
 * Handles:
 * 1. Standard Bag Checkout + Archive Rental (?mode=rental&productId=...)
 * 2. Split-Screen Fulfillment Selector (Delivery via Canada Post vs Local Pickup)
 * 3. Canada Post AddressComplete Autocomplete + Live Canada Post Shipping Rates
 * 4. Custom On-Site Stripe Integration (Express Checkout Element + Payment Element + PaymentIntents)
 * 5. Cash on Delivery (preserved without conflicting with Stripe PaymentIntents)
 * 6. Branded Order Confirmation & Live Order Tracking Lookup
 */

(function () {
  "use strict";

  const urlParams = new URLSearchParams(window.location.search);
  const isRentalMode = urlParams.get("mode") === "rental";
  const rentalProductId = urlParams.get("productId") || urlParams.get("id");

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

  // Application State
  const state = {
    config: {
      stripeConfigured: false,
      publishableKey: null,
      canadaPostConfigured: false,
      addressCompleteConfigured: false,
      showroom: {
        name: "Monroe Studio Showroom",
        address: "Queen St W",
        city: "Toronto",
        province: "ON",
        postalCode: "M5V 2Z3",
        instructions: "Pickup by appointment.",
      },
    },
    cart: [],
    rentalPiece: null,
    bookedRanges: [],
    rentalBufferDays: 2,
    rentalSecurityDeposit: 250,
    rentalConflict: null,
    fulfillmentMethod: "delivery", // "delivery" | "pickup"
    paymentMethod: "stripe", // "stripe" | "cash_on_delivery"
    useWhiteGloveCourier: false,
    rates: [],
    selectedRate: null,
    ratesError: null,
    pricing: {
      subtotal: 0,
      shippingFee: 0,
      tax: { province: "ON", label: "HST (13%)", amount: 0 },
      grandTotal: 0,
    },
    isSubmitting: false,
    stripe: null,
    elements: null,
    paymentElement: null,
    expressElement: null,
    elementsAmountCents: 0,
    attemptIdempotencyKey: null,
    attemptSignature: null,
  };

  // =========================================================================
  // 0. DOM REFERENCES
  // =========================================================================
  const emptyEl = document.getElementById("checkout-empty");
  const layoutEl = document.getElementById("checkout-layout");
  const successEl = document.getElementById("checkout-success");
  const form = document.getElementById("checkout-form");

  const itemsListEl = document.getElementById("checkout-items-list");
  const itemsCountEl = document.getElementById("checkout-items-count");
  const subtotalEl = document.getElementById("checkout-subtotal");
  const deliveryLabelEl = document.getElementById("checkout-delivery-label");
  const deliveryCostEl = document.getElementById("checkout-delivery-cost");
  const taxLabelEl = document.getElementById("checkout-tax-label");
  const taxEl = document.getElementById("checkout-tax");
  const totalEl = document.getElementById("checkout-total");

  const firstNameInp = document.getElementById("checkout-first-name");
  const lastNameInp = document.getElementById("checkout-last-name");
  const emailInp = document.getElementById("checkout-email");
  const phoneInp = document.getElementById("checkout-phone");
  const socialInp = document.getElementById("checkout-social");

  const deliveryCard = document.getElementById("fulfillment-card-delivery");
  const pickupCard = document.getElementById("fulfillment-card-pickup");
  const pickupDetailsEl = document.getElementById("pickup-location-details");
  const deliveryRatePreviewEl = document.getElementById("delivery-card-rate-preview");

  const shippingSection = document.getElementById("step-shipping");
  const paymentStepIndex = document.getElementById("step-payment-index");
  const addressInp = document.getElementById("checkout-address");
  const unitInp = document.getElementById("checkout-unit");
  const cityInp = document.getElementById("checkout-city");
  const provinceSelect = document.getElementById("checkout-province");
  const postalInp = document.getElementById("checkout-postal");
  const suggestionsListEl = document.getElementById("address-suggestions-list");
  const autocompleteStatusTag = document.getElementById("autocomplete-status-tag");
  const autocompleteHelperNote = document.getElementById("autocomplete-helper-note");

  const ratesListEl = document.getElementById("canada-post-rates-list");
  const refreshRatesBtn = document.getElementById("refresh-rates-btn");
  const rentalDeliveryBar = document.getElementById("rental-delivery-mode-bar");
  const rentalWhiteGloveToggle = document.getElementById("rental-white-glove-toggle");

  const payTabStripe = document.getElementById("pay-tab-stripe");
  const payTabCod = document.getElementById("pay-tab-cod");
  const stripePaymentSection = document.getElementById("stripe-payment-section");
  const codPaymentSection = document.getElementById("cod-payment-section");
  const expressWrapper = document.getElementById("express-checkout-wrapper");
  const stripeConfigNotice = document.getElementById("stripe-config-notice");
  const submitAlertEl = document.getElementById("checkout-submit-alert");
  const submitBtn = document.getElementById("checkout-submit-btn");
  const submitBtnText = document.getElementById("checkout-submit-btn-text");
  const loadingLabelEl = document.getElementById("checkout-loading-label");

  // Rental DOM
  const rentalBanner = document.getElementById("checkout-rental-banner");
  const rentalOptionsBox = document.getElementById("checkout-rental-options");
  const rentalStartDateInp = document.getElementById("rental-start-date");
  const rentalEndDateInp = document.getElementById("rental-end-date");
  const rentalDurationPill = document.getElementById("rental-duration-badge");
  const rentalBreakdownEl = document.getElementById("rental-rate-breakdown");
  const rentalPurposeGroup = document.getElementById("field-rental-purpose-group");
  const rentalPurposeSelect = document.getElementById("checkout-rental-purpose");
  const rentalPresetsWrap = document.getElementById("rental-duration-presets");
  const rentalAvailabilityEl = document.getElementById("rental-availability-status");
  const rentalBookedDatesEl = document.getElementById("rental-booked-dates-wrap");
  const rentalDepositNoticeText = document.getElementById("rental-deposit-notice-text");
  const checkoutDepositRow = document.getElementById("checkout-deposit-row");
  const checkoutDepositVal = document.getElementById("checkout-deposit-val");

  // Lookup DOM
  const lookupToggleBtn = document.getElementById("track-lookup-toggle");
  const lookupPanel = document.getElementById("order-lookup-panel");
  const lookupCloseBtn = document.getElementById("order-lookup-close");
  const lookupForm = document.getElementById("order-lookup-form");
  const lookupResultEl = document.getElementById("order-lookup-result");

  if (!emptyEl || !layoutEl || !successEl || !form || !submitBtn) {
    return;
  }

  // =========================================================================
  // 1. HELPERS & VALIDATION UTILITIES
  // =========================================================================
  function fmt(amount) {
    const num = Number(amount) || 0;
    return `CA$${num.toLocaleString("en-CA", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeImageUrl(url) {
    if (!url || typeof url !== "string") return "img/Monreo.png";
    const trimmed = url.trim();
    if (/^(https?:\/\/|\/|\.\/|\.\.\/|data:image\/|img\/)/i.test(trimmed)) {
      return trimmed;
    }
    return "img/Monreo.png";
  }

  function normalizePostal(raw) {
    if (!raw || typeof raw !== "string") return null;
    const cleaned = raw.replace(/\s+/g, "").toUpperCase();
    if (
      !/^[ABCEGHJKLMNPRSTVXY]\d[ABCEGHJKLMNPRSTVWXYZ]\d[ABCEGHJKLMNPRSTVWXYZ]\d$/.test(
        cleaned
      )
    ) {
      return null;
    }
    return cleaned;
  }

  function formatPostal(raw) {
    const norm = normalizePostal(raw);
    return norm ? `${norm.slice(0, 3)} ${norm.slice(3)}` : String(raw || "").trim().toUpperCase();
  }

  function isValidEmail(val) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(val || "").trim());
  }

  function isValidPhone(val) {
    const digits = String(val || "").replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15;
  }

  function formatDateIso(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function parseLocalDate(isoStr) {
    if (!isoStr || typeof isoStr !== "string") return null;
    const parts = isoStr.split("-").map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    const [y, m, d] = parts;
    const date = new Date(y, m - 1, d);
    return isNaN(date.getTime()) ? null : date;
  }

  function showFormAlert(message) {
    if (!submitAlertEl) return;
    if (!message) {
      submitAlertEl.style.display = "none";
      submitAlertEl.textContent = "";
      return;
    }
    submitAlertEl.textContent = message;
    submitAlertEl.style.display = "block";
    submitAlertEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function clearErrors() {
    showFormAlert("");
    form
      .querySelectorAll(".field-error")
      .forEach((el) => el.classList.remove("field-error"));
    form.querySelectorAll(".field-error-msg").forEach((el) => el.remove());
  }

  function showFieldError(input, msg) {
    if (!input) return;
    input.classList.add("field-error");
    const span = document.createElement("span");
    span.className = "field-error-msg";
    span.textContent = msg;
    const container = input.closest(".checkout-field") || input.parentElement;
    container.appendChild(span);
  }

  function setLoadingState(loading, label = "Processing…") {
    state.isSubmitting = loading;
    const btnText = submitBtn.querySelector(".btn-text");
    const btnLoad = submitBtn.querySelector(".btn-loading");
    if (btnText) btnText.style.display = loading ? "none" : "inline";
    if (btnLoad) btnLoad.style.display = loading ? "inline-flex" : "none";
    if (loadingLabelEl && label) loadingLabelEl.textContent = label;
    submitBtn.disabled = loading;
  }

  // =========================================================================
  // 2. CART & RENTAL DATA ACCESS
  // =========================================================================
  async function loadCart() {
    if (typeof window.fetchCartFromSupabase === "function") {
      state.cart = await window.fetchCartFromSupabase();
    } else {
      state.cart = [];
    }
    syncGlobalCart(state.cart);
    return state.cart;
  }

  async function clearCart() {
    if (typeof window.clearCartInSupabase === "function") {
      await window.clearCartInSupabase();
    }
    state.cart = [];
    syncGlobalCart([]);
  }

  function syncGlobalCart(cart) {
    if (typeof window.studioCart !== "undefined" && Array.isArray(window.studioCart)) {
      window.studioCart.length = 0;
      cart.forEach((item) => window.studioCart.push(item));
    }
    if (typeof window.renderCartDrawer === "function") {
      window.renderCartDrawer();
    }
  }

  async function resolveRentalProduct(id) {
    if (!id) return null;
    if (typeof window.getProductById === "function") {
      const p = window.getProductById(id);
      if (p) return p;
    }
    if (typeof window.fetchProductsFromSupabase === "function") {
      try {
        const live = await window.fetchProductsFromSupabase();
        if (Array.isArray(live)) {
          const found = live.find((it) => String(it.id) === String(id));
          if (found) return found;
        }
      } catch (_) {}
    }
    if (typeof window.getStudioProducts === "function") {
      const prods = window.getStudioProducts();
      if (Array.isArray(prods)) {
        const found = prods.find((it) => String(it.id) === String(id));
        if (found) return found;
      }
    }
    return null;
  }

  function getRentalDurationDays() {
    if (!rentalStartDateInp || !rentalEndDateInp) return 3;
    const d1 = parseLocalDate(rentalStartDateInp.value);
    const d2 = parseLocalDate(rentalEndDateInp.value);
    if (!d1 || !d2) return 3;
    const diffDays = Math.round((d2.getTime() - d1.getTime()) / 86400000);
    return Math.max(1, diffDays);
  }

  function getRentalPricing(piece) {
    if (!piece) {
      return {
        total: 0,
        basePrice: 0,
        extraDays: 0,
        extraCost: 0,
        dailyExtraRate: 25,
        days: 3,
      };
    }
    const days = getRentalDurationDays();
    const basePrice = piece.rentalPrice
      ? Number(piece.rentalPrice)
      : Math.max(120, Math.round((Number(piece.price) || 400) * 0.25));
    const dailyExtraRate = Math.max(25, Math.round(basePrice / 3));

    let total = basePrice;
    let extraDays = 0;
    let extraCost = 0;
    if (days > 3) {
      extraDays = days - 3;
      extraCost = extraDays * dailyExtraRate;
      total = basePrice + extraCost;
    }
    return { total, basePrice, extraDays, extraCost, dailyExtraRate, days };
  }

  function updateRentalPresetButtons(days) {
    if (!rentalPresetsWrap) return;
    rentalPresetsWrap.querySelectorAll(".rental-preset-btn").forEach((btn) => {
      const btnDays = Number(btn.dataset.days);
      btn.classList.toggle("is-active", btnDays === days);
    });
  }

  function updateRentalAvailabilityBanner() {
    if (!rentalAvailabilityEl || !isRentalMode) return;
    const startStr = rentalStartDateInp?.value;
    const endStr = rentalEndDateInp?.value;
    if (!startStr || !endStr) {
      rentalAvailabilityEl.style.display = "none";
      state.rentalConflict = null;
      return;
    }

    const dStart = parseLocalDate(startStr);
    const dEnd = parseLocalDate(endStr);
    if (!dStart || !dEnd || dEnd <= dStart) {
      rentalAvailabilityEl.style.display = "block";
      rentalAvailabilityEl.className = "rental-availability-status is-conflict";
      rentalAvailabilityEl.textContent = "Return date must be at least 1 day after the start date.";
      state.rentalConflict = "Invalid date range";
      return;
    }

    const conflict = (state.bookedRanges || []).find((r) => {
      const bStart = parseLocalDate(r.bufferedStart || r.startDate);
      const bEnd = parseLocalDate(r.bufferedEnd || r.endDate);
      if (!bStart || !bEnd) return false;
      return dStart.getTime() <= bEnd.getTime() && bStart.getTime() <= dEnd.getTime();
    });

    if (conflict) {
      rentalAvailabilityEl.style.display = "block";
      rentalAvailabilityEl.className = "rental-availability-status is-conflict";
      rentalAvailabilityEl.textContent = `Unavailable: Reserved ${conflict.startDate} to ${conflict.endDate} (includes ${state.rentalBufferDays}-day studio care & transit buffer).`;
      state.rentalConflict = `${conflict.startDate} — ${conflict.endDate}`;
    } else {
      rentalAvailabilityEl.style.display = "block";
      rentalAvailabilityEl.className = "rental-availability-status is-available";
      rentalAvailabilityEl.textContent = "Selected dates are available for reservation.";
      state.rentalConflict = null;
    }
  }

  async function fetchRentalAvailability(productId) {
    if (!productId) return;
    try {
      const res = await fetch(`/api/rental-availability/${encodeURIComponent(productId)}`);
      if (!res.ok) return;
      const data = await res.json();
      if (!data.ok) return;

      state.bookedRanges = Array.isArray(data.bookedRanges) ? data.bookedRanges : [];
      state.rentalBufferDays = Number(data.bufferDays) || 2;
      if (data.pricing && Number.isFinite(Number(data.pricing.securityDeposit))) {
        state.rentalSecurityDeposit = Number(data.pricing.securityDeposit);
      }

      if (rentalBookedDatesEl) {
        if (state.bookedRanges.length > 0) {
          const listHtml = state.bookedRanges
            .map((r) => `${escapeHtml(r.startDate)} → ${escapeHtml(r.endDate)}`)
            .join(" · ");
          rentalBookedDatesEl.innerHTML = `<strong>Existing Reservations (+${state.rentalBufferDays}d prep buffer):</strong>${listHtml}`;
          rentalBookedDatesEl.style.display = "block";
        } else {
          rentalBookedDatesEl.style.display = "none";
        }
      }

      updateRentalAvailabilityBanner();
      recalculateTotals();
    } catch (_) {}
  }

  function initRentalDatePickers() {
    if (!rentalStartDateInp || !rentalEndDateInp) return;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    const fourDaysLater = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate() + 3
    );

    rentalStartDateInp.min = formatDateIso(today);
    rentalStartDateInp.value = formatDateIso(tomorrow);
    rentalEndDateInp.min = formatDateIso(tomorrow);
    rentalEndDateInp.value = formatDateIso(fourDaysLater);

    if (rentalPresetsWrap) {
      rentalPresetsWrap.querySelectorAll(".rental-preset-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const days = Math.max(1, Number(btn.dataset.days) || 3);
          const dStart = parseLocalDate(rentalStartDateInp.value) || tomorrow;
          const nextEnd = new Date(
            dStart.getFullYear(),
            dStart.getMonth(),
            dStart.getDate() + days
          );
          rentalEndDateInp.value = formatDateIso(nextEnd);
          updateRentalAvailabilityBanner();
          recalculateTotals();
        });
      });
    }

    rentalStartDateInp.addEventListener("change", () => {
      const dStart = parseLocalDate(rentalStartDateInp.value);
      if (!dStart) return;
      rentalEndDateInp.min = rentalStartDateInp.value;
      const dEnd = parseLocalDate(rentalEndDateInp.value);
      if (!dEnd || dEnd <= dStart) {
        const nextEnd = new Date(
          dStart.getFullYear(),
          dStart.getMonth(),
          dStart.getDate() + 3
        );
        rentalEndDateInp.value = formatDateIso(nextEnd);
      }
      updateRentalAvailabilityBanner();
      recalculateTotals();
    });

    rentalEndDateInp.addEventListener("change", () => {
      updateRentalAvailabilityBanner();
      recalculateTotals();
    });
  }

  function getActiveOrderItemsPayload() {
    if (isRentalMode && state.rentalPiece) {
      return [{ id: state.rentalPiece.id, quantity: 1 }];
    }
    return state.cart.map((i) => ({
      id: i.id,
      quantity: Math.max(1, Number(i.quantity) || 1),
    }));
  }

  function getLiveProductSize(productId) {
    if (typeof window.getProductById === "function") {
      const prod = window.getProductById(productId);
      if (prod?.details?.size) return prod.details.size;
    }
    return null;
  }

  // =========================================================================
  // 3. TOTALS & STRIPE ELEMENTS AMOUNT SYNC
  // =========================================================================
  function updateSubmitButtonLabel() {
    if (!submitBtnText) return;
    if (state.paymentMethod === "cash_on_delivery") {
      submitBtnText.textContent = isRentalMode
        ? "Confirm Rental (Cash on Delivery)"
        : `Place Order (${fmt(state.pricing.grandTotal)}) — Cash on Delivery`;
    } else {
      submitBtnText.textContent = isRentalMode
        ? `Confirm & Pay ${fmt(state.pricing.grandTotal)}`
        : `Pay ${fmt(state.pricing.grandTotal)}`;
    }
  }

  function recalculateTotals() {
    let subtotal = 0;

    if (isRentalMode) {
      const rp = getRentalPricing(state.rentalPiece);
      subtotal = rp.total;
      updateRentalPresetButtons(rp.days);
      const depositAmt = Number(state.rentalSecurityDeposit ?? state.rentalPiece?.rental_deposit ?? 250);
      if (checkoutDepositRow && checkoutDepositVal) {
        checkoutDepositRow.style.display = depositAmt > 0 ? "flex" : "none";
        checkoutDepositVal.textContent = fmt(depositAmt);
      }
      if (rentalDepositNoticeText) {
        rentalDepositNoticeText.innerHTML = `<strong>Archive Preservation &amp; Deposit:</strong> Complimentary white-glove cleaning included. A refundable security hold of ${fmt(depositAmt)} is placed at dispatch/fitting. Return shipping instructions are included in your parcel.`;
      }
      if (rentalDurationPill) {
        rentalDurationPill.textContent = `${rp.days} ${rp.days === 1 ? "Day" : "Days"} Rental`;
      }
      if (rentalBreakdownEl) {
        rentalBreakdownEl.textContent =
          rp.days <= 3
            ? `3-Day baseline rate: ${fmt(rp.basePrice)} (Couture care included)`
            : `Baseline (3 days): ${fmt(rp.basePrice)} + ${rp.extraDays} extra days @ ${fmt(rp.dailyExtraRate)}/day (${fmt(rp.extraCost)})`;
      }
      const liveItemPrice = document.getElementById("rental-item-live-price");
      if (liveItemPrice) liveItemPrice.textContent = fmt(subtotal);
    } else {
      subtotal = state.cart.reduce(
        (s, i) => s + (Number(i.price) || 0) * (Number(i.quantity) || 0),
        0
      );
    }

    let shippingFee = 0;
    let shippingText = "Calculated by postal code";
    let taxProvince = "ON";

    if (state.fulfillmentMethod === "pickup") {
      shippingFee = 0;
      shippingText = "Complimentary (CA$0.00)";
      taxProvince = state.config.showroom?.province || "ON";
      if (deliveryLabelEl) {
        deliveryLabelEl.textContent = "Local Pickup (Toronto Showroom)";
      }
    } else if (isRentalMode && state.useWhiteGloveCourier) {
      shippingFee = 25;
      shippingText = "CA$25.00 (White Glove GTA Courier)";
      taxProvince = "ON";
      if (deliveryLabelEl) {
        deliveryLabelEl.textContent = "White Glove Courier";
      }
    } else {
      taxProvince = provinceSelect ? provinceSelect.value : "ON";
      if (deliveryLabelEl) {
        deliveryLabelEl.textContent = "Shipping (Canada Post)";
      }
      if (state.selectedRate) {
        shippingFee = Number(state.selectedRate.price) || 0;
        const eta =
          state.selectedRate.expectedDeliveryDate ||
          state.selectedRate.transitDays ||
          "";
        shippingText = `${fmt(shippingFee)} · ${state.selectedRate.serviceName}${eta ? ` (${eta})` : ""}`;
      } else if (state.ratesError) {
        shippingText = "Unavailable — see shipping section";
      }
    }

    const taxCfg = CANADIAN_TAX_RATES[taxProvince] || CANADIAN_TAX_RATES.ON;
    const taxAmount =
      Math.round(Math.max(0, subtotal + shippingFee) * taxCfg.rate * 100) / 100;
    const grandTotal =
      Math.round((subtotal + shippingFee + taxAmount) * 100) / 100;

    state.pricing = {
      subtotal,
      shippingFee,
      tax: { province: taxProvince, label: taxCfg.label, amount: taxAmount },
      grandTotal,
    };

    if (subtotalEl) subtotalEl.textContent = fmt(subtotal);
    if (deliveryCostEl) deliveryCostEl.textContent = shippingText;
    if (taxLabelEl) {
      taxLabelEl.textContent = `Estimated Tax (${taxProvince} ${taxCfg.label})`;
    }
    if (taxEl) taxEl.textContent = fmt(taxAmount);
    if (totalEl) totalEl.textContent = fmt(grandTotal);

    if (deliveryRatePreviewEl) {
      if (state.selectedRate) {
        deliveryRatePreviewEl.textContent = `${fmt(state.selectedRate.price)} · ${state.selectedRate.serviceName}`;
      } else if (isRentalMode && state.useWhiteGloveCourier) {
        deliveryRatePreviewEl.textContent = "CA$25.00 · White Glove GTA Courier";
      } else {
        deliveryRatePreviewEl.textContent = "Calculated by postal code";
      }
    }

    updateSubmitButtonLabel();
    syncStripeElementsAmount(grandTotal);
  }

  // =========================================================================
  // 4. SPLIT-SCREEN FULFILLMENT SWITCHING
  // =========================================================================
  function setFulfillmentMethod(method) {
    state.fulfillmentMethod = method === "pickup" ? "pickup" : "delivery";
    const isDelivery = state.fulfillmentMethod === "delivery";

    if (deliveryCard) {
      deliveryCard.classList.toggle("is-selected", isDelivery);
      deliveryCard.setAttribute("aria-checked", String(isDelivery));
    }
    if (pickupCard) {
      pickupCard.classList.toggle("is-selected", !isDelivery);
      pickupCard.setAttribute("aria-checked", String(!isDelivery));
    }

    if (shippingSection) {
      shippingSection.style.display = isDelivery ? "flex" : "none";
    }
    if (paymentStepIndex) {
      paymentStepIndex.textContent = isDelivery ? "04" : "03";
    }

    // Clear shipping errors when switching to pickup
    if (!isDelivery && shippingSection) {
      shippingSection
        .querySelectorAll(".field-error")
        .forEach((el) => el.classList.remove("field-error"));
      shippingSection
        .querySelectorAll(".field-error-msg")
        .forEach((el) => el.remove());
    }

    recalculateTotals();
  }

  if (deliveryCard) {
    deliveryCard.addEventListener("click", () => setFulfillmentMethod("delivery"));
  }
  if (pickupCard) {
    pickupCard.addEventListener("click", () => setFulfillmentMethod("pickup"));
  }

  // =========================================================================
  // 5. CANADA POST LIVE RATES & ADDRESS AUTOCOMPLETE
  // =========================================================================
  function renderShippingRates() {
    if (!ratesListEl) return;

    if (isRentalMode && state.useWhiteGloveCourier) {
      ratesListEl.innerHTML = `
        <div class="rates-empty-state">
          White Glove Toronto / GTA Courier selected (<strong>CA$25.00</strong>). Uncheck above to use Canada Post rates.
        </div>
      `;
      return;
    }

    if (state.ratesError) {
      ratesListEl.innerHTML = `<div class="rates-error-state">${escapeHtml(state.ratesError)}</div>`;
      return;
    }

    if (!Array.isArray(state.rates) || state.rates.length === 0) {
      ratesListEl.innerHTML = `
        <div class="rates-empty-state">
          Enter your Canadian postal code above to retrieve live Canada Post shipping rates and delivery estimates.
        </div>
      `;
      return;
    }

    ratesListEl.innerHTML = state.rates
      .map((rate) => {
        const isSelected =
          state.selectedRate && state.selectedRate.serviceCode === rate.serviceCode;
        const etaParts = [];
        if (rate.expectedDeliveryDate) {
          etaParts.push(`Est. delivery: ${rate.expectedDeliveryDate}`);
        } else if (rate.transitDays) {
          etaParts.push(`Est. transit: ${rate.transitDays}`);
        }
        if (rate.guaranteed) etaParts.push("Guaranteed");

        return `
          <label class="rate-option-card ${isSelected ? "is-selected" : ""}">
            <span class="rate-option-left">
              <input
                type="radio"
                name="canada_post_service"
                value="${escapeHtml(rate.serviceCode)}"
                ${isSelected ? "checked" : ""}
              >
              <span>
                <span class="rate-option-name">Canada Post ${escapeHtml(rate.serviceName)}</span>
                <span class="rate-option-eta">${escapeHtml(etaParts.join(" · ") || "Standard tracked parcel")}</span>
              </span>
            </span>
            <span class="rate-option-price">${fmt(rate.price)}</span>
          </label>
        `;
      })
      .join("");
  }

  async function fetchCanadaPostRates() {
    if (isRentalMode && state.useWhiteGloveCourier) {
      renderShippingRates();
      recalculateTotals();
      return;
    }

    const normPostal = normalizePostal(postalInp?.value || "");
    if (!normPostal) {
      state.rates = [];
      state.selectedRate = null;
      state.ratesError = null;
      renderShippingRates();
      recalculateTotals();
      return;
    }

    if (ratesListEl) {
      ratesListEl.innerHTML =
        '<div class="rates-empty-state">Retrieving live Canada Post rates…</div>';
    }

    try {
      const res = await fetch("/api/canada-post/rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postalCode: normPostal,
          items: getActiveOrderItemsPayload(),
          serviceCode: state.selectedRate?.serviceCode || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        state.rates = [];
        state.selectedRate = null;
        state.ratesError =
          data.error || "Could not retrieve Canada Post shipping rates.";
      } else {
        state.rates = Array.isArray(data.rates) ? data.rates : [];
        state.selectedRate = data.selectedRate || state.rates[0] || null;
        state.ratesError = null;
      }
    } catch (err) {
      state.rates = [];
      state.selectedRate = null;
      state.ratesError =
        "Unable to reach Canada Post rating service. Please try again.";
    }

    renderShippingRates();
    recalculateTotals();
  }

  if (ratesListEl) {
    ratesListEl.addEventListener("change", (e) => {
      const radio = e.target.closest('input[name="canada_post_service"]');
      if (!radio) return;
      const found = state.rates.find((r) => r.serviceCode === radio.value);
      if (found) {
        state.selectedRate = found;
        renderShippingRates();
        recalculateTotals();
      }
    });
  }

  if (refreshRatesBtn) {
    refreshRatesBtn.addEventListener("click", () => {
      const val = postalInp?.value || "";
      if (!normalizePostal(val)) {
        showFieldError(
          postalInp,
          "Please enter a valid Canadian postal code (e.g. M5V 2Z3)"
        );
        postalInp?.focus();
        return;
      }
      postalInp.value = formatPostal(val);
      fetchCanadaPostRates();
    });
  }

  if (postalInp) {
    let postalDebounce = null;
    postalInp.addEventListener("input", () => {
      clearTimeout(postalDebounce);
      const norm = normalizePostal(postalInp.value);
      if (!norm) {
        if (state.rates.length > 0 || state.ratesError) {
          state.rates = [];
          state.selectedRate = null;
          state.ratesError = null;
          renderShippingRates();
          recalculateTotals();
        }
        return;
      }
      postalDebounce = setTimeout(() => {
        postalInp.value = formatPostal(norm);
        fetchCanadaPostRates();
      }, 400);
    });
  }

  if (provinceSelect) {
    provinceSelect.addEventListener("change", recalculateTotals);
  }

  if (rentalWhiteGloveToggle) {
    rentalWhiteGloveToggle.addEventListener("change", () => {
      state.useWhiteGloveCourier = rentalWhiteGloveToggle.checked;
      if (state.useWhiteGloveCourier) {
        renderShippingRates();
        recalculateTotals();
      } else {
        fetchCanadaPostRates();
      }
    });
  }

  // AddressComplete Autocomplete
  let acSuggestions = [];
  let acActiveIndex = -1;
  let acDebounce = null;

  function hideSuggestions() {
    acSuggestions = [];
    acActiveIndex = -1;
    if (suggestionsListEl) {
      suggestionsListEl.style.display = "none";
      suggestionsListEl.innerHTML = "";
    }
    if (addressInp) addressInp.setAttribute("aria-expanded", "false");
  }

  function renderSuggestions(items) {
    acSuggestions = items;
    acActiveIndex = -1;
    if (!suggestionsListEl) return;
    if (!items || items.length === 0) {
      hideSuggestions();
      return;
    }
    suggestionsListEl.innerHTML = items
      .map(
        (item, idx) => `
      <li class="address-suggestion-item" role="option" data-index="${idx}">
        <div>
          <span class="suggestion-main">${escapeHtml(item.text)}</span>
          ${item.description ? `<span class="suggestion-sub">${escapeHtml(item.description)}</span>` : ""}
        </div>
        ${item.next === "Find" ? '<span class="suggestion-drill">Expand ›</span>' : ""}
      </li>
    `
      )
      .join("");
    suggestionsListEl.style.display = "block";
    if (addressInp) addressInp.setAttribute("aria-expanded", "true");
  }

  async function selectSuggestion(item) {
    if (!item) return;
    if (item.next === "Find") {
      try {
        const res = await fetch(
          `/api/address-autocomplete/find?q=${encodeURIComponent(addressInp.value.trim())}&lastId=${encodeURIComponent(item.id)}`
        );
        const data = await res.json();
        if (data.ok) {
          renderSuggestions(data.suggestions || []);
        }
      } catch (_) {}
      return;
    }

    hideSuggestions();
    try {
      const res = await fetch(
        `/api/address-autocomplete/retrieve?id=${encodeURIComponent(item.id)}`
      );
      const data = await res.json();
      if (data.ok && data.address) {
        if (addressInp) addressInp.value = data.address.street || "";
        if (unitInp && data.address.unit) unitInp.value = data.address.unit;
        if (cityInp && data.address.city) cityInp.value = data.address.city;
        if (
          provinceSelect &&
          data.address.province &&
          provinceSelect.querySelector(`option[value="${data.address.province}"]`)
        ) {
          provinceSelect.value = data.address.province;
        }
        if (postalInp && data.address.postalCode) {
          postalInp.value = formatPostal(data.address.postalCode);
          await fetchCanadaPostRates();
        } else {
          recalculateTotals();
        }
      }
    } catch (_) {}
  }

  if (addressInp) {
    addressInp.addEventListener("input", () => {
      if (!state.config.addressCompleteConfigured) return;
      clearTimeout(acDebounce);
      const query = addressInp.value.trim();
      if (query.length < 3) {
        hideSuggestions();
        return;
      }
      acDebounce = setTimeout(async () => {
        try {
          const res = await fetch(
            `/api/address-autocomplete/find?q=${encodeURIComponent(query)}`
          );
          const data = await res.json();
          if (data.ok && Array.isArray(data.suggestions)) {
            renderSuggestions(data.suggestions);
          } else {
            hideSuggestions();
          }
        } catch (_) {
          hideSuggestions();
        }
      }, 280);
    });

    addressInp.addEventListener("keydown", (e) => {
      if (!acSuggestions.length || suggestionsListEl?.style.display === "none") {
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        acActiveIndex = (acActiveIndex + 1) % acSuggestions.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        acActiveIndex =
          (acActiveIndex - 1 + acSuggestions.length) % acSuggestions.length;
      } else if (e.key === "Enter" && acActiveIndex >= 0) {
        e.preventDefault();
        selectSuggestion(acSuggestions[acActiveIndex]);
        return;
      } else if (e.key === "Escape") {
        hideSuggestions();
        return;
      }
      suggestionsListEl
        ?.querySelectorAll(".address-suggestion-item")
        .forEach((el, idx) => {
          el.classList.toggle("is-active", idx === acActiveIndex);
        });
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".address-autocomplete-wrap")) {
        hideSuggestions();
      }
    });
  }

  if (suggestionsListEl) {
    suggestionsListEl.addEventListener("click", (e) => {
      const li = e.target.closest(".address-suggestion-item");
      if (!li) return;
      const idx = Number(li.getAttribute("data-index"));
      selectSuggestion(acSuggestions[idx]);
    });
  }

  // =========================================================================
  // 6. STRIPE ELEMENTS (EXPRESS CHECKOUT + PAYMENT ELEMENT) & COD TOGGLE
  // =========================================================================
  function setPaymentMethod(method) {
    state.paymentMethod =
      method === "cash_on_delivery" ? "cash_on_delivery" : "stripe";
    const isStripe = state.paymentMethod === "stripe";

    if (payTabStripe) {
      payTabStripe.classList.toggle("is-active", isStripe);
      payTabStripe.setAttribute("aria-selected", String(isStripe));
    }
    if (payTabCod) {
      payTabCod.classList.toggle("is-active", !isStripe);
      payTabCod.setAttribute("aria-selected", String(!isStripe));
    }
    if (stripePaymentSection) {
      stripePaymentSection.style.display = isStripe ? "flex" : "none";
    }
    if (codPaymentSection) {
      codPaymentSection.style.display = isStripe ? "none" : "block";
    }
    showFormAlert("");
    updateSubmitButtonLabel();
  }

  if (payTabStripe) {
    payTabStripe.addEventListener("click", () => setPaymentMethod("stripe"));
  }
  if (payTabCod) {
    payTabCod.addEventListener("click", () =>
      setPaymentMethod("cash_on_delivery")
    );
  }

  function initStripeElements(amountCad) {
    if (!state.config.stripeConfigured || !state.config.publishableKey) {
      if (stripeConfigNotice) {
        stripeConfigNotice.textContent =
          "Stripe is not configured on the server yet. Please configure STRIPE_PUBLISHABLE_KEY and STRIPE_SECRET_KEY in .env or select Cash on Delivery.";
        stripeConfigNotice.style.display = "block";
      }
      return;
    }

    if (typeof window.Stripe !== "function") {
      if (stripeConfigNotice) {
        stripeConfigNotice.textContent =
          "Stripe.js failed to load. Please refresh the page or check your connection.";
        stripeConfigNotice.style.display = "block";
      }
      return;
    }

    const cents = Math.max(50, Math.round((Number(amountCad) || 1) * 100));
    state.elementsAmountCents = cents;
    state.stripe = window.Stripe(state.config.publishableKey);

    state.elements = state.stripe.elements({
      mode: "payment",
      amount: cents,
      currency: "cad",
      appearance: {
        theme: "flat",
        variables: {
          colorPrimary: "#111111",
          colorBackground: "#FFFFFF",
          colorText: "#111111",
          colorDanger: "#a93226",
          fontFamily: '"Plus Jakarta Sans", -apple-system, sans-serif',
          borderRadius: "0px",
          spacingUnit: "4px",
        },
        rules: {
          ".Input": {
            border: "1px solid #E8E5DF",
            boxShadow: "none",
            padding: "12px 14px",
          },
          ".Input:focus": {
            border: "1px solid #111111",
            boxShadow: "0 0 0 1px #111111",
          },
          ".Label": {
            fontSize: "11px",
            fontWeight: "600",
            letterSpacing: "0.12em",
            textTransform: "uppercase",
          },
        },
      },
    });

    // Express Checkout Element (Apple Pay, Google Pay, Link — shown only if eligible)
    const expressEl = state.elements.create("expressCheckout", {
      emailRequired: true,
      phoneNumberRequired: true,
      layout: {
        maxColumns: 2,
        maxRows: 1,
        overflow: "auto",
      },
    });

    expressEl.on("ready", ({ availablePaymentMethods }) => {
      const hasAny =
        availablePaymentMethods &&
        Object.values(availablePaymentMethods).some(Boolean);
      if (expressWrapper) {
        expressWrapper.style.display = hasAny ? "block" : "none";
      }
    });

    expressEl.on("click", (event) => {
      // If Delivery is selected, ensure valid postal/address & shipping rate exist before sheet opens
      if (state.fulfillmentMethod === "delivery") {
        if (!validateDeliverySection()) {
          showFormAlert(
            "Please complete your Canadian delivery address and select a Canada Post shipping option before Express Checkout."
          );
          event.reject();
          return;
        }
      }
      event.resolve({
        emailRequired: true,
        phoneNumberRequired: true,
      });
    });

    expressEl.on("confirm", async (event) => {
      await handleStripeConfirmation({
        expressBillingDetails: event.billingDetails || null,
        paymentFailedCallback: event.paymentFailed,
      });
    });

    expressEl.mount("#express-checkout-element");
    state.expressElement = expressEl;

    // Standard Payment Element
    const paymentEl = state.elements.create("payment", {
      layout: "tabs",
    });
    paymentEl.mount("#payment-element");
    state.paymentElement = paymentEl;
  }

  function syncStripeElementsAmount(grandTotalCad) {
    if (!state.elements) return;
    const nextCents = Math.max(50, Math.round((Number(grandTotalCad) || 1) * 100));
    if (nextCents !== state.elementsAmountCents) {
      state.elementsAmountCents = nextCents;
      try {
        state.elements.update({ amount: nextCents });
      } catch (_) {}
    }
  }

  // =========================================================================
  // 7. FORM VALIDATION & ORDER SUBMISSION
  // =========================================================================
  function validateDeliverySection() {
    let ok = true;
    let firstInvalid = null;

    const addrVal = addressInp?.value.trim() || "";
    if (!addrVal || addrVal.length < 3) {
      showFieldError(addressInp, "Please enter a complete street address");
      if (!firstInvalid) firstInvalid = addressInp;
      ok = false;
    }

    const cityVal = cityInp?.value.trim() || "";
    if (!cityVal || cityVal.length < 2) {
      showFieldError(cityInp, "Please enter your city");
      if (!firstInvalid) firstInvalid = cityInp;
      ok = false;
    }

    const postalVal = postalInp?.value.trim() || "";
    if (!postalVal || !normalizePostal(postalVal)) {
      showFieldError(
        postalInp,
        "Please enter a valid Canadian postal code (e.g. M5V 2Z3)"
      );
      if (!firstInvalid) firstInvalid = postalInp;
      ok = false;
    }

    if (!(isRentalMode && state.useWhiteGloveCourier)) {
      if (!state.selectedRate) {
        showFormAlert(
          state.ratesError ||
            "Please select a Canada Post shipping option before completing your order."
        );
        ok = false;
      }
    }

    if (firstInvalid) firstInvalid.focus();
    return ok;
  }

  function validateForm({ allowMissingContactFromExpress = false } = {}) {
    clearErrors();
    let ok = true;
    let firstInvalid = null;

    if (isRentalMode) {
      const dStart = parseLocalDate(rentalStartDateInp?.value);
      const dEnd = parseLocalDate(rentalEndDateInp?.value);
      if (!dStart) {
        showFieldError(rentalStartDateInp, "Please select rental start date");
        if (!firstInvalid) firstInvalid = rentalStartDateInp;
        ok = false;
      }
      if (!dEnd) {
        showFieldError(rentalEndDateInp, "Please select rental return date");
        if (!firstInvalid) firstInvalid = rentalEndDateInp;
        ok = false;
      } else if (dStart && dEnd <= dStart) {
        showFieldError(
          rentalEndDateInp,
          "Return date must be at least 1 day after start date"
        );
        if (!firstInvalid) firstInvalid = rentalEndDateInp;
        ok = false;
      } else if (state.rentalConflict) {
        showFieldError(
          rentalEndDateInp,
          `Selected dates overlap with an existing booking (${state.rentalConflict}). Please choose different dates.`
        );
        if (!firstInvalid) firstInvalid = rentalEndDateInp;
        ok = false;
      }
    }

    if (!allowMissingContactFromExpress) {
      if (!firstNameInp?.value.trim()) {
        showFieldError(firstNameInp, "Please enter your first name");
        if (!firstInvalid) firstInvalid = firstNameInp;
        ok = false;
      }
      if (!lastNameInp?.value.trim()) {
        showFieldError(lastNameInp, "Please enter your last name");
        if (!firstInvalid) firstInvalid = lastNameInp;
        ok = false;
      }
      if (!isValidEmail(emailInp?.value)) {
        showFieldError(
          emailInp,
          "Please enter a valid email address for order confirmation"
        );
        if (!firstInvalid) firstInvalid = emailInp;
        ok = false;
      }
      if (!isValidPhone(phoneInp?.value)) {
        showFieldError(
          phoneInp,
          "Please enter a valid phone number (e.g. +1 416 555 0192)"
        );
        if (!firstInvalid) firstInvalid = phoneInp;
        ok = false;
      }
    }

    if (state.fulfillmentMethod === "delivery") {
      if (!validateDeliverySection()) {
        ok = false;
      }
    }

    if (firstInvalid) firstInvalid.focus();
    return ok;
  }

  function buildOrderRequestPayload(expressBilling = null) {
    let firstName = (firstNameInp?.value || "").trim();
    let lastName = (lastNameInp?.value || "").trim();
    let email = (emailInp?.value || "").trim();
    let phone = (phoneInp?.value || "").trim();

    if (expressBilling) {
      if ((!firstName || !lastName) && expressBilling.name) {
        const parts = String(expressBilling.name).trim().split(/\s+/);
        firstName = firstName || parts[0] || "Client";
        lastName = lastName || parts.slice(1).join(" ") || "Monroe";
      }
      if (!email && expressBilling.email) email = expressBilling.email;
      if (!phone && expressBilling.phone) phone = expressBilling.phone;
    }

    const isDelivery = state.fulfillmentMethod === "delivery";
    const isWhiteGlove = isRentalMode && state.useWhiteGloveCourier;
    const deliveryMethod = !isDelivery
      ? isRentalMode
        ? "showroom_fitting"
        : "showroom_pickup"
      : isWhiteGlove
        ? "white_glove_courier"
        : "canada_post";

    const postalNorm = isDelivery ? normalizePostal(postalInp?.value || "") : null;
    const shippingAddress = isDelivery
      ? {
          street: (addressInp?.value || "").trim(),
          unit: (unitInp?.value || "").trim() || null,
          city: (cityInp?.value || "").trim(),
          province: provinceSelect?.value || "ON",
          postalCode: postalNorm ? formatPostal(postalNorm) : "",
          country: "CA",
        }
      : null;

    let rentalDetails = null;
    if (isRentalMode) {
      const rp = getRentalPricing(state.rentalPiece);
      const depositAmt = Number(
        state.rentalSecurityDeposit ?? state.rentalPiece?.rental_deposit ?? 250
      );
      rentalDetails = {
        startDate: rentalStartDateInp?.value || "",
        endDate: rentalEndDateInp?.value || "",
        days: rp.days,
        basePrice: rp.basePrice,
        extraDays: rp.extraDays,
        extraCost: rp.extraCost,
        dailyExtraRate: rp.dailyExtraRate,
        rentalTotal: rp.total,
        purpose: rentalPurposeSelect?.value || "Editorial / Photoshoot",
        depositAmount: depositAmt,
        securityDeposit: depositAmt,
        bufferDays: state.rentalBufferDays || 2,
        depositStatus: "pending",
      };
    }

    return {
      items: getActiveOrderItemsPayload(),
      isRental: isRentalMode,
      rentalStartDate: rentalDetails?.startDate || "",
      rentalEndDate: rentalDetails?.endDate || "",
      rental_details: rentalDetails,
      first_name: firstName,
      last_name: lastName,
      customer_name: [firstName, lastName].filter(Boolean).join(" "),
      email,
      phone,
      social_handle: (socialInp?.value || "").trim() || null,
      fulfillment_method: state.fulfillmentMethod,
      delivery_method: deliveryMethod,
      shipping_service_code: isDelivery && !isWhiteGlove
        ? state.selectedRate?.serviceCode || null
        : null,
      shipping_address: shippingAddress,
      province: isDelivery ? provinceSelect?.value || "ON" : "ON",
      postal_code: postalNorm ? formatPostal(postalNorm) : "",
      payment_method: state.paymentMethod,
      notes: (document.getElementById("checkout-notes")?.value || "").trim() || null,
    };
  }

  function getStableIdempotencyKey(payload) {
    const signature = JSON.stringify({
      items: payload.items,
      fulfillment: payload.fulfillment_method,
      service: payload.shipping_service_code,
      postal: payload.postal_code,
      email: payload.email,
      total: state.pricing.grandTotal,
    });
    if (signature !== state.attemptSignature || !state.attemptIdempotencyKey) {
      state.attemptSignature = signature;
      state.attemptIdempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `mcs-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return state.attemptIdempotencyKey;
  }

  async function sendOrderNotificationEmail(orderPayload, stage = "checkout") {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const res = await fetch("/api/send-order-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage,
          order: { ...orderPayload, stage },
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      return await res.json();
    } catch (_) {
      return null;
    }
  }

  async function handleStripeConfirmation({
    expressBillingDetails = null,
    paymentFailedCallback = null,
  } = {}) {
    if (state.isSubmitting) return;
    const isExpress = Boolean(expressBillingDetails);

    if (!validateForm({ allowMissingContactFromExpress: isExpress })) {
      if (paymentFailedCallback) paymentFailedCallback({ reason: "invalid_shipping_address" });
      return;
    }

    if (!state.stripe || !state.elements) {
      showFormAlert("Stripe payment form is not initialized.");
      if (paymentFailedCallback) paymentFailedCallback({ reason: "fail" });
      return;
    }

    setLoadingState(true, "Securing payment…");
    showFormAlert("");

    try {
      const { error: submitError } = await state.elements.submit();
      if (submitError) {
        showFormAlert(submitError.message || "Please check your payment details.");
        if (paymentFailedCallback) paymentFailedCallback({ reason: "fail" });
        return;
      }

      const orderPayload = buildOrderRequestPayload(expressBillingDetails);
      orderPayload.idempotency_key = getStableIdempotencyKey(orderPayload);

      const intentRes = await fetch("/api/create-payment-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(orderPayload),
      });
      const intentData = await intentRes.json();

      if (!intentRes.ok || !intentData.clientSecret) {
        const msg = intentData.error || "Could not create payment intent.";
        showFormAlert(msg);
        if (paymentFailedCallback) paymentFailedCallback({ reason: "fail" });
        return;
      }

      const returnUrl = `${window.location.origin}${window.location.pathname}${
        isRentalMode
          ? `?mode=rental&productId=${encodeURIComponent(rentalProductId || "")}`
          : ""
      }`;

      const { error: confirmError, paymentIntent } =
        await state.stripe.confirmPayment({
          elements: state.elements,
          clientSecret: intentData.clientSecret,
          confirmParams: {
            return_url: returnUrl,
            receipt_email: orderPayload.email || undefined,
          },
          redirect: "if_required",
        });

      if (confirmError) {
        showFormAlert(
          confirmError.message || "Payment was declined. Please check your card details."
        );
        if (paymentFailedCallback) paymentFailedCallback({ reason: "fail" });
        return;
      }

      if (paymentIntent && paymentIntent.id) {
        await verifyAndFinalizePayment(paymentIntent.id);
      }
    } catch (err) {
      showFormAlert(err.message || "An unexpected error occurred during payment.");
      if (paymentFailedCallback) paymentFailedCallback({ reason: "fail" });
    } finally {
      setLoadingState(false);
    }
  }

  async function verifyAndFinalizePayment(paymentIntentId) {
    const confirmRes = await fetch("/api/confirm-payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payment_intent_id: paymentIntentId }),
    });
    const confirmData = await confirmRes.json();
    if (!confirmRes.ok || !confirmData.ok) {
      throw new Error(confirmData.error || "Could not verify payment confirmation.");
    }

    if (confirmData.pending) {
      showFormAlert(
        "Your payment is currently processing. We will email your confirmation shortly."
      );
      return;
    }

    if (!isRentalMode) {
      await clearCart();
    }

    showConfirmationScreen(confirmData.order);
  }

  async function handleCashOnDeliverySubmit() {
    if (state.isSubmitting) return;
    if (!validateForm()) return;

    setLoadingState(true, "Confirming order…");
    showFormAlert("");

    try {
      const orderPayload = buildOrderRequestPayload();
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(orderPayload),
      });
      const data = await res.json();
      if (!res.ok) {
        showFormAlert(
          data.error || "Could not validate your order. Please check your details."
        );
        return;
      }

      if (!isRentalMode) {
        await clearCart();
      }
      showConfirmationScreen(data.order);
    } catch (err) {
      showFormAlert(err.message || "Could not submit your order.");
    } finally {
      setLoadingState(false);
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (state.paymentMethod === "cash_on_delivery") {
      handleCashOnDeliverySubmit();
    } else {
      handleStripeConfirmation();
    }
  });

  form.addEventListener("input", (e) => {
    if (e.target.classList.contains("field-error")) {
      e.target.classList.remove("field-error");
      const container = e.target.closest(".checkout-field") || e.target.parentElement;
      const msg = container?.querySelector(".field-error-msg");
      if (msg) msg.remove();
    }
  });

  // =========================================================================
  // 8. STEP 6 — ORDER CONFIRMATION & TRACKING RENDERING
  // =========================================================================
  function renderConfirmationSummaryHtml(order) {
    if (!order) return "";
    const isPickup = order.fulfillment_method === "pickup";
    const isCod =
      order.payment_method === "cash_on_delivery" ||
      order.payment_status === "cod_pending";

    const paymentBadge = isCod
      ? "Cash on Delivery (Pending Settlement)"
      : "Paid via Stripe";

    const shipmentStatusText = isPickup
      ? "Ready / Scheduled for Showroom Pickup"
      : order.tracking_number
        ? order.tracking?.latestStatusText || "Dispatched via Canada Post"
        : "Confirmed — Awaiting Studio Dispatch";

    const addr = order.shipping_address || {};
    const formattedAddr = [
      addr.street,
      addr.unit,
      addr.city,
      addr.province,
      addr.postalCode,
    ]
      .filter(Boolean)
      .join(", ");

    const pickupLoc = order.pickup_location || state.config.showroom;
    const itemsHtml = (order.items || [])
      .map(
        (it) => `
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">
            ${escapeHtml(it.brand ? `${it.brand} — ` : "")}${escapeHtml(it.title)}
            ${it.selected_size ? ` (${escapeHtml(it.selected_size)})` : ""}
            × ${Number(it.quantity) || 1}
          </span>
          <span class="checkout-success-row-value">${fmt((Number(it.price) || 0) * (Number(it.quantity) || 1))}</span>
        </div>
      `
      )
      .join("");

    let trackingBlockHtml = "";
    if (!isPickup) {
      if (order.tracking_number) {
        const eventsHtml =
          Array.isArray(order.tracking?.events) && order.tracking.events.length > 0
            ? `<ul class="tracking-events-list">${order.tracking.events
                .slice(0, 5)
                .map(
                  (ev) =>
                    `<li><span>${escapeHtml(ev.description)} ${ev.location ? `(${escapeHtml(ev.location)})` : ""}</span><span>${escapeHtml(ev.date)}</span></li>`
                )
                .join("")}</ul>`
            : "";

        trackingBlockHtml = `
          <div class="checkout-success-row">
            <span class="checkout-success-row-label">Canada Post Tracking</span>
            <span class="checkout-success-row-value">
              ${escapeHtml(order.tracking_number)}
              ${
                order.tracking_url
                  ? `<br><a href="${escapeHtml(order.tracking_url)}" target="_blank" rel="noopener" class="checkout-tracking-link">Track on Canada Post ↗</a>`
                  : ""
              }
            </span>
          </div>
          ${eventsHtml}
        `;
      } else {
        trackingBlockHtml = `
          <div class="checkout-success-row">
            <span class="checkout-success-row-label">Shipment Tracking</span>
            <span class="checkout-success-row-value">Pending dispatch — tracking number will appear once shipped by studio</span>
          </div>
        `;
      }
    }

    return `
      <div class="confirm-card">
        <div class="confirm-card-title">Payment &amp; Customer</div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Order Number</span>
          <span class="checkout-success-row-value">${escapeHtml(order.order_number || order.order_ref)}</span>
        </div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Payment</span>
          <span class="checkout-success-row-value"><span class="status-pill">${escapeHtml(paymentBadge)}</span></span>
        </div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Client</span>
          <span class="checkout-success-row-value">${escapeHtml(order.customer_name || "")}</span>
        </div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Email</span>
          <span class="checkout-success-row-value">${escapeHtml(order.email || "")}</span>
        </div>
      </div>

      <div class="confirm-card">
        <div class="confirm-card-title">${isPickup ? "Local Pickup Details" : "Delivery &amp; Shipping"}</div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Fulfillment</span>
          <span class="checkout-success-row-value">${isPickup ? "Local Pickup (Showroom)" : "Delivery (Canada Post)"}</span>
        </div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Status</span>
          <span class="checkout-success-row-value">${escapeHtml(shipmentStatusText)}</span>
        </div>
        ${
          isPickup
            ? `
          <div class="checkout-success-row">
            <span class="checkout-success-row-label">Location</span>
            <span class="checkout-success-row-value">
              ${escapeHtml(pickupLoc.name)}<br>
              ${escapeHtml(pickupLoc.address)}, ${escapeHtml(pickupLoc.city)}, ${escapeHtml(pickupLoc.province)} ${escapeHtml(pickupLoc.postalCode)}<br>
              <em>${escapeHtml(pickupLoc.instructions)}</em>
            </span>
          </div>
        `
            : `
          <div class="checkout-success-row">
            <span class="checkout-success-row-label">Service</span>
            <span class="checkout-success-row-value">${escapeHtml(order.shipping_service_name || "Canada Post")}</span>
          </div>
          ${
            order.estimated_delivery
              ? `<div class="checkout-success-row"><span class="checkout-success-row-label">Est. Delivery</span><span class="checkout-success-row-value">${escapeHtml(order.estimated_delivery)}</span></div>`
              : ""
          }
          <div class="checkout-success-row">
            <span class="checkout-success-row-label">Destination</span>
            <span class="checkout-success-row-value">${escapeHtml(formattedAddr || order.branch_or_address || "")}</span>
          </div>
          ${trackingBlockHtml}
        `
        }
      </div>

      <div class="confirm-card full-width">
        <div class="confirm-card-title">Order Summary</div>
        ${itemsHtml}
        <div class="checkout-success-row" style="margin-top:8px;border-top:1px solid #E8E5DF;padding-top:10px;">
          <span class="checkout-success-row-label">Subtotal</span>
          <span class="checkout-success-row-value">${fmt(order.subtotal_amount)}</span>
        </div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Shipping</span>
          <span class="checkout-success-row-value">${Number(order.shipping_fee) > 0 ? fmt(order.shipping_fee) : "Complimentary (CA$0.00)"}</span>
        </div>
        <div class="checkout-success-row">
          <span class="checkout-success-row-label">Tax (${escapeHtml(order.tax_label || "CAD Tax")})</span>
          <span class="checkout-success-row-value">${fmt(order.tax_amount)}</span>
        </div>
        ${
          order.isRental && order.rental_details
            ? `
          <div class="checkout-success-row" style="margin-top:8px;border-top:1px dashed #E8E5DF;padding-top:10px;">
            <span class="checkout-success-row-label">Rental Period</span>
            <span class="checkout-success-row-value">${escapeHtml(order.rental_details.startDate || "—")} → ${escapeHtml(order.rental_details.endDate || "—")} (${Number(order.rental_details.days) || 3} days)</span>
          </div>
          <div class="checkout-success-row">
            <span class="checkout-success-row-label">Refundable Security Hold</span>
            <span class="checkout-success-row-value">${fmt(order.security_deposit || order.rental_details.securityDeposit || order.rental_details.depositAmount || 250)} (${escapeHtml(order.rental_details.depositStatus || "pending")})</span>
          </div>
          ${
            order.return_tracking_number
              ? `<div class="checkout-success-row"><span class="checkout-success-row-label">Return Tracking</span><span class="checkout-success-row-value">${escapeHtml(order.return_tracking_number)}</span></div>`
              : ""
          }
        `
            : ""
        }
        <div class="checkout-success-row" style="font-weight:600;border-top:1px solid #111;margin-top:6px;padding-top:10px;">
          <span class="checkout-success-row-label" style="color:#111;">Total (CAD)</span>
          <span class="checkout-success-row-value">${fmt(order.total_amount)}</span>
        </div>
      </div>
    `;
  }

  function showConfirmationScreen(order) {
    layoutEl.style.display = "none";
    emptyEl.style.display = "none";
    if (rentalBanner) rentalBanner.style.display = "none";
    const pageHeader = document.querySelector(".checkout-page-header");
    if (pageHeader) pageHeader.style.display = "none";

    const orderNumEl = document.getElementById("checkout-order-number");
    if (orderNumEl) {
      orderNumEl.textContent = `#${order?.order_number || order?.order_ref || "CONFIRMED"}`;
    }

    const kicker = document.getElementById("checkout-success-kicker");
    const title = document.getElementById("checkout-success-title");
    const text = document.getElementById("checkout-success-text");
    const isCod =
      order?.payment_method === "cash_on_delivery" ||
      order?.payment_status === "cod_pending";
    const isPickup = order?.fulfillment_method === "pickup";

    if (kicker) {
      kicker.textContent = order?.isRental
        ? "RENTAL RESERVATION CONFIRMED"
        : isCod
          ? "ORDER CONFIRMED — CASH ON DELIVERY"
          : "PAYMENT & ORDER CONFIRMED";
    }
    if (title) {
      title.textContent = order?.isRental ? "Reservation Confirmed" : "Thank You";
    }
    if (text) {
      text.textContent = isPickup
        ? "Your order is confirmed for Local Pickup at Monroe Studio Showroom (Queen St W, Toronto, ON). Our studio team will reach out to coordinate your appointment window."
        : "Your payment is confirmed and your order has been received. Canada Post tracking details will appear here and via email once our studio dispatches your parcel.";
    }

    const summaryEl = document.getElementById("checkout-success-summary");
    if (summaryEl) {
      summaryEl.innerHTML = renderConfirmationSummaryHtml(order);
    }

    successEl.style.display = "block";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // =========================================================================
  // 9. ORDER TRACKING LOOKUP PANEL
  // =========================================================================
  if (lookupToggleBtn && lookupPanel) {
    lookupToggleBtn.addEventListener("click", () => {
      const visible = lookupPanel.style.display !== "none";
      lookupPanel.style.display = visible ? "none" : "block";
    });
  }
  if (lookupCloseBtn && lookupPanel) {
    lookupCloseBtn.addEventListener("click", () => {
      lookupPanel.style.display = "none";
    });
  }
  if (lookupForm) {
    lookupForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const orderNum = (
        document.getElementById("lookup-order-number")?.value || ""
      ).trim();
      const email = (document.getElementById("lookup-email")?.value || "").trim();
      if (!orderNum || !email || !lookupResultEl) return;

      lookupResultEl.style.display = "block";
      lookupResultEl.innerHTML =
        '<div class="rates-empty-state">Checking order status…</div>';

      try {
        const res = await fetch(
          `/api/orders/lookup?orderNumber=${encodeURIComponent(orderNum)}&email=${encodeURIComponent(email)}`
        );
        const data = await res.json();
        if (!res.ok || !data.ok) {
          lookupResultEl.innerHTML = `<div class="rates-error-state">${escapeHtml(data.error || "Order not found.")}</div>`;
          return;
        }
        lookupResultEl.innerHTML = `<div class="checkout-confirmation-grid">${renderConfirmationSummaryHtml(data.order)}</div>`;
      } catch (err) {
        lookupResultEl.innerHTML =
          '<div class="rates-error-state">Could not retrieve order status right now.</div>';
      }
    });
  }

  // =========================================================================
  // 10. VIEW RENDERING (STANDARD BAG VS ARCHIVE RENTAL)
  // =========================================================================
  async function updateQuantity(id, delta) {
    if (delta > 0) {
      const cartItem = state.cart.find((i) => String(i.id) === String(id));
      const prod =
        typeof window.getProductById === "function"
          ? window.getProductById(id)
          : null;
      const availableStock =
        prod && prod.stock !== undefined && prod.stock !== null
          ? Number(prod.stock)
          : 1;
      if (prod && (prod.isSold || availableStock <= 0)) {
        showFormAlert("This archival piece is currently sold out.");
        return;
      }
      if (cartItem && cartItem.quantity + delta > availableStock) {
        showFormAlert(`Only ${availableStock} unit(s) available in archive.`);
        return;
      }
    }
    if (typeof window.updateCartItemQtyInSupabase === "function") {
      await window.updateCartItemQtyInSupabase(id, delta);
    }
    await loadCart();
    render();
  }

  async function removeItem(id) {
    if (typeof window.removeCartItemFromSupabase === "function") {
      await window.removeCartItemFromSupabase(id);
    }
    await loadCart();
    render();
  }

  if (itemsListEl) {
    itemsListEl.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const action = btn.getAttribute("data-action");
      const id = btn.getAttribute("data-id");
      if (!id) return;
      if (action === "dec") updateQuantity(id, -1);
      else if (action === "inc") updateQuantity(id, 1);
      else if (action === "remove") removeItem(id);
    });
  }

  async function renderRentalView() {
    initRentalDatePickers();

    const pageKicker = document.getElementById("checkout-kicker");
    const pageTitle = document.getElementById("checkout-title");
    const crumbParent = document.getElementById("checkout-crumb-parent");
    const crumbActive = document.getElementById("checkout-crumb-active");
    const sectionTitle = document.getElementById("checkout-section-title");
    const notesLabel = document.getElementById("checkout-notes-label");
    const modifyBagLink = document.getElementById("modify-bag-link");

    if (pageKicker) pageKicker.textContent = "ARCHIVE RENTAL — MONROE STUDIO";
    if (pageTitle) pageTitle.textContent = "Rental Reservation";
    if (crumbParent) {
      crumbParent.textContent = "Archive Rental";
      crumbParent.href = "rental.html";
    }
    if (crumbActive) crumbActive.textContent = "Rental Booking";
    if (sectionTitle) sectionTitle.textContent = "Archival Piece";
    if (notesLabel) {
      notesLabel.innerHTML =
        'Rental Notes, Height/Measurements &amp; Event Details <span class="opt-label">(Optional)</span>';
    }
    if (modifyBagLink) {
      modifyBagLink.textContent = "← Browse more archive rental pieces";
      modifyBagLink.href = "rental.html";
    }

    if (rentalBanner) rentalBanner.style.display = "flex";
    if (rentalOptionsBox) rentalOptionsBox.style.display = "block";
    if (rentalPurposeGroup) rentalPurposeGroup.style.display = "flex";
    if (rentalDeliveryBar) rentalDeliveryBar.style.display = "block";

    state.rentalPiece = await resolveRentalProduct(rentalProductId);
    if (!state.rentalPiece) {
      emptyEl.style.display = "block";
      layoutEl.style.display = "none";
      return;
    }

    emptyEl.style.display = "none";
    layoutEl.style.display = "grid";

    if (itemsCountEl) itemsCountEl.textContent = "1 archival piece";
    const imgSrc = escapeHtml(
      sanitizeImageUrl(
        (state.rentalPiece.images && state.rentalPiece.images[0]) ||
          "img/Monreo.png"
      )
    );
    const brand = escapeHtml(state.rentalPiece.brand || "Monroe Archive");
    const title = escapeHtml(state.rentalPiece.title || "Archival piece");
    const size = state.rentalPiece.details?.size
      ? escapeHtml(state.rentalPiece.details.size)
      : "";
    const baseRentalFee =
      state.rentalPiece.rentalPrice ||
      Math.max(120, Math.round((Number(state.rentalPiece.price) || 400) * 0.25));

    if (itemsListEl) {
      itemsListEl.innerHTML = `
        <div class="checkout-item" data-id="${escapeHtml(state.rentalPiece.id)}">
          <img src="${imgSrc}" alt="${brand} ${title}" class="checkout-item-img" loading="lazy" onerror="this.onerror=null;this.src='img/Monreo.png';">
          <div class="checkout-item-info">
            <span class="checkout-item-brand">${brand}</span>
            <span class="checkout-item-title">${title} <span class="checkout-item-badge-rent">Rental</span></span>
            ${size ? `<span class="checkout-item-size">Size: ${size}</span>` : ""}
            <span class="checkout-item-unit-price">3-Day baseline: ${fmt(baseRentalFee)}</span>
          </div>
          <span class="checkout-item-price" id="rental-item-live-price">${fmt(baseRentalFee)}</span>
        </div>
      `;
    }

    // Default rental mode to Local Pickup (showroom fitting) while keeping Delivery selectable
    setFulfillmentMethod("pickup");
    fetchRentalAvailability(state.rentalPiece.id);
    if (!state.stripe) {
      initStripeElements(state.pricing.grandTotal);
    }
  }

  function renderStandardBagView() {
    if (rentalBanner) rentalBanner.style.display = "none";
    if (rentalOptionsBox) rentalOptionsBox.style.display = "none";
    if (rentalPurposeGroup) rentalPurposeGroup.style.display = "none";
    if (rentalDeliveryBar) rentalDeliveryBar.style.display = "none";

    const cart = state.cart;
    if (cart.length === 0) {
      emptyEl.style.display = "block";
      layoutEl.style.display = "none";
      syncGlobalCart(cart);
      return;
    }

    emptyEl.style.display = "none";
    layoutEl.style.display = "grid";

    const totalPieces = cart.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
    if (itemsCountEl) {
      itemsCountEl.textContent = `${totalPieces} ${totalPieces === 1 ? "piece" : "pieces"}`;
    }

    if (itemsListEl) {
      itemsListEl.innerHTML = cart
        .map((item) => {
          const id = escapeHtml(item.id);
          const brand = escapeHtml(item.brand || "");
          const title = escapeHtml(item.title || "Archival piece");
          const imgSrc = escapeHtml(sanitizeImageUrl(item.image));
          const size = item.selected_size || getLiveProductSize(item.id);
          const qty = Math.max(1, Number(item.quantity) || 1);
          const unitPrice = Number(item.price) || 0;

          return `
            <div class="checkout-item" data-id="${id}">
              <img src="${imgSrc}" alt="${brand} ${title}" class="checkout-item-img" loading="lazy" onerror="this.onerror=null;this.src='img/Monreo.png';">
              <div class="checkout-item-info">
                ${brand ? `<span class="checkout-item-brand">${brand}</span>` : ""}
                <span class="checkout-item-title">${title}</span>
                ${size ? `<span class="checkout-item-size">Size: ${escapeHtml(size)}</span>` : ""}
                <span class="checkout-item-unit-price">${fmt(unitPrice)} each</span>
                <div class="checkout-item-actions">
                  <div class="checkout-stepper">
                    <button type="button" data-action="dec" data-id="${id}" aria-label="Decrease quantity">−</button>
                    <span class="checkout-stepper-val">${qty}</span>
                    <button type="button" data-action="inc" data-id="${id}" aria-label="Increase quantity">+</button>
                  </div>
                  <button type="button" class="checkout-item-remove-btn" data-action="remove" data-id="${id}">Remove</button>
                </div>
              </div>
              <span class="checkout-item-price">${fmt(unitPrice * qty)}</span>
            </div>
          `;
        })
        .join("");
    }

    setFulfillmentMethod(state.fulfillmentMethod);
    if (!state.stripe) {
      initStripeElements(state.pricing.grandTotal);
    }
  }

  function render() {
    if (isRentalMode) {
      renderRentalView();
    } else {
      renderStandardBagView();
    }
  }

  // =========================================================================
  // 11. INITIALIZATION & STRIPE 3DS RETURN HANDLING
  // =========================================================================
  async function loadCheckoutConfig() {
    try {
      const res = await fetch("/api/checkout/config");
      if (res.ok) {
        const cfg = await res.json();
        state.config = { ...state.config, ...cfg };
      }
    } catch (_) {}

    if (pickupDetailsEl && state.config.showroom) {
      const s = state.config.showroom;
      pickupDetailsEl.innerHTML = `
        <strong>${escapeHtml(s.name)}</strong><br>
        ${escapeHtml(s.address)}, ${escapeHtml(s.city)}, ${escapeHtml(s.province)}<br>
        ${escapeHtml(s.postalCode)}<br>
        <span class="pickup-note">${escapeHtml(s.instructions)}</span>
      `;
    }

    if (!state.config.addressCompleteConfigured) {
      if (autocompleteStatusTag) {
        autocompleteStatusTag.textContent = "Manual Entry";
      }
      if (autocompleteHelperNote) {
        autocompleteHelperNote.textContent =
          "Enter your Canadian street address below. AddressComplete suggestions activate once configured.";
        autocompleteHelperNote.style.display = "block";
      }
    }
  }

  async function handleRedirectReturn() {
    const paymentIntentId = urlParams.get("payment_intent");
    const redirectStatus = urlParams.get("redirect_status");

    if (paymentIntentId) {
      if (redirectStatus === "succeeded" || redirectStatus === "processing") {
        try {
          await verifyAndFinalizePayment(paymentIntentId);
          return true;
        } catch (err) {
          render();
          showFormAlert(
            err.message || "Payment verification failed. Please contact the studio."
          );
          return true;
        }
      } else {
        render();
        showFormAlert(
          "Payment was not completed. Please review your payment details and try again."
        );
        return true;
      }
    }
    return false;
  }

  const cartDrawerCheckoutBtn = document.getElementById("checkout-btn");
  if (cartDrawerCheckoutBtn) {
    cartDrawerCheckoutBtn.addEventListener("click", async (e) => {
      e.stopImmediatePropagation();
      if (typeof window.closeCartDrawer === "function") {
        window.closeCartDrawer();
      }
      if (isRentalMode) {
        window.location.href = "checkout.html";
        return;
      }
      await loadCart();
      if (state.cart.length > 0) {
        render();
        form.scrollIntoView({ behavior: "smooth" });
      }
    });
  }

  (async function initCheckout() {
    await Promise.all([loadCheckoutConfig(), loadCart()]);
    const handled = await handleRedirectReturn();
    if (!handled) {
      render();
    }
  })();
})();
