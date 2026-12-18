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
    maximumFractionDigits: 2,
  })}`;
}

function formatDate(dateStr) {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleDateString("uk-UA", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch (_) {
    return String(dateStr);
  }
}

function formatAddress(order = {}) {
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
  return base || "";
}

/**
 * Admin payment confirmation email (full operational & customer details)
 */
function renderPaidEmailHtml(order = {}) {
  const isRental = Boolean(order.isRental || order.type === "rental" || order.rental_details);
  const orderRef = escapeHtml(order.order_ref || order.ref || "MCS-CA");
  const customerName = escapeHtml(order.customer_name || order.name || "Клієнт");
  const email = escapeHtml(order.email || "Не вказано");
  const phone = escapeHtml(order.phone || "");
  const instagram = escapeHtml(order.social_handle || order.instagram || "").replace(/^@/, "");
  const totalAmount = Number(order.total_amount ?? order.totalAmount ?? 0) || 0;
  const shippingFee = Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0;
  const taxAmount = Number(order.tax_amount ?? order.taxAmount ?? 0) || 0;
  const taxLabel = escapeHtml(order.tax_label || order.taxLabel || "Податок");
  const subtotalAmount = Number(
    order.subtotal_amount ?? order.subtotalAmount ?? Math.max(0, totalAmount - shippingFee - taxAmount)
  ) || 0;
  const total = formatCad(totalAmount);
  const shippingService = escapeHtml(order.shipping_service_name || order.delivery_method || "");
  const shippingServiceCode = escapeHtml(order.shipping_service_code || "");
  const fulfillmentMethod = escapeHtml(order.fulfillment_method || "");
  const address = escapeHtml(formatAddress(order));
  const officeName = escapeHtml(order.canada_post_office_name || "");
  const officeId = escapeHtml(order.canada_post_office_id || "");
  const estimatedDelivery = escapeHtml(order.estimated_delivery || "");
  const trackingNumber = escapeHtml(order.tracking_number || "");
  const trackingUrl = order.tracking_url || "";
  const paymentIntentId = escapeHtml(order.stripe_payment_intent_id || "");
  const orderStatus = escapeHtml(order.order_status || "");
  const paymentStatus = escapeHtml(order.payment_status || "paid");
  const notes = escapeHtml(order.notes || "");
  const rentalDetails = order.rental_details || {};
  const rentalStart = formatDate(rentalDetails.startDate || order.rentalStartDate);
  const rentalEnd = formatDate(rentalDetails.endDate || order.rentalEndDate);
  const securityDeposit = Number(rentalDetails.securityDeposit ?? order.security_deposit ?? 250) || 250;
  const items = Array.isArray(order.items) ? order.items : [];

  const itemsRows = items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #262626;color:#f5f5f5;">
          ${escapeHtml(item.brand ? `${item.brand} — ` : "")}${escapeHtml(item.title || "Archival piece")}${item.selected_size ? ` (${escapeHtml(item.selected_size)})` : ""} × ${Number(item.quantity) || 1}
          ${item.id ? `<div style="font-size:11px;color:#888888;margin-top:2px;">ID: ${escapeHtml(item.id)} • Ціна: ${formatCad(item.price)}</div>` : ""}
        </td>
        <td align="right" style="padding:10px 0;border-bottom:1px solid #262626;color:#d4af37;font-weight:600;white-space:nowrap;">
          ${formatCad((Number(item.price) || 0) * (Number(item.quantity) || 1))}
        </td>
      </tr>`
    )
    .join("");

  return `
<!DOCTYPE html>
<html lang="uk">
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:24px;background:#0d0d0d;font-family:Arial,sans-serif;color:#f5f5f5;">
  <div style="max-width:620px;margin:0 auto;background:#161616;border:1px solid #2c2c2c;padding:28px;">
    <div style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#d4af37;margin-bottom:8px;">
      PAYMENT CONFIRMED • ADMIN NOTIFICATION
    </div>
    <h2 style="margin:0 0 16px;font-weight:500;color:#ffffff;">
      Оплату проведено — Замовлення #${orderRef}
    </h2>

    <div style="margin:0 0 16px;padding:12px 14px;background:#1f1f1f;border:1px solid #2e2e2e;font-size:13px;line-height:1.7;color:#dddddd;">
      <div><strong>Клієнт:</strong> ${customerName}</div>
      <div><strong>Email:</strong> <a href="mailto:${email}" style="color:#d4af37;">${email}</a></div>
      ${phone ? `<div><strong>Телефон:</strong> <a href="tel:${phone}" style="color:#d4af37;">${phone}</a></div>` : ""}
      ${instagram ? `<div><strong>Instagram:</strong> @${instagram}</div>` : ""}
      ${paymentIntentId ? `<div><strong>Stripe PaymentIntent:</strong> <span style="font-family:monospace;">${paymentIntentId}</span></div>` : ""}
      <div><strong>Статус:</strong> paid_stripe${orderStatus ? ` • order: ${orderStatus}` : ""}${paymentStatus ? ` • pay: ${paymentStatus}` : ""}</div>
    </div>

    ${isRental ? `
    <div style="margin:0 0 16px;padding:12px 14px;background:#1f1b10;border:1px solid #524218;font-size:13px;line-height:1.7;color:#f3e5b5;">
      <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#d4af37;margin-bottom:4px;">Деталі оренди</div>
      ${rentalStart ? `<div><strong>Початок:</strong> ${escapeHtml(rentalStart)}</div>` : ""}
      ${rentalEnd ? `<div><strong>Повернення:</strong> ${escapeHtml(rentalEnd)}</div>` : ""}
      <div><strong>Депозит:</strong> ${formatCad(securityDeposit)}</div>
    </div>
    ` : ""}

    <div style="margin:0 0 18px;padding:12px 14px;background:#1f1f1f;border:1px solid #2e2e2e;font-size:13px;line-height:1.7;color:#dddddd;">
      ${fulfillmentMethod ? `<div><strong>Fulfillment:</strong> ${fulfillmentMethod.toUpperCase()}</div>` : ""}
      ${shippingService ? `<div><strong>Спосіб отримання:</strong> ${shippingService}${shippingServiceCode ? ` (${shippingServiceCode})` : ""}</div>` : ""}
      ${address ? `<div><strong>Адреса:</strong> ${address}</div>` : ""}
      ${estimatedDelivery ? `<div><strong>Орієнтовна доставка:</strong> ${estimatedDelivery}</div>` : ""}
      <div><strong>Доставка:</strong> ${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}</div>
      ${officeName ? `<div><strong>Відділення Canada Post:</strong> ${officeName}${officeId ? ` (${officeId})` : ""}</div>` : ""}
      ${trackingNumber ? `<div><strong>Трекінг-номер:</strong> ${trackingNumber}${trackingUrl ? ` — <a href="${escapeHtml(trackingUrl)}" target="_blank" style="color:#d4af37;">Відстежити ↗</a>` : ""}</div>` : ""}
    </div>

    <table width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:16px;">
      ${itemsRows || `<tr><td style="color:#aaa;">Деталі позицій дивіться у замовленні #${orderRef}</td></tr>`}
    </table>

    <div style="border-top:1px solid #2c2c2c;padding-top:12px;font-size:13px;line-height:1.8;color:#cccccc;">
      <div>Позиції: ${formatCad(subtotalAmount)}</div>
      <div>Доставка: ${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}</div>
      ${taxAmount > 0 ? `<div>${taxLabel}: ${formatCad(taxAmount)}</div>` : ""}
      <div style="font-size:18px;font-weight:700;color:#ffffff;margin-top:6px;">
        Сплачено: ${total}
      </div>
    </div>

    ${notes ? `
    <div style="margin-top:16px;padding:12px 14px;background:#1f1f1f;border-left:3px solid #d4af37;font-size:13px;color:#dddddd;">
      <strong>Примітки клієнта:</strong> ${notes}
    </div>
    ` : ""}
  </div>
</body>
</html>`;
}

function renderPaidEmailText(order = {}) {
  const orderRef = order.order_ref || order.ref || "MCS-CA";
  const customerName = order.customer_name || order.name || "Клієнт";
  const total = formatCad(order.total_amount ?? order.totalAmount ?? 0);
  const shippingFee = Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0;
  const taxAmount = Number(order.tax_amount ?? order.taxAmount ?? 0) || 0;
  const address = formatAddress(order);
  let out = `ОПЛАТУ ПІДТВЕРДЖЕНО (ADMIN)\nЗамовлення: #${orderRef}\nКлієнт: ${customerName}\n`;
  if (order.email) out += `Email: ${order.email}\n`;
  if (order.phone) out += `Телефон: ${order.phone}\n`;
  if (order.stripe_payment_intent_id) out += `Stripe PaymentIntent: ${order.stripe_payment_intent_id}\n`;
  if (address) out += `Адреса: ${address}\n`;
  out += `Доставка: ${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}\n`;
  if (order.canada_post_office_name) {
    out += `Відділення Canada Post: ${order.canada_post_office_name}${order.canada_post_office_id ? ` (${order.canada_post_office_id})` : ""}\n`;
  }
  if (order.tracking_number) {
    out += `Трекінг-номер: ${order.tracking_number}\n`;
  }
  if (taxAmount > 0) {
    out += `${order.tax_label || "Податок"}: ${formatCad(taxAmount)}\n`;
  }
  out += `Сума: ${total}\n`;
  if (order.notes) out += `Примітки: ${order.notes}\n`;
  return out;
}

/**
 * Customer-facing payment confirmation email (ONLY what the buyer needs)
 */
function renderCustomerPaidEmailHtml(order = {}) {
  const isRental = Boolean(order.isRental || order.type === "rental" || order.rental_details);
  const orderRef = escapeHtml(order.order_ref || order.ref || "MCS-CA");
  const customerName = escapeHtml(order.customer_name || order.name || "Клієнт");
  const totalAmount = Number(order.total_amount ?? order.totalAmount ?? 0) || 0;
  const shippingFee = Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0;
  const taxAmount = Number(order.tax_amount ?? order.taxAmount ?? 0) || 0;
  const taxLabel = escapeHtml(order.tax_label || order.taxLabel || "Податок");
  const subtotalAmount = Number(
    order.subtotal_amount ?? order.subtotalAmount ?? Math.max(0, totalAmount - shippingFee - taxAmount)
  ) || 0;
  const shippingService = escapeHtml(order.shipping_service_name || order.delivery_method || "");
  const address = escapeHtml(formatAddress(order));
  const officeName = escapeHtml(order.canada_post_office_name || "");
  const estimatedDelivery = escapeHtml(order.estimated_delivery || "");
  const trackingNumber = escapeHtml(order.tracking_number || "");
  const trackingUrl = order.tracking_url || "";
  const rentalDetails = order.rental_details || {};
  const rentalStart = formatDate(rentalDetails.startDate || order.rentalStartDate);
  const rentalEnd = formatDate(rentalDetails.endDate || order.rentalEndDate);
  const items = Array.isArray(order.items) ? order.items : [];

  const itemsRows = items
    .map(
      (item) => `
      <tr>
        <td style="padding:12px 0;border-bottom:1px solid #eeeeee;color:#111111;font-size:14px;">
          ${escapeHtml(item.brand ? `${item.brand} — ` : "")}${escapeHtml(item.title || "Archival piece")}${item.selected_size ? ` (${escapeHtml(item.selected_size)})` : ""} × ${Number(item.quantity) || 1}
        </td>
        <td align="right" style="padding:12px 0;border-bottom:1px solid #eeeeee;color:#111111;font-weight:600;white-space:nowrap;">
          ${formatCad((Number(item.price) || 0) * (Number(item.quantity) || 1))}
        </td>
      </tr>`
    )
    .join("");

  return `
<!DOCTYPE html>
<html lang="uk">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:24px;background:#f5f5f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1a1a1a;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e5e5e5;padding:32px;">
    <div style="text-align:center;padding-bottom:20px;border-bottom:1px solid #eeeeee;margin-bottom:24px;">
      <div style="font-family:Georgia,serif;font-size:24px;letter-spacing:0.26em;text-transform:uppercase;color:#111111;">MONROE</div>
      <div style="font-size:9px;letter-spacing:0.28em;text-transform:uppercase;color:#999999;margin-top:4px;">Closet Studio • Toronto</div>
    </div>

    <h2 style="margin:0 0 8px;font-family:Georgia,serif;font-weight:400;color:#111111;text-align:center;">
      Оплату підтверджено
    </h2>
    <p style="margin:0 0 20px;font-size:13px;color:#555555;text-align:center;line-height:1.6;">
      Дякуємо, ${customerName}! Ваше замовлення <strong>#${orderRef}</strong> успішно оплачено та прийнято в обробку.
    </p>

    ${isRental && (rentalStart || rentalEnd) ? `
    <div style="margin:0 0 18px;padding:14px 16px;background:#fdfcf7;border:1px solid #ebdcb2;font-size:13px;line-height:1.7;color:#333333;">
      <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#916c16;margin-bottom:4px;">Дати оренди</div>
      ${rentalStart ? `<div><strong>Початок:</strong> ${escapeHtml(rentalStart)}</div>` : ""}
      ${rentalEnd ? `<div><strong>Повернення:</strong> ${escapeHtml(rentalEnd)}</div>` : ""}
    </div>
    ` : ""}

    <div style="margin:0 0 20px;padding:14px 16px;background:#fafafa;border:1px solid #eeeeee;font-size:13px;line-height:1.7;color:#333333;">
      ${shippingService ? `<div><strong>Спосіб отримання:</strong> ${shippingService}</div>` : ""}
      ${officeName ? `<div><strong>Відділення Canada Post:</strong> ${officeName}</div>` : ""}
      ${address ? `<div><strong>Адреса:</strong> ${address}</div>` : ""}
      ${estimatedDelivery ? `<div><strong>Орієнтовна доставка:</strong> ${estimatedDelivery}</div>` : ""}
      ${trackingNumber ? `<div><strong>Трекінг-номер:</strong> ${trackingNumber}${trackingUrl ? ` — <a href="${escapeHtml(trackingUrl)}" target="_blank" style="color:#111111;">Відстежити ↗</a>` : ""}</div>` : ""}
    </div>

    <table width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:18px;">
      ${itemsRows || `<tr><td style="color:#777;font-size:13px;">Замовлення #${orderRef}</td></tr>`}
    </table>

    <table width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;line-height:1.9;color:#555555;">
      <tr>
        <td>Сума товарів / оренди:</td>
        <td align="right" style="color:#111111;">${formatCad(subtotalAmount)}</td>
      </tr>
      <tr>
        <td>Доставка:</td>
        <td align="right" style="color:#111111;">${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}</td>
      </tr>
      ${taxAmount > 0 ? `
      <tr>
        <td>${taxLabel}:</td>
        <td align="right" style="color:#111111;">${formatCad(taxAmount)}</td>
      </tr>
      ` : ""}
      <tr>
        <td style="border-top:1px solid #111111;padding-top:8px;font-size:15px;font-weight:700;color:#111111;">Сплачено:</td>
        <td align="right" style="border-top:1px solid #111111;padding-top:8px;font-size:16px;font-weight:700;color:#111111;">${formatCad(totalAmount)}</td>
      </tr>
    </table>

    <div style="margin-top:24px;padding-top:16px;border-top:1px solid #eeeeee;text-align:center;font-size:11px;color:#888888;">
      Monroe Closet Studio • Toronto, ON — Якщо у вас є запитання, відповідайте на цей лист.
    </div>
  </div>
</body>
</html>`;
}

function renderCustomerPaidEmailText(order = {}) {
  const orderRef = order.order_ref || order.ref || "MCS-CA";
  const customerName = order.customer_name || order.name || "Клієнт";
  const total = formatCad(order.total_amount ?? order.totalAmount ?? 0);
  const shippingFee = Number(order.shipping_fee ?? order.shippingFee ?? 0) || 0;
  const address = formatAddress(order);
  let out = `Дякуємо, ${customerName}! Ваше замовлення #${orderRef} оплачено.\n`;
  if (order.shipping_service_name || order.delivery_method) {
    out += `Спосіб отримання: ${order.shipping_service_name || order.delivery_method}\n`;
  }
  if (order.canada_post_office_name) {
    out += `Відділення Canada Post: ${order.canada_post_office_name}\n`;
  }
  if (address) out += `Адреса: ${address}\n`;
  out += `Доставка: ${shippingFee > 0 ? formatCad(shippingFee) : "Безкоштовно"}\n`;
  if (order.tracking_number) {
    out += `Трекінг-номер: ${order.tracking_number}\n`;
  }
  out += `Сплачено: ${total}\n`;
  return out;
}

module.exports = {
  renderPaidEmailHtml,
  renderPaidEmailText,
  renderCustomerPaidEmailHtml,
  renderCustomerPaidEmailText,
};
