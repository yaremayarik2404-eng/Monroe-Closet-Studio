/**
 * MONROE CLOSET STUDIO — LUXURY EMAIL TEMPLATES
 * Generates editorial, high-fashion responsive emails for:
 * 1. Archive Rentals (dates, duration, purpose, client details, item)
 * 2. Purchase Orders (line items, pricing, delivery, client details)
 * 3. Fallback text/messages
 */

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatCad(amount) {
  const num = Number(amount) || 0;
  return `CA$${num.toLocaleString("en-CA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatDate(dateStr) {
  if (!dateStr) return "Not specified";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleDateString("uk-UA", {
      year: "numeric",
      month: "short",
      day: "numeric"
    });
  } catch (_) {
    return String(dateStr);
  }
}

/**
 * Main exportable template function
 * Supports both legacy string message and rich order payload
 */
function emailTemplate(data) {
  if (!data) {
    return renderSimpleMessage("Нове повідомлення від Monroe Closet");
  }

  // If a simple string was passed
  if (typeof data === "string") {
    return renderSimpleMessage(data);
  }

  // If rich order object was passed
  return renderOrderEmail(data);
}

/**
 * Renders simple text inside the luxury Monroe layout
 */
function renderSimpleMessage(message) {
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Monroe Closet Studio</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f6f6f5; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; color: #1a1a1a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f6f6f5; padding: 36px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width: 600px; width: 100%; background-color: #ffffff; border: 1px solid #e8e8e8; box-shadow: 0 4px 20px rgba(0,0,0,0.04);">
          <!-- Header -->
          <tr>
            <td style="padding: 36px 36px 24px; text-align: center; border-bottom: 1px solid #f0f0f0;">
              <h1 style="margin: 0 0 6px; font-family: 'Georgia', serif; font-size: 26px; letter-spacing: 0.25em; text-transform: uppercase; color: #111111; font-weight: 400;">MONROE</h1>
              <div style="font-size: 10px; letter-spacing: 0.28em; text-transform: uppercase; color: #888888;">Closet Studio • Archive Toronto</div>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding: 36px; font-size: 14px; line-height: 1.7; color: #333333; white-space: pre-line;">
              ${escapeHtml(message)}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="padding: 24px 36px; background-color: #fafafa; border-top: 1px solid #eeeeee; text-align: center; font-size: 11px; letter-spacing: 0.12em; color: #999999; text-transform: uppercase;">
              © 2026 Monroe Closet Studio • Toronto, ON
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;
}

function formatDateTime(dateStr) {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleString("uk-UA", {
      timeZone: "America/Toronto",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch (_) {
    return String(dateStr);
  }
}

function getDeliveryLabels(order = {}) {
  return {
    delivery: order.shipping_service_name || "Canada Post Delivery",
    pickup: "Monroe Studio Showroom Pickup (Toronto, ON)",
    canada_post_post_office: "Canada Post — Відділення (Post Office Pickup)",
    canada_post_expedited: "Canada Post Expedited Parcel",
    canada_post_xpresspost: "Canada Post Xpresspost",
    canada_post_returnable: "Canada Post Tracked Expedited + Return Label",
    white_glove_courier: "White Glove Toronto / GTA Courier",
    showroom_pickup: "Studio Showroom Pickup (Toronto, ON)",
    showroom_fitting: "Studio Showroom Fitting & Collection (Toronto, ON)",
    international: "Worldwide Express (DHL / FedEx)",
  };
}

function formatStructuredAddress(order = {}) {
  const addr = order.shipping_address;
  if (addr && typeof addr === "object") {
    const parts = [
      addr.street,
      addr.unit,
      addr.city,
      addr.province,
      addr.postalCode,
      addr.country,
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(", ");
  }
  const base = order.branch_or_address || order.address || "";
  const city = order.city || "";
  if (base && city && !base.toLowerCase().includes(city.toLowerCase())) {
    return `${base}, ${city}`;
  }
  return base || "Не вказано";
}

function extractOrderContext(order = {}) {
  const isRental = Boolean(order.isRental || order.type === "rental" || order.rental_details);
  const orderRef = escapeHtml(order.order_ref || order.orderRef || order.ref || "MCS-CA-NEW");
  const dateFormatted = new Date().toLocaleString("uk-UA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });

  const customerName = escapeHtml(order.customer_name || order.customerName || order.name || "Клієнт");
  const phone = escapeHtml(order.phone || "Не вказано");
  const email = escapeHtml(order.email || "Не вказано");
  const instagram = escapeHtml(order.social_handle || order.instagram || order.social || "").replace(/^@/, "");

  const rawDeliveryMethod = order.delivery_method || order.deliveryMethod || "canada_post_expedited";
  const deliveryLabels = getDeliveryLabels(order);
  const deliveryMethod = escapeHtml(
    order.shipping_service_name || deliveryLabels[rawDeliveryMethod] || rawDeliveryMethod
  );
  const fulfillmentMethod = escapeHtml(
    order.fulfillment_method ||
      (rawDeliveryMethod === "showroom_pickup" || rawDeliveryMethod === "showroom_fitting" || rawDeliveryMethod === "pickup"
        ? "pickup"
        : "delivery")
  );
  const address = escapeHtml(formatStructuredAddress(order));
  const officeName = escapeHtml(order.canada_post_office_name || "");
  const officeId = escapeHtml(order.canada_post_office_id || "");
  const shippingServiceCode = escapeHtml(order.shipping_service_code || "");
  const estimatedDelivery = escapeHtml(order.estimated_delivery || "");
  const trackingNumber = escapeHtml(order.tracking_number || "");
  const trackingUrl = order.tracking_url || "";
  const labelUrl = order.label_url || order.shipment_label_url || "";
  const shipmentId = escapeHtml(order.canada_post_shipment_id || order.shipment_id || "");

  const shippingFee = Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0;
  const taxAmount = Number(order.tax_amount ?? order.taxAmount ?? 0) || 0;
  const taxLabel = escapeHtml(order.tax_label || order.taxLabel || "Податок");
  const province = escapeHtml(order.province || order.shipping_address?.province || "");
  const currency = escapeHtml(order.currency || "CAD");
  const paymentMethod = escapeHtml(order.payment_method || order.paymentMethod || "Stripe");
  const paymentStatus = escapeHtml(order.payment_status || "");
  const orderStatus = escapeHtml(order.order_status || "");
  const status = escapeHtml(order.status || (paymentMethod === "stripe" ? "Очікує оплати Stripe" : "Підтверджено"));
  const paymentIntentId = escapeHtml(order.stripe_payment_intent_id || "");
  const failureReason = escapeHtml(order.failure_reason || order.payment_error || "");
  const paidAt = formatDateTime(order.paid_at);
  const createdAt = formatDateTime(order.created_at);
  const notes = escapeHtml(order.notes || "Немає приміток");

  const rentalDetails = order.rental_details || order.rentalDetails || {};
  const rentalStart = formatDate(rentalDetails.startDate || order.rentalStartDate || order.start_date);
  const rentalEnd = formatDate(rentalDetails.endDate || order.rentalEndDate || order.end_date);
  const rentalDays = rentalDetails.days || order.rentalDays || order.durationDays || "3";
  const rentalPurpose = escapeHtml(rentalDetails.purpose || order.rentalPurpose || "Photoshoot / Event");
  const securityDeposit = Number(rentalDetails.securityDeposit ?? order.security_deposit ?? 250) || 250;
  const depositStatus = escapeHtml(rentalDetails.depositStatus || "");
  const bufferDays = rentalDetails.bufferDays !== undefined ? Number(rentalDetails.bufferDays) : null;
  const returnTrackingNumber = escapeHtml(order.return_tracking_number || rentalDetails.returnTrackingNumber || "");
  const returnTrackingUrl = order.return_tracking_url || rentalDetails.returnTrackingUrl || "";
  const adminNotes = escapeHtml(rentalDetails.adminNotes || "");
  const returnedAt = formatDateTime(rentalDetails.returnedAt);

  const items = Array.isArray(order.items) ? order.items : [];
  const totalAmount = Number(order.total_amount ?? order.totalAmount ?? order.total ?? 0) || 0;
  const subtotalAmount = Number(
    order.subtotal_amount ?? order.subtotalAmount ?? Math.max(0, totalAmount - shippingFee - taxAmount)
  ) || 0;

  return {
    isRental,
    orderRef,
    dateFormatted,
    customerName,
    phone,
    email,
    instagram,
    rawDeliveryMethod,
    deliveryMethod,
    fulfillmentMethod,
    address,
    officeName,
    officeId,
    shippingServiceCode,
    estimatedDelivery,
    trackingNumber,
    trackingUrl,
    labelUrl,
    shipmentId,
    shippingFee,
    taxAmount,
    taxLabel,
    province,
    currency,
    paymentMethod,
    paymentStatus,
    orderStatus,
    status,
    paymentIntentId,
    failureReason,
    paidAt,
    createdAt,
    notes,
    rentalStart,
    rentalEnd,
    rentalDays,
    rentalPurpose,
    securityDeposit,
    depositStatus,
    bufferDays,
    returnTrackingNumber,
    returnTrackingUrl,
    adminNotes,
    returnedAt,
    items,
    totalAmount,
    subtotalAmount,
  };
}

/**
 * Builds rich, responsive luxury HTML email for Admin (full operational details)
 */
function renderOrderEmail(order) {
  const ctx = extractOrderContext(order);
  const {
    isRental, orderRef, dateFormatted, customerName, phone, email, instagram,
    deliveryMethod, fulfillmentMethod, address, officeName, officeId,
    shippingServiceCode, estimatedDelivery, trackingNumber, trackingUrl, labelUrl, shipmentId,
    shippingFee, taxAmount, taxLabel, province, currency, paymentMethod, paymentStatus,
    orderStatus, status, paymentIntentId, failureReason, paidAt, createdAt, notes,
    rentalStart, rentalEnd, rentalDays, rentalPurpose, securityDeposit, depositStatus,
    bufferDays, returnTrackingNumber, returnTrackingUrl, adminNotes, returnedAt,
    items, totalAmount, subtotalAmount,
  } = ctx;

  const adminTitle = escapeHtml(
    order.adminEventTitle ||
      (isRental ? "Новий запит на оренду архіву" : "Нове замовлення клієнта")
  );

  // Build items rows HTML (with SKU/ID and size for admin)
  const itemsHtml = items.map((item) => {
    const title = escapeHtml(item.title || "Archival piece");
    const brand = escapeHtml(item.brand || "Monroe Archive");
    const itemId = escapeHtml(item.id || "");
    const selectedSize = escapeHtml(item.selected_size || item.size || "");
    const qty = Number(item.quantity) || 1;
    const price = Number(item.price) || 0;
    const lineTotal = formatCad(price * qty);
    const imgUrl = item.image && /^https?:\/\//i.test(item.image)
      ? item.image
      : null;

    return `
      <tr>
        <td style="padding: 16px 0; border-bottom: 1px solid #eeeeee;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            <tr>
              ${imgUrl ? `
                <td width="72" style="vertical-align: top; padding-right: 16px;">
                  <img src="${escapeHtml(imgUrl)}" alt="${title}" width="72" height="90" style="object-fit: cover; display: block; border: 1px solid #e8e8e8; background-color: #f7f7f7;">
                </td>
              ` : `
                <td width="48" style="vertical-align: top; padding-right: 14px;">
                  <div style="width: 48px; height: 60px; background-color: #111111; color: #ffffff; font-family: Georgia, serif; font-size: 16px; text-align: center; line-height: 60px; letter-spacing: 0.1em;">M</div>
                </td>
              `}
              <td style="vertical-align: middle;">
                <div style="font-size: 10px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #888888; margin-bottom: 4px;">${brand}${itemId ? ` • ID: ${itemId}` : ""}</div>
                <div style="font-size: 14px; font-weight: 500; color: #111111; margin-bottom: 4px; line-height: 1.4;">${title}${selectedSize ? ` <span style="font-size:12px;color:#555555;">(${selectedSize})</span>` : ""}</div>
                <div style="font-size: 12px; color: #777777;">
                  ${isRental ? `Тариф оренди: ${formatCad(price)} × ${qty}` : `Кількість: ${qty} × ${formatCad(price)}`}
                </div>
              </td>
              <td align="right" style="vertical-align: middle; font-size: 14px; font-weight: 600; color: #111111; white-space: nowrap;">
                ${lineTotal}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    `;
  }).join("");

  const orderTypeBadge = isRental
    ? `<span style="display: inline-block; background-color: #111111; color: #d4af37; padding: 6px 14px; font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; border: 1px solid #d4af37;">✨ ЗАПИТ НА ОРЕНДУ (RENTAL)</span>`
    : `<span style="display: inline-block; background-color: #111111; color: #ffffff; padding: 6px 14px; font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase;">🛍️ ЗАМОВЛЕННЯ НА КУПІВЛЮ</span>`;

  return `
<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${adminTitle} | Monroe Closet Studio</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f5f5f4; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1a1a1a; -webkit-font-smoothing: antialiased;">

  <!-- Outer Container -->
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f5f5f4; padding: 32px 12px;">
    <tr>
      <td align="center">

        <!-- Main Card -->
        <table role="presentation" width="620" cellspacing="0" cellpadding="0" style="max-width: 620px; width: 100%; background-color: #ffffff; border: 1px solid #e5e5e5; box-shadow: 0 6px 24px rgba(0,0,0,0.06);">

          <!-- Brand Top Bar -->
          <tr>
            <td style="padding: 32px 36px 24px; text-align: center; border-bottom: 1px solid #eeeeee;">
              <div style="font-family: 'Georgia', serif; font-size: 26px; letter-spacing: 0.28em; text-transform: uppercase; color: #111111; font-weight: 400; margin-bottom: 4px;">MONROE</div>
              <div style="font-size: 9px; letter-spacing: 0.32em; text-transform: uppercase; color: #999999;">Closet Studio • Admin Notification • Toronto</div>
            </td>
          </tr>

          <!-- Notification Banner -->
          <tr>
            <td style="padding: 26px 36px 20px; text-align: center; background-color: #fafafa; border-bottom: 1px solid #eeeeee;">
              <div style="margin-bottom: 12px;">${orderTypeBadge}</div>
              <h2 style="margin: 0 0 6px; font-family: 'Georgia', serif; font-size: 22px; font-weight: 400; color: #111111;">
                ${adminTitle}
              </h2>
              <div style="font-size: 13px; color: #666666;">
                Номер замовлення: <strong style="color: #111111; letter-spacing: 0.05em;">${orderRef}</strong>
              </div>
              <div style="font-size: 11px; color: #999999; margin-top: 4px;">${dateFormatted} (Toronto Time)</div>
            </td>
          </tr>

          <!-- Highlight Status Box -->
          <tr>
            <td style="padding: 20px 36px 12px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #fbfbfb; border: 1px solid #eeeeee; padding: 14px 18px;">
                <tr>
                  <td style="vertical-align: middle;">
                    <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.12em; color: #888888; margin-bottom: 2px;">Загальна сума (${currency})</div>
                    <div style="font-size: 20px; font-weight: 700; color: #111111;">${formatCad(totalAmount)}</div>
                  </td>
                  <td align="right" style="vertical-align: middle;">
                    <div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.12em; color: #888888; margin-bottom: 2px;">Оплата та статус</div>
                    <div style="font-size: 13px; font-weight: 600; color: #111111;">${paymentMethod.toUpperCase()}</div>
                    <div style="font-size: 11px; color: #555555;">${status}${orderStatus ? ` • order: ${orderStatus}` : ""}${paymentStatus ? ` • pay: ${paymentStatus}` : ""}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- ADMIN TECHNICAL & LIFECYCLE DETAILS -->
          <tr>
            <td style="padding: 0 36px 20px;">
              <div style="background-color: #f7f8fa; border: 1px solid #e5e7eb; padding: 14px 18px; font-size: 12px; line-height: 1.7; color: #374151;">
                <div style="font-size: 10px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; color: #4b5563; margin-bottom: 8px;">
                  ⚙️ СИСТЕМНІ ДЕТАЛІ ДЛЯ АДМІНІСТРАТОРА
                </div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 12px; line-height: 1.7;">
                  <tr>
                    <td width="40%" style="color: #6b7280;">Тип виконання (Fulfillment):</td>
                    <td style="font-weight: 600; color: #111827;">${fulfillmentMethod.toUpperCase()}</td>
                  </tr>
                  ${paymentIntentId ? `
                  <tr>
                    <td style="color: #6b7280;">Stripe PaymentIntent:</td>
                    <td style="font-family: monospace; color: #111827;">${paymentIntentId}</td>
                  </tr>
                  ` : ""}
                  ${paidAt ? `
                  <tr>
                    <td style="color: #6b7280;">Час оплати:</td>
                    <td style="color: #111827;">${escapeHtml(paidAt)}</td>
                  </tr>
                  ` : ""}
                  ${createdAt ? `
                  <tr>
                    <td style="color: #6b7280;">Створено в БД:</td>
                    <td style="color: #111827;">${escapeHtml(createdAt)}</td>
                  </tr>
                  ` : ""}
                  ${failureReason ? `
                  <tr>
                    <td style="color: #b91c1c; font-weight: 600;">Причина помилки/скасування:</td>
                    <td style="color: #b91c1c; font-weight: 600;">${failureReason}</td>
                  </tr>
                  ` : ""}
                </table>
              </div>
            </td>
          </tr>

          ${isRental ? `
          <!-- RENTAL SPECIFIC DETAILS BOX -->
          <tr>
            <td style="padding: 0 36px 20px;">
              <div style="background-color: #fdfcf7; border: 1px solid #ebdcb2; padding: 18px 20px;">
                <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; color: #916c16; margin-bottom: 12px;">
                  📅 ДЕТАЛІ ОРЕНДИ ТА ДАТИ
                </div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 1.8;">
                  <tr>
                    <td width="40%" style="color: #666666;">Початок оренди:</td>
                    <td style="font-weight: 600; color: #111111;">${rentalStart}</td>
                  </tr>
                  <tr>
                    <td style="color: #666666;">Повернення виробу:</td>
                    <td style="font-weight: 600; color: #111111;">${rentalEnd}</td>
                  </tr>
                  <tr>
                    <td style="color: #666666;">Тривалість:</td>
                    <td style="font-weight: 600; color: #111111;">${rentalDays} дні(в)${bufferDays !== null ? ` (+${bufferDays} дн. буфер студії)` : ""}</td>
                  </tr>
                  <tr>
                    <td style="color: #666666;">Мета / Подія:</td>
                    <td style="font-weight: 600; color: #111111;">${rentalPurpose}</td>
                  </tr>
                  <tr>
                    <td style="color: #666666;">Гарантійний депозит:</td>
                    <td style="color: #555555;">${formatCad(securityDeposit)}${depositStatus ? ` (статус: ${depositStatus})` : " (холдується при примірці/відправці)"}</td>
                  </tr>
                  ${returnTrackingNumber ? `
                  <tr>
                    <td style="color: #666666;">Зворотний трекінг:</td>
                    <td style="font-weight: 600; color: #111111;">
                      ${returnTrackingNumber}${returnTrackingUrl ? ` — <a href="${escapeHtml(returnTrackingUrl)}" target="_blank" style="color:#111111;">Відстежити ↗</a>` : ""}
                    </td>
                  </tr>
                  ` : ""}
                  ${returnedAt ? `
                  <tr>
                    <td style="color: #666666;">Фактичне повернення:</td>
                    <td style="color: #111111;">${escapeHtml(returnedAt)}</td>
                  </tr>
                  ` : ""}
                  ${adminNotes ? `
                  <tr>
                    <td style="color: #666666;">Нотатки адміна по оренді:</td>
                    <td style="color: #111111;">${adminNotes}</td>
                  </tr>
                  ` : ""}
                </table>
              </div>
            </td>
          </tr>
          ` : ""}

          <!-- CUSTOMER DETAILS SECTION -->
          <tr>
            <td style="padding: 10px 36px 24px;">
              <div style="font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #111111; padding-bottom: 8px; border-bottom: 1px solid #eeeeee; margin-bottom: 14px;">
                👤 КЛІЄНТ ТА КОНТАКТИ
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 1.8;">
                <tr>
                  <td width="36%" style="color: #777777;">Повне ім'я:</td>
                  <td style="font-weight: 600; color: #111111;">${customerName}</td>
                </tr>
                <tr>
                  <td style="color: #777777;">Телефон:</td>
                  <td>
                    <a href="tel:${phone}" style="color: #111111; font-weight: 600; text-decoration: underline;">${phone}</a>
                  </td>
                </tr>
                <tr>
                  <td style="color: #777777;">Email:</td>
                  <td>
                    <a href="mailto:${email}" style="color: #111111; text-decoration: underline;">${email}</a>
                  </td>
                </tr>
                ${instagram ? `
                <tr>
                  <td style="color: #777777;">Instagram:</td>
                  <td>
                    <a href="https://instagram.com/${instagram}" target="_blank" style="color: #d44f77; font-weight: 600; text-decoration: none;">@${instagram} ↗</a>
                  </td>
                </tr>
                ` : ""}
              </table>
            </td>
          </tr>

          <!-- SHIPPING & CANADA POST SECTION -->
          <tr>
            <td style="padding: 0 36px 24px;">
              <div style="font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #111111; padding-bottom: 8px; border-bottom: 1px solid #eeeeee; margin-bottom: 14px;">
                🚚 ДОСТАВКА ТА CANADA POST
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 1.8;">
                <tr>
                  <td width="36%" style="color: #777777;">Спосіб доставки:</td>
                  <td style="font-weight: 600; color: #111111;">${deliveryMethod}${shippingServiceCode ? ` <span style="color:#888888;font-weight:400;">(${shippingServiceCode})</span>` : ""}</td>
                </tr>
                ${estimatedDelivery ? `
                <tr>
                  <td style="color: #777777;">Очікувана доставка:</td>
                  <td style="color: #111111;">${estimatedDelivery}</td>
                </tr>
                ` : ""}
                ${officeName ? `
                <tr>
                  <td style="color: #777777;">Відділення Canada Post:</td>
                  <td style="font-weight: 600; color: #111111;">${officeName}${officeId ? ` <span style="color:#888888;font-weight:400;">(${officeId})</span>` : ""}</td>
                </tr>
                ` : ""}
                <tr>
                  <td style="color: #777777;">Адреса / Пункт:</td>
                  <td style="color: #111111;">${address}</td>
                </tr>
                <tr>
                  <td style="color: #777777;">Вартість доставки:</td>
                  <td style="font-weight: 600; color: #111111;">${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}</td>
                </tr>
                ${shipmentId ? `
                <tr>
                  <td style="color: #777777;">Canada Post Shipment ID:</td>
                  <td style="font-family: monospace; color: #111111;">${shipmentId}</td>
                </tr>
                ` : ""}
                ${trackingNumber ? `
                <tr>
                  <td style="color: #777777;">Трекінг-номер:</td>
                  <td>
                    <strong style="color: #111111; letter-spacing: 0.04em;">${trackingNumber}</strong>
                    ${trackingUrl ? ` &nbsp;<a href="${escapeHtml(trackingUrl)}" target="_blank" style="color: #111111; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; text-decoration: underline;">Відстежити ↗</a>` : ""}
                  </td>
                </tr>
                ` : ""}
                ${labelUrl ? `
                <tr>
                  <td style="color: #777777;">Етикетка (Label):</td>
                  <td>
                    <a href="${escapeHtml(labelUrl)}" target="_blank" style="color: #111111; font-weight: 600; text-decoration: underline;">Завантажити етикетку PDF ↗</a>
                  </td>
                </tr>
                ` : ""}
              </table>
            </td>
          </tr>

          <!-- ITEMS SECTION -->
          <tr>
            <td style="padding: 0 36px 20px;">
              <div style="font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #111111; padding-bottom: 8px; border-bottom: 1px solid #eeeeee; margin-bottom: 8px;">
                ✨ ВИБРАНІ ПРЕДМЕТИ (${items.length})
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                ${itemsHtml}
              </table>
            </td>
          </tr>

          <!-- TOTALS SUMMARY -->
          <tr>
            <td style="padding: 10px 36px 26px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 2;">
                <tr>
                  <td style="color: #777777;">Вартість виробів / оренди:</td>
                  <td align="right" style="color: #111111;">${formatCad(subtotalAmount)}</td>
                </tr>
                <tr>
                  <td style="color: #777777;">Доставка / Примірка:</td>
                  <td align="right" style="color: #111111;">${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}</td>
                </tr>
                ${taxAmount > 0 ? `
                <tr>
                  <td style="color: #777777;">${taxLabel}${province ? ` (${province})` : ""}:</td>
                  <td align="right" style="color: #111111;">${formatCad(taxAmount)}</td>
                </tr>
                ` : ""}
                <tr style="border-top: 1px solid #111111;">
                  <td style="font-size: 15px; font-weight: 700; color: #111111; padding-top: 8px;">Загальний підсумок (${currency}):</td>
                  <td align="right" style="font-size: 16px; font-weight: 700; color: #111111; padding-top: 8px;">${formatCad(totalAmount)}</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- NOTES IF ANY -->
          ${notes && notes !== "Немає приміток" ? `
          <tr>
            <td style="padding: 0 36px 28px;">
              <div style="background-color: #fafafa; border-left: 3px solid #111111; padding: 14px 18px; font-size: 13px; line-height: 1.6; color: #333333;">
                <div style="font-size: 10px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; color: #777777; margin-bottom: 4px;">ПРИМІТКИ КЛІЄНТА / FITTING NOTES</div>
                ${notes}
              </div>
            </td>
          </tr>
          ` : ""}

          <!-- ACTION BUTTONS FOR OWNER -->
          <tr>
            <td style="padding: 10px 36px 36px; text-align: center;">
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin: 0 auto;">
                <tr>
                  <td style="padding: 0 6px;">
                    <a href="mailto:${email}?subject=Monroe%20Closet%20Studio%20—%20Order%20${encodeURIComponent(orderRef)}" style="display: inline-block; background-color: #111111; color: #ffffff; text-decoration: none; padding: 12px 22px; font-size: 11px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; border-radius: 0;">
                      Відповісти на Email
                    </a>
                  </td>
                  ${phone && phone !== "Не вказано" ? `
                  <td style="padding: 0 6px;">
                    <a href="tel:${phone}" style="display: inline-block; background-color: #ffffff; color: #111111; text-decoration: none; padding: 11px 20px; font-size: 11px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; border: 1px solid #111111;">
                      Зателефонувати
                    </a>
                  </td>
                  ` : ""}
                  ${instagram ? `
                  <td style="padding: 0 6px;">
                    <a href="https://instagram.com/${instagram}" target="_blank" style="display: inline-block; background-color: #f7f7f7; color: #333333; text-decoration: none; padding: 11px 18px; font-size: 11px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; border: 1px solid #e0e0e0;">
                      Instagram ↗
                    </a>
                  </td>
                  ` : ""}
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 24px 36px; background-color: #fafafa; border-top: 1px solid #eeeeee; text-align: center;">
              <div style="font-size: 10px; letter-spacing: 0.22em; text-transform: uppercase; color: #888888; margin-bottom: 6px;">
                MONROE CLOSET STUDIO • ARCHIVE TORONTO
              </div>
              <div style="font-size: 11px; color: #aaaaaa; line-height: 1.5;">
                Автоматичне сповіщення для власника. Консьєрж-сервіс, оренда та продаж архівного одягу.
              </div>
            </td>
          </tr>

        </table>

      </td>
    </tr>
  </table>

</body>
</html>
  `;
}

/**
 * Builds clean, customer-facing HTML email with ONLY the information the buyer needs
 */
function renderCustomerOrderEmail(order) {
  const ctx = extractOrderContext(order);
  const {
    isRental, orderRef, dateFormatted, customerName,
    deliveryMethod, fulfillmentMethod, address, officeName,
    estimatedDelivery, trackingNumber, trackingUrl,
    shippingFee, taxAmount, taxLabel, currency,
    notes, rentalStart, rentalEnd, rentalDays, securityDeposit,
    returnTrackingNumber, returnTrackingUrl,
    items, totalAmount, subtotalAmount,
  } = ctx;

  const customerTitle = escapeHtml(
    order.customerTitle ||
      (trackingNumber
        ? "Ваше замовлення відправлено"
        : isRental
          ? "Ваш запит на оренду підтверджено"
          : "Дякуємо за ваше замовлення")
  );
  const customerSubtitle = escapeHtml(
    order.customerSubtitle ||
      (trackingNumber
        ? "Ви можете відстежувати посилку за трекінг-номером нижче."
        : fulfillmentMethod === "pickup"
          ? "Ми повідомимо вас, щойно речі будуть готові до видачі у нашому шоурумі в Торонто."
          : "Ми вже готуємо ваше замовлення та повідомимо вас про відправку.")
  );

  const itemsHtml = items.map((item) => {
    const title = escapeHtml(item.title || "Archival piece");
    const brand = escapeHtml(item.brand || "Monroe Archive");
    const selectedSize = escapeHtml(item.selected_size || item.size || "");
    const qty = Number(item.quantity) || 1;
    const price = Number(item.price) || 0;
    const lineTotal = formatCad(price * qty);
    const imgUrl = item.image && /^https?:\/\//i.test(item.image) ? item.image : null;

    return `
      <tr>
        <td style="padding: 16px 0; border-bottom: 1px solid #eeeeee;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            <tr>
              ${imgUrl ? `
                <td width="72" style="vertical-align: top; padding-right: 16px;">
                  <img src="${escapeHtml(imgUrl)}" alt="${title}" width="72" height="90" style="object-fit: cover; display: block; border: 1px solid #e8e8e8; background-color: #f7f7f7;">
                </td>
              ` : `
                <td width="48" style="vertical-align: top; padding-right: 14px;">
                  <div style="width: 48px; height: 60px; background-color: #111111; color: #ffffff; font-family: Georgia, serif; font-size: 16px; text-align: center; line-height: 60px; letter-spacing: 0.1em;">M</div>
                </td>
              `}
              <td style="vertical-align: middle;">
                <div style="font-size: 10px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #888888; margin-bottom: 4px;">${brand}</div>
                <div style="font-size: 14px; font-weight: 500; color: #111111; margin-bottom: 4px; line-height: 1.4;">${title}${selectedSize ? ` (${selectedSize})` : ""}</div>
                <div style="font-size: 12px; color: #777777;">
                  ${isRental ? `Оренда • Кількість: ${qty}` : `Кількість: ${qty}`}
                </div>
              </td>
              <td align="right" style="vertical-align: middle; font-size: 14px; font-weight: 600; color: #111111; white-space: nowrap;">
                ${lineTotal}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    `;
  }).join("");

  return `
<!DOCTYPE html>
<html lang="uk">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${customerTitle} | Monroe Closet Studio</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f5f5f4; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1a1a1a; -webkit-font-smoothing: antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f5f5f4; padding: 32px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width: 600px; width: 100%; background-color: #ffffff; border: 1px solid #e5e5e5; box-shadow: 0 6px 24px rgba(0,0,0,0.06);">

          <!-- Brand Top Bar -->
          <tr>
            <td style="padding: 32px 36px 24px; text-align: center; border-bottom: 1px solid #eeeeee;">
              <div style="font-family: 'Georgia', serif; font-size: 26px; letter-spacing: 0.28em; text-transform: uppercase; color: #111111; font-weight: 400; margin-bottom: 4px;">MONROE</div>
              <div style="font-size: 9px; letter-spacing: 0.32em; text-transform: uppercase; color: #999999;">Closet Studio • Toronto</div>
            </td>
          </tr>

          <!-- Greeting & Order Number -->
          <tr>
            <td style="padding: 28px 36px 22px; text-align: center; background-color: #fafafa; border-bottom: 1px solid #eeeeee;">
              <h2 style="margin: 0 0 8px; font-family: 'Georgia', serif; font-size: 22px; font-weight: 400; color: #111111;">
                ${customerTitle}
              </h2>
              <p style="margin: 0 0 12px; font-size: 13px; color: #555555; line-height: 1.5;">
                Вітаємо, ${customerName}! ${customerSubtitle}
              </p>
              <div style="font-size: 13px; color: #666666;">
                Номер замовлення: <strong style="color: #111111; letter-spacing: 0.05em;">${orderRef}</strong>
              </div>
              <div style="font-size: 11px; color: #999999; margin-top: 4px;">${dateFormatted}</div>
            </td>
          </tr>

          ${trackingNumber ? `
          <!-- TRACKING HIGHLIGHT FOR CUSTOMER -->
          <tr>
            <td style="padding: 20px 36px 8px;">
              <div style="background-color: #111111; color: #ffffff; padding: 16px 20px; text-align: center;">
                <div style="font-size: 10px; letter-spacing: 0.18em; text-transform: uppercase; color: #d4af37; margin-bottom: 6px;">Відстеження посилки</div>
                <div style="font-size: 15px; font-weight: 600; letter-spacing: 0.06em; margin-bottom: 10px;">${trackingNumber}</div>
                ${trackingUrl ? `
                  <a href="${escapeHtml(trackingUrl)}" target="_blank" style="display: inline-block; background-color: #ffffff; color: #111111; text-decoration: none; padding: 9px 18px; font-size: 11px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase;">
                    Відстежити доставку ↗
                  </a>
                ` : ""}
              </div>
            </td>
          </tr>
          ` : ""}

          ${isRental ? `
          <!-- RENTAL DATES FOR CUSTOMER -->
          <tr>
            <td style="padding: 20px 36px 8px;">
              <div style="background-color: #fdfcf7; border: 1px solid #ebdcb2; padding: 16px 20px;">
                <div style="font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; color: #916c16; margin-bottom: 10px;">
                  Дати вашої оренди
                </div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 1.8;">
                  <tr>
                    <td width="44%" style="color: #666666;">Початок оренди:</td>
                    <td style="font-weight: 600; color: #111111;">${rentalStart}</td>
                  </tr>
                  <tr>
                    <td style="color: #666666;">Дата повернення:</td>
                    <td style="font-weight: 600; color: #111111;">${rentalEnd}</td>
                  </tr>
                  <tr>
                    <td style="color: #666666;">Тривалість:</td>
                    <td style="font-weight: 600; color: #111111;">${rentalDays} дні(в)</td>
                  </tr>
                  <tr>
                    <td style="color: #666666;">Поворотний депозит:</td>
                    <td style="color: #555555;">${formatCad(securityDeposit)}</td>
                  </tr>
                  ${returnTrackingNumber ? `
                  <tr>
                    <td style="color: #666666;">Трекінг повернення:</td>
                    <td style="font-weight: 600; color: #111111;">
                      ${returnTrackingNumber}${returnTrackingUrl ? ` — <a href="${escapeHtml(returnTrackingUrl)}" target="_blank" style="color:#111111;">Відстежити ↗</a>` : ""}
                    </td>
                  </tr>
                  ` : ""}
                </table>
              </div>
            </td>
          </tr>
          ` : ""}

          <!-- DELIVERY / PICKUP INFO FOR CUSTOMER -->
          <tr>
            <td style="padding: 20px 36px;">
              <div style="font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #111111; padding-bottom: 8px; border-bottom: 1px solid #eeeeee; margin-bottom: 12px;">
                ${fulfillmentMethod === "pickup" ? "Самовивіз із шоуруму" : "Доставка"}
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 1.8;">
                <tr>
                  <td width="38%" style="color: #777777;">Спосіб отримання:</td>
                  <td style="font-weight: 600; color: #111111;">${deliveryMethod}</td>
                </tr>
                ${officeName ? `
                <tr>
                  <td style="color: #777777;">Відділення Canada Post:</td>
                  <td style="font-weight: 600; color: #111111;">${officeName}</td>
                </tr>
                ` : ""}
                <tr>
                  <td style="color: #777777;">Адреса:</td>
                  <td style="color: #111111;">${address}</td>
                </tr>
                ${estimatedDelivery ? `
                <tr>
                  <td style="color: #777777;">Орієнтовна доставка:</td>
                  <td style="color: #111111;">${estimatedDelivery}</td>
                </tr>
                ` : ""}
              </table>
            </td>
          </tr>

          <!-- ITEMS SECTION -->
          <tr>
            <td style="padding: 0 36px 20px;">
              <div style="font-size: 11px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: #111111; padding-bottom: 8px; border-bottom: 1px solid #eeeeee; margin-bottom: 8px;">
                Ваші позиції (${items.length})
              </div>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                ${itemsHtml}
              </table>
            </td>
          </tr>

          <!-- TOTALS SUMMARY -->
          <tr>
            <td style="padding: 8px 36px 26px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size: 13px; line-height: 2;">
                <tr>
                  <td style="color: #777777;">Сума товарів / оренди:</td>
                  <td align="right" style="color: #111111;">${formatCad(subtotalAmount)}</td>
                </tr>
                <tr>
                  <td style="color: #777777;">Доставка:</td>
                  <td align="right" style="color: #111111;">${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}</td>
                </tr>
                ${taxAmount > 0 ? `
                <tr>
                  <td style="color: #777777;">${taxLabel}:</td>
                  <td align="right" style="color: #111111;">${formatCad(taxAmount)}</td>
                </tr>
                ` : ""}
                <tr style="border-top: 1px solid #111111;">
                  <td style="font-size: 15px; font-weight: 700; color: #111111; padding-top: 8px;">Разом (${currency}):</td>
                  <td align="right" style="font-size: 16px; font-weight: 700; color: #111111; padding-top: 8px;">${formatCad(totalAmount)}</td>
                </tr>
              </table>
            </td>
          </tr>

          ${notes && notes !== "Немає приміток" ? `
          <tr>
            <td style="padding: 0 36px 24px;">
              <div style="background-color: #fafafa; border-left: 3px solid #111111; padding: 12px 16px; font-size: 13px; line-height: 1.6; color: #333333;">
                <div style="font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: #777777; margin-bottom: 4px;">Ваш коментар</div>
                ${notes}
              </div>
            </td>
          </tr>
          ` : ""}

          <!-- Footer -->
          <tr>
            <td style="padding: 24px 36px; background-color: #fafafa; border-top: 1px solid #eeeeee; text-align: center;">
              <div style="font-size: 10px; letter-spacing: 0.22em; text-transform: uppercase; color: #888888; margin-bottom: 6px;">
                MONROE CLOSET STUDIO • TORONTO, ON
              </div>
              <div style="font-size: 11px; color: #888888; line-height: 1.6;">
                Якщо у вас виникли запитання щодо замовлення, просто відповідайте на цей лист.
              </div>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
  `;
}

/**
 * Generates rich plain text version for Admin
 */
function generateOrderText(order) {
  const isRental = order.isRental || order.type === "rental" || Boolean(order.rental_details);
  const orderRef = order.order_ref || order.orderRef || order.ref || "MCS-CA-NEW";
  const customerName = order.customer_name || order.customerName || order.name || "Клієнт";
  const phone = order.phone || "Не вказано";
  const email = order.email || "Не вказано";
  const instagram = order.social_handle || order.instagram || "";
  const total = formatCad(order.total_amount ?? order.totalAmount ?? order.total ?? 0);
  const subtotal = formatCad(
    order.subtotal_amount ?? order.subtotalAmount ?? Math.max(0, (Number(order.total_amount ?? order.totalAmount ?? 0) || 0) - (Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0) - (Number(order.tax_amount ?? order.taxAmount ?? 0) || 0))
  );
  const taxAmount = Number(order.tax_amount ?? order.taxAmount ?? 0) || 0;
  const payment = (order.payment_method || order.paymentMethod || "Stripe").toUpperCase();
  const address = formatStructuredAddress(order);
  const notes = order.notes || "Немає";
  const title = order.adminEventTitle || (isRental ? "НОВИЙ ЗАПИТ НА ОРЕНДУ" : "НОВЕ ЗАМОВЛЕННЯ");

  let out = `====================================================\n`;
  out += `MONROE CLOSET STUDIO (ADMIN) — ${title}\n`;
  out += `Номер: ${orderRef}\n`;
  out += `Загальна сума: ${total} (Оплата: ${payment})\n`;
  if (order.order_status || order.payment_status || order.status) {
    out += `Статус: ${order.status || "-"} | order_status: ${order.order_status || "-"} | payment_status: ${order.payment_status || "-"}\n`;
  }
  if (order.stripe_payment_intent_id) {
    out += `Stripe PaymentIntent: ${order.stripe_payment_intent_id}\n`;
  }
  if (order.failure_reason || order.payment_error) {
    out += `Помилка / Скасування: ${order.failure_reason || order.payment_error}\n`;
  }
  out += `====================================================\n\n`;

  out += `КЛІЄНТ:\n`;
  out += `- Ім'я: ${customerName}\n`;
  out += `- Телефон: ${phone}\n`;
  out += `- Email: ${email}\n`;
  if (instagram) out += `- Instagram: @${instagram.replace(/^@/, "")}\n`;
  out += `\n`;

  if (isRental) {
    const rd = order.rental_details || {};
    out += `ДЕТАЛІ ОРЕНДИ:\n`;
    out += `- Початок: ${formatDate(rd.startDate || order.rentalStartDate)}\n`;
    out += `- Повернення: ${formatDate(rd.endDate || order.rentalEndDate)}\n`;
    out += `- Тривалість: ${rd.days || order.rentalDays || "3"} днів\n`;
    out += `- Мета: ${rd.purpose || order.rentalPurpose || "Photoshoot / Event"}\n`;
    out += `- Депозит: ${formatCad(rd.securityDeposit ?? order.security_deposit ?? 250)}${rd.depositStatus ? ` (${rd.depositStatus})` : ""}\n`;
    if (order.return_tracking_number || rd.returnTrackingNumber) {
      out += `- Зворотний трекінг: ${order.return_tracking_number || rd.returnTrackingNumber}\n`;
    }
    if (rd.adminNotes) {
      out += `- Нотатки адміна: ${rd.adminNotes}\n`;
    }
    out += `\n`;
  }

  out += `ДОСТАВКА:\n`;
  out += `- Спосіб: ${order.shipping_service_name || order.delivery_method || order.deliveryMethod || "Canada Post"}${order.shipping_service_code ? ` (${order.shipping_service_code})` : ""}\n`;
  if (order.canada_post_office_name) {
    out += `- Відділення Canada Post: ${order.canada_post_office_name}${order.canada_post_office_id ? ` (${order.canada_post_office_id})` : ""}\n`;
  }
  out += `- Адреса: ${address}\n`;
  const shipFee = Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0;
  out += `- Вартість доставки: ${shipFee > 0 ? formatCad(shipFee) : "Безкоштовно"}\n`;
  if (order.estimated_delivery) {
    out += `- Очікувана доставка: ${order.estimated_delivery}\n`;
  }
  if (order.tracking_number) {
    out += `- Трекінг-номер: ${order.tracking_number}${order.tracking_url ? ` (${order.tracking_url})` : ""}\n`;
  }
  if (order.label_url || order.shipment_label_url) {
    out += `- Етикетка: ${order.label_url || order.shipment_label_url}\n`;
  }
  out += `\n`;

  out += `ВИРОБИ:\n`;
  const items = Array.isArray(order.items) ? order.items : [];
  items.forEach((it, idx) => {
    const qty = Number(it.quantity) || 1;
    const size = it.selected_size ? ` (${it.selected_size})` : "";
    const sku = it.id ? ` [ID: ${it.id}]` : "";
    out += `${idx + 1}. ${it.brand ? it.brand + " - " : ""}${it.title || "Archival piece"}${size}${sku} × ${qty} | ${formatCad(it.price)}\n`;
  });

  out += `\nПІДСУМОК:\n`;
  out += `- Позиції: ${subtotal}\n`;
  out += `- Доставка: ${shipFee > 0 ? formatCad(shipFee) : "Безкоштовно"}\n`;
  if (taxAmount > 0) {
    out += `- ${order.tax_label || "Податок"}: ${formatCad(taxAmount)}\n`;
  }
  out += `- Разом: ${total}\n`;

  out += `\nПримітки клієнта: ${notes}\n`;
  out += `====================================================\n`;
  return out;
}

/**
 * Generates clean plain text version for Buyer (only what the customer needs)
 */
function generateCustomerOrderText(order) {
  const isRental = order.isRental || order.type === "rental" || Boolean(order.rental_details);
  const orderRef = order.order_ref || order.orderRef || order.ref || "MCS-CA-NEW";
  const customerName = order.customer_name || order.customerName || order.name || "Клієнт";
  const total = formatCad(order.total_amount ?? order.totalAmount ?? order.total ?? 0);
  const shipFee = Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0;
  const taxAmount = Number(order.tax_amount ?? order.taxAmount ?? 0) || 0;
  const subtotal = formatCad(
    order.subtotal_amount ?? order.subtotalAmount ?? Math.max(0, (Number(order.total_amount ?? order.totalAmount ?? 0) || 0) - shipFee - taxAmount)
  );
  const address = formatStructuredAddress(order);
  const title = order.customerTitle || (order.tracking_number
    ? "ВАШЕ ЗАМОВЛЕННЯ ВІДПРАВЛЕНО"
    : isRental
      ? "ПІДТВЕРДЖЕННЯ ЗАПИТУ НА ОРЕНДУ"
      : "ПІДТВЕРДЖЕННЯ ЗАМОВЛЕННЯ");

  let out = `====================================================\n`;
  out += `MONROE CLOSET STUDIO — ${title}\n`;
  out += `Вітаємо, ${customerName}!\n`;
  out += `Номер замовлення: #${orderRef}\n`;
  out += `====================================================\n\n`;

  if (order.tracking_number) {
    out += `ВІДСТЕЖЕННЯ:\n`;
    out += `- Трекінг-номер: ${order.tracking_number}\n`;
    if (order.tracking_url) out += `- Посилання: ${order.tracking_url}\n`;
    out += `\n`;
  }

  if (isRental) {
    const rd = order.rental_details || {};
    out += `ДАТИ ОРЕНДИ:\n`;
    out += `- Початок: ${formatDate(rd.startDate || order.rentalStartDate)}\n`;
    out += `- Повернення: ${formatDate(rd.endDate || order.rentalEndDate)}\n`;
    out += `- Тривалість: ${rd.days || order.rentalDays || "3"} днів\n`;
    out += `- Поворотний депозит: ${formatCad(rd.securityDeposit ?? order.security_deposit ?? 250)}\n\n`;
  }

  out += `ДОСТАВКА / ОТРИМАННЯ:\n`;
  out += `- Спосіб: ${order.shipping_service_name || order.delivery_method || order.deliveryMethod || "Canada Post"}\n`;
  if (order.canada_post_office_name) {
    out += `- Відділення Canada Post: ${order.canada_post_office_name}\n`;
  }
  out += `- Адреса: ${address}\n`;
  if (order.estimated_delivery) {
    out += `- Орієнтовна доставка: ${order.estimated_delivery}\n`;
  }
  out += `\n`;

  out += `ВАШІ ПОЗИЦІЇ:\n`;
  const items = Array.isArray(order.items) ? order.items : [];
  items.forEach((it, idx) => {
    const qty = Number(it.quantity) || 1;
    const size = it.selected_size ? ` (${it.selected_size})` : "";
    out += `${idx + 1}. ${it.brand ? it.brand + " - " : ""}${it.title || "Archival piece"}${size} × ${qty} | ${formatCad((Number(it.price) || 0) * qty)}\n`;
  });

  out += `\nСУМА:\n`;
  out += `- Товари / оренда: ${subtotal}\n`;
  out += `- Доставка: ${shipFee > 0 ? formatCad(shipFee) : "Безкоштовно"}\n`;
  if (taxAmount > 0) {
    out += `- ${order.tax_label || "Податок"}: ${formatCad(taxAmount)}\n`;
  }
  out += `- Разом: ${total}\n`;
  if (order.notes) {
    out += `\nВаш коментар: ${order.notes}\n`;
  }
  out += `====================================================\n`;
  return out;
}

module.exports = emailTemplate;
module.exports.emailTemplate = emailTemplate;
module.exports.renderOrderEmail = renderOrderEmail;
module.exports.generateOrderText = generateOrderText;
module.exports.renderCustomerOrderEmail = renderCustomerOrderEmail;
module.exports.generateCustomerOrderText = generateCustomerOrderText;
