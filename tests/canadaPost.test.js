const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizePostalCode,
  formatPostalCode,
  findPostOffices,
  getShippingRates,
  createShipment,
} = require("../lib/canadaPost");
const { renderOrderEmail, generateOrderText } = require("../email");
const { renderPaidEmailHtml, renderPaidEmailText } = require("../emailPay");

test("normalizePostalCode and formatPostalCode handle valid and invalid Canadian postal codes", () => {
  assert.equal(normalizePostalCode("m5v 2z3"), "M5V2Z3");
  assert.equal(formatPostalCode("m5v2z3"), "M5V 2Z3");
  assert.equal(normalizePostalCode("12345"), null);
});

test("findPostOffices returns branches for a valid Canadian postal code", async () => {
  const res = await findPostOffices("M5V 2Z3", { max: 3 });
  assert.equal(res.postalCode, "M5V 2Z3");
  assert.equal(res.offices.length, 3);
  assert.ok(res.offices[0].officeId);
  assert.ok(res.offices[0].name);
});

test("getShippingRates calculates rates and selects requested service", async () => {
  const res = await getShippingRates({
    destinationPostal: "V6B 1A1",
    weightKg: 1.5,
    serviceCode: "DOM.XP",
  });
  assert.ok(Array.isArray(res.rates) && res.rates.length >= 2);
  assert.equal(res.selectedRate.serviceCode, "DOM.XP");
  assert.ok(res.selectedRate.price > 0);
});

test("createShipment generates tracking number and Canada Post tracking URL", () => {
  const shipment = createShipment({
    orderRef: "MCS-CA-1001",
    officeId: "CP-M5V-001",
    serviceCode: "DOM.EP",
  });
  assert.equal(shipment.orderRef, "MCS-CA-1001");
  assert.match(shipment.trackingNumber, /^4001\d{12}$/);
  assert.ok(shipment.trackingUrl.includes(shipment.trackingNumber));
});

test("email templates include Canada Post branch, shipping fee, order number, and tracking", () => {
  const sampleOrder = {
    order_ref: "MCS-CA-777",
    customer_name: "Lauren Miller",
    email: "lauren@example.com",
    delivery_method: "canada_post_post_office",
    canada_post_office_id: "CP-M5V-001",
    canada_post_office_name: "Shoppers Drug Mart Post Office (M5V)",
    branch_or_address: "245 Main Street, Toronto, ON",
    shipping_fee: 18.5,
    subtotal_amount: 400,
    tax_amount: 54.41,
    total_amount: 472.91,
    tracking_number: "4001123456789012",
    tracking_url: "https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=4001123456789012",
    items: [{ title: "Archival Silk Dress", brand: "Dior", price: 400, quantity: 1 }],
  };

  const html = renderOrderEmail(sampleOrder);
  const text = generateOrderText(sampleOrder);
  const paidHtml = renderPaidEmailHtml(sampleOrder);
  const paidText = renderPaidEmailText(sampleOrder);

  for (const out of [html, text, paidHtml, paidText]) {
    assert.ok(out.includes("MCS-CA-777"));
    assert.ok(out.includes("Shoppers Drug Mart Post Office (M5V)"));
    assert.ok(out.includes("4001123456789012"));
    assert.ok(out.includes("18.50"));
  }
  assert.ok(html.includes("Відстежити"));
});
