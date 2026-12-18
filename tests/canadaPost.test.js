const test = require("node:test");
const assert = require("node:assert/strict");
const {
  CanadaPostConfigError,
  AddressCompleteConfigError,
  normalizePostalCode,
  formatPostalCode,
  getProvinceFromPostal,
  calculateParcelSpecs,
  getShippingRates,
  findPostOffices,
  createShipment,
  getTrackingSummary,
  findAddressSuggestions,
  retrieveAddressDetails,
} = require("../lib/canadaPost");
const {
  renderOrderEmail,
  generateOrderText,
  renderCustomerOrderEmail,
  generateCustomerOrderText,
} = require("../email");
const {
  renderPaidEmailHtml,
  renderPaidEmailText,
  renderCustomerPaidEmailHtml,
  renderCustomerPaidEmailText,
} = require("../emailPay");

function withTempEnv(vars, fn) {
  const backup = {};
  for (const k of Object.keys(vars)) {
    backup[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(vars)) {
        if (backup[k] === undefined) delete process.env[k];
        else process.env[k] = backup[k];
      }
    });
}

test("normalizePostalCode, formatPostalCode, and getProvinceFromPostal", () => {
  assert.equal(normalizePostalCode("m5v 2z3"), "M5V2Z3");
  assert.equal(formatPostalCode("m5v2z3"), "M5V 2Z3");
  assert.equal(normalizePostalCode("12345"), null);
  assert.equal(getProvinceFromPostal("M5V 2Z3"), "ON");
  assert.equal(getProvinceFromPostal("H2Y 1C6"), "QC");
  assert.equal(getProvinceFromPostal("V6B 1A1"), "BC");
});

test("Canada Post and AddressComplete throw clear configuration errors when credentials are missing", async () => {
  await withTempEnv(
    {
      CANADA_POST_API_KEY: "",
      CANADA_POST_API_SECRET: "",
      CANADA_POST_CUSTOMER_NUMBER: "",
      CANADA_POST_ADDRESSCOMPLETE_KEY: "",
    },
    async () => {
      await assert.rejects(
        () => getShippingRates({ destinationPostal: "M5V 2Z3" }),
        CanadaPostConfigError
      );
      await assert.rejects(
        () => findPostOffices("M5V 2Z3"),
        CanadaPostConfigError
      );
      await assert.rejects(
        () =>
          createShipment({
            orderRef: "MCS-CA-1",
            shippingAddress: {
              street: "100 King St W",
              city: "Toronto",
              province: "ON",
              postalCode: "M5X 1A9",
            },
          }),
        CanadaPostConfigError
      );
      await assert.rejects(
        () => getTrackingSummary({ trackingNumber: "123456789012" }),
        CanadaPostConfigError
      );
      await assert.rejects(
        () => findAddressSuggestions({ searchTerm: "100 King" }),
        AddressCompleteConfigError
      );
      await assert.rejects(
        () => retrieveAddressDetails({ id: "CA|CP|A|1" }),
        AddressCompleteConfigError
      );
    }
  );
});

test("calculateParcelSpecs uses product metadata when present and falls back cleanly", () => {
  const productsMap = new Map([
    [
      "p1",
      {
        id: "p1",
        weight_kg: 0.85,
        length_cm: 40,
        width_cm: 30,
        height_cm: 8,
      },
    ],
    ["p2", { id: "p2", details: { weight: "500 g" } }],
  ]);

  const exact = calculateParcelSpecs([{ id: "p1", quantity: 1 }], productsMap);
  assert.equal(exact.weightKg, 0.85);
  assert.equal(exact.usedFallback, false);

  const mixed = calculateParcelSpecs(
    [
      { id: "p1", quantity: 1 },
      { id: "p2", quantity: 2 },
    ],
    productsMap
  );
  assert.equal(mixed.weightKg, 1.85);
  assert.equal(mixed.usedFallback, true);
});

test("getShippingRates parses official Canada Post XML response", async () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
    <price-quotes xmlns="http://www.canadapost.ca/ws/ship/rate-v4">
      <price-quote>
        <service-code>DOM.XP</service-code>
        <service-name>Xpresspost</service-name>
        <price-details><due>31.45</due></price-details>
        <service-standard>
          <expected-transit-time>2</expected-transit-time>
          <expected-delivery-date>2026-12-10</expected-delivery-date>
          <guaranteed-delivery>true</guaranteed-delivery>
        </service-standard>
      </price-quote>
      <price-quote>
        <service-code>DOM.EP</service-code>
        <service-name>Expedited Parcel</service-name>
        <price-details><due>19.20</due></price-details>
        <service-standard>
          <expected-transit-time>4</expected-transit-time>
          <expected-delivery-date>2026-12-12</expected-delivery-date>
          <guaranteed-delivery>false</guaranteed-delivery>
        </service-standard>
      </price-quote>
    </price-quotes>`;

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => sampleXml,
  });

  await withTempEnv(
    {
      CANADA_POST_API_KEY: "cp_api_key",
      CANADA_POST_API_SECRET: "cp_api_secret",
      CANADA_POST_CUSTOMER_NUMBER: "1234567",
      CANADA_POST_CONTRACT_ID: "",
    },
    async () => {
      const res = await getShippingRates({
        destinationPostal: "V6B 1A1",
        weightKg: 1.5,
        serviceCode: "DOM.XP",
        fetchImpl: mockFetch,
      });

      assert.equal(res.source, "canada_post_api");
      assert.equal(res.rates.length, 2);
      assert.equal(res.rates[0].serviceCode, "DOM.EP");
      assert.equal(res.selectedRate.serviceCode, "DOM.XP");
      assert.equal(res.selectedRate.price, 31.45);
      assert.equal(res.selectedRate.expectedDeliveryDate, "2026-12-10");
    }
  );
});

test("createShipment and getTrackingSummary parse official Canada Post responses", async () => {
  const shipmentXml = `<?xml version="1.0" encoding="UTF-8"?>
    <non-contract-shipment-info xmlns="http://www.canadapost.ca/ws/ncshipment-v4">
      <shipment-id>9988776655</shipment-id>
      <tracking-pin>7023456789012345</tracking-pin>
      <links>
        <link rel="label" href="https://ct.soa-gw.canadapost.ca/ers/artifact/abc" media-type="application/pdf"/>
      </links>
    </non-contract-shipment-info>`;

  const trackingXml = `<?xml version="1.0" encoding="UTF-8"?>
    <tracking-detail xmlns="http://www.canadapost.ca/ws/track">
      <pin>7023456789012345</pin>
      <service-name>Expedited Parcel</service-name>
      <expected-delivery-date>2026-12-12</expected-delivery-date>
      <significant-events>
        <occurrence>
          <event-date>2026-12-08</event-date>
          <event-time>14:22:00</event-time>
          <event-description>Item processed</event-description>
          <event-site>MISSISSAUGA</event-site>
          <event-province>ON</event-province>
        </occurrence>
      </significant-events>
    </tracking-detail>`;

  await withTempEnv(
    {
      CANADA_POST_API_KEY: "cp_api_key",
      CANADA_POST_API_SECRET: "cp_api_secret",
      CANADA_POST_CUSTOMER_NUMBER: "1234567",
      CANADA_POST_CONTRACT_ID: "",
    },
    async () => {
      const shipment = await createShipment({
        orderRef: "MCS-CA-1001",
        customerName: "Lauren Miller",
        customerPhone: "4165550192",
        customerEmail: "lauren@example.com",
        shippingAddress: {
          street: "100 King St W",
          city: "Toronto",
          province: "ON",
          postalCode: "M5X 1A9",
        },
        serviceCode: "DOM.EP",
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: async () => shipmentXml,
        }),
      });

      assert.equal(shipment.shipmentId, "9988776655");
      assert.equal(shipment.trackingNumber, "7023456789012345");
      assert.equal(
        shipment.labelUrl,
        "https://ct.soa-gw.canadapost.ca/ers/artifact/abc"
      );

      const tracking = await getTrackingSummary({
        trackingNumber: "7023456789012345",
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          text: async () => trackingXml,
        }),
      });

      assert.equal(tracking.available, true);
      assert.equal(tracking.shipmentStatus, "in_transit");
      assert.equal(tracking.events.length, 1);
      assert.equal(tracking.events[0].location, "MISSISSAUGA, ON");

      const pendingTracking = await getTrackingSummary({
        trackingNumber: "7023456789012345",
        fetchImpl: async () => ({
          ok: false,
          status: 404,
          text: async () => "",
        }),
      });
      assert.equal(pendingTracking.pending, true);
      assert.equal(pendingTracking.shipmentStatus, "pending_carrier_scan");
    }
  );
});

test("AddressComplete find and retrieve normalize Canadian addresses", async () => {
  await withTempEnv(
    { CANADA_POST_ADDRESSCOMPLETE_KEY: "AA11-BB22-CC33-DD44" },
    async () => {
      const findRes = await findAddressSuggestions({
        searchTerm: "100 King St W",
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            Items: [
              {
                Id: "CA|CP|B|123",
                Text: "100 King St W",
                Description: "Toronto, ON, M5X 1A9",
                Next: "Retrieve",
              },
            ],
          }),
        }),
      });
      assert.equal(findRes.suggestions.length, 1);
      assert.equal(findRes.suggestions[0].id, "CA|CP|B|123");

      const retRes = await retrieveAddressDetails({
        id: "CA|CP|B|123",
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            Items: [
              {
                Language: "ENG",
                Line1: "100 King St W",
                SubBuilding: "Suite 200",
                City: "Toronto",
                ProvinceCode: "ON",
                PostalCode: "M5X1A9",
                CountryIso2: "CA",
              },
            ],
          }),
        }),
      });
      assert.equal(retRes.address.street, "100 King St W");
      assert.equal(retRes.address.unit, "Suite 200");
      assert.equal(retRes.address.postalCode, "M5X 1A9");
      assert.equal(retRes.address.province, "ON");
    }
  );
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
    tracking_number: "7023456789012345",
    tracking_url:
      "https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=7023456789012345",
    items: [
      { title: "Archival Silk Dress", brand: "Dior", price: 400, quantity: 1 },
    ],
  };

  const html = renderOrderEmail(sampleOrder);
  const text = generateOrderText(sampleOrder);
  const paidHtml = renderPaidEmailHtml(sampleOrder);
  const paidText = renderPaidEmailText(sampleOrder);

  for (const out of [html, text, paidHtml, paidText]) {
    assert.ok(out.includes("MCS-CA-777"));
    assert.ok(out.includes("Shoppers Drug Mart Post Office (M5V)"));
    assert.ok(out.includes("7023456789012345"));
    assert.ok(out.includes("18.50"));
  }
  assert.ok(html.includes("Відстежити"));
});

test("admin emails include rich internal metadata while customer emails exclude internal fields", () => {
  const richOrder = {
    order_ref: "MCS-CA-999",
    customer_name: "Elena Vance",
    email: "elena@example.com",
    phone: "+1 416-555-0199",
    social_handle: "elenavance",
    fulfillment_method: "delivery",
    delivery_method: "canada_post_expedited",
    shipping_service_code: "DOM.EP",
    shipping_service_name: "Canada Post Expedited Parcel",
    canada_post_office_id: "CP-M5V-002",
    canada_post_office_name: "Union Station Post Office",
    shipping_address: {
      street: "200 Bay St",
      unit: "Suite 1200",
      city: "Toronto",
      province: "ON",
      postalCode: "M5J 2J2",
      country: "CA",
    },
    shipping_fee: 20,
    subtotal_amount: 500,
    tax_amount: 67.6,
    tax_label: "HST 13%",
    province: "ON",
    total_amount: 587.6,
    currency: "CAD",
    payment_method: "stripe",
    payment_status: "paid",
    order_status: "shipped",
    status: "paid_stripe",
    stripe_payment_intent_id: "pi_3QxSecretAdminOnly999",
    tracking_number: "7023999988887777",
    tracking_url: "https://www.canadapost-postescanada.ca/track?id=7023999988887777",
    label_url: "https://api.canadapost.ca/label/secret-admin-label.pdf",
    isRental: true,
    type: "rental",
    rental_details: {
      startDate: "2026-12-20",
      endDate: "2026-12-23",
      days: 3,
      purpose: "Editorial Shoot",
      securityDeposit: 250,
      depositStatus: "held",
      bufferDays: 2,
      adminNotes: "VIP internal studio note: handle with care",
    },
    items: [
      {
        id: "prod_arch_42",
        title: "Archival Velvet Coat",
        brand: "YSL",
        selected_size: "S",
        price: 500,
        quantity: 1,
      },
    ],
  };

  const adminHtml = renderOrderEmail(richOrder);
  const adminText = generateOrderText(richOrder);
  const adminPaidHtml = renderPaidEmailHtml(richOrder);
  const adminPaidText = renderPaidEmailText(richOrder);

  for (const out of [adminHtml, adminText, adminPaidHtml, adminPaidText]) {
    assert.ok(out.includes("MCS-CA-999"));
    assert.ok(out.includes("pi_3QxSecretAdminOnly999"));
    assert.ok(out.includes("CP-M5V-002"));
  }
  assert.ok(adminHtml.includes("prod_arch_42"));
  assert.ok(adminHtml.includes("VIP internal studio note: handle with care"));
  assert.ok(adminHtml.includes("secret-admin-label.pdf"));
  assert.ok(adminHtml.includes("DOM.EP"));

  const custHtml = renderCustomerOrderEmail(richOrder);
  const custText = generateCustomerOrderText(richOrder);
  const custPaidHtml = renderCustomerPaidEmailHtml(richOrder);
  const custPaidText = renderCustomerPaidEmailText(richOrder);

  for (const out of [custHtml, custText, custPaidHtml, custPaidText]) {
    assert.ok(out.includes("MCS-CA-999"));
    assert.ok(out.includes("7023999988887777"));
    assert.ok(out.includes("Union Station Post Office"));
    assert.ok(!out.includes("pi_3QxSecretAdminOnly999"));
    assert.ok(!out.includes("CP-M5V-002"));
    assert.ok(!out.includes("VIP internal studio note"));
    assert.ok(!out.includes("secret-admin-label.pdf"));
    assert.ok(!out.includes("prod_arch_42"));
    assert.ok(!out.includes("Автоматичне сповіщення для власника"));
    assert.ok(!out.includes("ADMIN NOTIFICATION"));
  }
  assert.ok(custHtml.includes("Archival Velvet Coat (S)"));
  assert.ok(custPaidHtml.includes("Archival Velvet Coat (S)"));
});

test("getShippingRates and getTrackingSummary use Developer Portal OAuth2 JSON API", async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, method: opts?.method || "GET", headers: opts?.headers || {} });
    if (url.includes("/oauth2/token")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ access_token: "tok_test_123", expires_in: 1800 }),
      };
    }
    if (url.includes("/rating/v1/prices")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            {
              serviceCode: "DOM.RP",
              serviceName: "Regular Parcel",
              priceDetails: { due: 35.7 },
              serviceStandard: {
                expectedTransitTime: 6,
                expectedDeliveryDate: "2026-12-22",
                guaranteedDelivery: false,
              },
            },
          ]),
      };
    }
    if (url.includes("/tracking/v1/pins/")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            pin: "2355925478745332",
            serviceName: "Xpresspost",
            expectedDeliveryDate: "2026-12-22",
            significantEvents: [
              {
                eventDate: "2026-12-16",
                eventTime: "10:00:00",
                eventDescription: "Electronic information submitted by shipper",
                eventSite: "TORONTO",
                eventProvince: "ON",
              },
            ],
          }),
      };
    }
    return { ok: false, status: 404, text: async () => "" };
  };

  await withTempEnv(
    {
      CANADA_POST_API_KEY: "cadd0000111122223333444455550602",
      CANADA_POST_API_SECRET: "c65c000011112222333344445555928b",
      CANADA_POST_CUSTOMER_NUMBER: "0001354763",
      CANADA_POST_CONTRACT_ID: "",
    },
    async () => {
      const rates = await getShippingRates({
        destinationPostal: "K1A 0B1",
        weightKg: 1.2,
        fetchImpl: mockFetch,
      });
      assert.equal(rates.rates.length, 1);
      assert.equal(rates.selectedRate.serviceCode, "DOM.RP");
      assert.equal(rates.selectedRate.price, 35.7);

      const tracking = await getTrackingSummary({
        trackingNumber: "2355925478745332",
        fetchImpl: mockFetch,
      });
      assert.equal(tracking.available, true);
      assert.equal(tracking.shipmentStatus, "in_transit");
      assert.equal(tracking.events[0].location, "TORONTO, ON");
    }
  );

  assert.ok(calls.some((c) => c.url.includes("/oauth2/token")));
  assert.ok(calls.some((c) => c.url.includes("/rating/v1/prices")));
  assert.ok(calls.some((c) => c.url.includes("/tracking/v1/pins/2355925478745332/details")));
});
