const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeFulfillmentMethod,
  validateAndPriceOrder,
  finalizePaidOrderFromPaymentIntent,
  sanitizeOrderForCustomer,
  checkRentalOverlap,
  decrementStockForItems,
} = require("../lib/orders");

function createMockSupabase({ products = [], initialOrders = [] } = {}) {
  const ordersStore = new Map(initialOrders.map((o) => [o.order_ref, { ...o }]));
  const productsStore = new Map(products.map((p) => [String(p.id), { ...p }]));

  return {
    productsStore,
    ordersStore,
    from(table) {
      if (table === "products") {
        let eqId = null;
        let inIds = null;
        let updatePayload = null;
        const builder = {
          select() {
            return builder;
          },
          in(_col, ids) {
            inIds = ids.map(String);
            return builder;
          },
          eq(_col, val) {
            eqId = String(val);
            return builder;
          },
          update(payload) {
            updatePayload = payload;
            return builder;
          },
          async maybeSingle() {
            const p = productsStore.get(eqId) || null;
            return { data: p, error: null };
          },
          then(resolve) {
            if (updatePayload && eqId) {
              const curr = productsStore.get(eqId);
              if (curr) {
                Object.assign(curr, updatePayload);
              }
              return resolve({ data: curr ? [curr] : [], error: null });
            }
            const list = (inIds || [])
              .map((id) => productsStore.get(id))
              .filter(Boolean);
            return resolve({ data: list, error: null });
          },
        };
        return builder;
      }

      if (table === "orders") {
        let eqRef = null;
        let neqStatus = null;
        let updatePayload = null;
        let upsertRows = null;
        const builder = {
          select() {
            return builder;
          },
          eq(_col, val) {
            eqRef = val;
            return builder;
          },
          or(expr) {
            const match = /order_ref\.eq\.([^,]+)/.exec(expr);
            if (match) eqRef = match[1];
            return builder;
          },
          neq(_col, val) {
            neqStatus = val;
            return builder;
          },
          limit() {
            return builder;
          },
          update(payload) {
            updatePayload = payload;
            return builder;
          },
          upsert(rows) {
            upsertRows = rows;
            return builder;
          },
          async maybeSingle() {
            if (upsertRows) {
              for (const row of upsertRows) {
                ordersStore.set(row.order_ref, { ...row, id: "ord-uuid-1" });
              }
              return { data: ordersStore.get(upsertRows[0].order_ref), error: null };
            }
            if (updatePayload && eqRef) {
              const curr = ordersStore.get(eqRef);
              if (!curr) return { data: null, error: null };
              if (neqStatus && curr.status === neqStatus) {
                return { data: null, error: null };
              }
              Object.assign(curr, updatePayload);
              return { data: { ...curr }, error: null };
            }
            return { data: ordersStore.get(eqRef) || null, error: null };
          },
        };
        return builder;
      }

      return {
        delete() {
          return this;
        },
        eq() {
          return Promise.resolve({ data: [], error: null });
        },
        insert() {
          return Promise.resolve({ data: [], error: null });
        },
      };
    },
  };
}

test("normalizeFulfillmentMethod maps pickup and delivery variants accurately", () => {
  assert.equal(normalizeFulfillmentMethod({ fulfillment_method: "pickup" }), "pickup");
  assert.equal(normalizeFulfillmentMethod({ delivery_method: "showroom_pickup" }), "pickup");
  assert.equal(normalizeFulfillmentMethod({ delivery_method: "showroom_fitting" }), "pickup");
  assert.equal(normalizeFulfillmentMethod({ fulfillment_method: "delivery" }), "delivery");
  assert.equal(normalizeFulfillmentMethod({}), "delivery");
});

test("validateAndPriceOrder computes pickup total server-side ignoring client prices", async () => {
  const mockDb = createMockSupabase({
    products: [
      {
        id: "101",
        brand: "Chanel",
        title: "Vintage Tweed Jacket",
        price: 1200,
        stock: 2,
        is_sold: false,
        details: { size: "FR 38" },
      },
    ],
  });

  const res = await validateAndPriceOrder(mockDb, {
    items: [{ id: "101", quantity: 1, price: 1 }], // tampered price ignored
    fulfillment_method: "pickup",
  });

  assert.equal(res.ok, true);
  assert.equal(res.fulfillmentMethod, "pickup");
  assert.equal(res.subtotal, 1200);
  assert.equal(res.shippingFee, 0);
  assert.equal(res.tax.province, "ON");
  assert.equal(res.tax.amount, 156);
  assert.equal(res.grandTotal, 1356);
  assert.equal(res.verifiedItems[0].selected_size, "FR 38");
});

test("finalizePaidOrderFromPaymentIntent is idempotent and prevents duplicate stock decrement", async () => {
  const mockDb = createMockSupabase({
    products: [{ id: "101", title: "Silk Gown", price: 500, stock: 2, is_sold: false }],
    initialOrders: [
      {
        order_ref: "MCS-CA-999",
        customer_name: "Lauren Miller",
        email: "lauren@example.com",
        fulfillment_method: "pickup",
        total_amount: 565,
        status: "pending_payment",
        payment_status: "pending",
        items: [{ id: "101", quantity: 1, price: 500 }],
      },
    ],
  });

  let emailCount = 0;
  const sentRefs = new Set();
  const pi = {
    id: "pi_test_123",
    status: "succeeded",
    currency: "cad",
    amount: 56500,
    amount_received: 56500,
    metadata: { order_ref: "MCS-CA-999" },
  };

  const first = await finalizePaidOrderFromPaymentIntent(mockDb, pi, {
    sendPaidEmailFn: async () => {
      emailCount += 1;
    },
    sentPaidRefs: sentRefs,
  });

  assert.equal(first.ok, true);
  assert.equal(first.alreadyPaid, false);
  assert.equal(emailCount, 1);
  assert.equal(mockDb.productsStore.get("101").stock, 1);

  // Second call (e.g. webhook + frontend confirm race) must be a no-op
  const second = await finalizePaidOrderFromPaymentIntent(mockDb, pi, {
    sendPaidEmailFn: async () => {
      emailCount += 1;
    },
    sentPaidRefs: sentRefs,
  });

  assert.equal(second.ok, true);
  assert.equal(second.alreadyPaid, true);
  assert.equal(emailCount, 1);
  assert.equal(mockDb.productsStore.get("101").stock, 1);
});

test("finalizePaidOrderFromPaymentIntent rejects underpaid PaymentIntent", async () => {
  const mockDb = createMockSupabase({
    initialOrders: [
      {
        order_ref: "MCS-CA-UNDER",
        total_amount: 500,
        status: "pending_payment",
        payment_status: "pending",
        items: [],
      },
    ],
  });

  await assert.rejects(
    () =>
      finalizePaidOrderFromPaymentIntent(mockDb, {
        id: "pi_under",
        status: "succeeded",
        currency: "cad",
        amount_received: 10000,
        metadata: { order_ref: "MCS-CA-UNDER" },
      }),
    /Payment amount mismatch/
  );
});

test("sanitizeOrderForCustomer includes pickup location only for pickup orders", () => {
  const pickupView = sanitizeOrderForCustomer({
    order_ref: "MCS-CA-1",
    fulfillment_method: "pickup",
    total_amount: 113,
    items: [],
  });
  assert.ok(pickupView.pickup_location);
  assert.equal(pickupView.pickup_location.postalCode, "M5V 2Z3");

  const deliveryView = sanitizeOrderForCustomer({
    order_ref: "MCS-CA-2",
    fulfillment_method: "delivery",
    total_amount: 140,
    items: [],
  });
  assert.equal(deliveryView.pickup_location, null);
});

test("checkRentalOverlap ignores stale pending_payment holds older than 20 minutes", async () => {
  const staleIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const freshIso = new Date(Date.now() - 2 * 60 * 1000).toISOString();

  const makeMock = (rows) => ({
    from() {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        in() { return Promise.resolve({ data: rows, error: null }); },
        then(resolve) { return resolve({ data: rows, error: null }); },
      };
      return builder;
    },
  });

  const staleRes = await checkRentalOverlap(
    makeMock([
      {
        order_ref: "MCS-RENT-STALE",
        status: "pending_payment",
        created_at: staleIso,
        rental_details: { startDate: "2026-12-20", endDate: "2026-12-23" },
        items: [{ id: "101" }],
      },
    ]),
    "101",
    "2026-12-21",
    "2026-12-24"
  );
  assert.equal(staleRes.available, true);

  const freshRes = await checkRentalOverlap(
    makeMock([
      {
        order_ref: "MCS-RENT-FRESH",
        status: "pending_payment",
        created_at: freshIso,
        rental_details: { startDate: "2026-12-20", endDate: "2026-12-23" },
        items: [{ id: "101" }],
      },
    ]),
    "101",
    "2026-12-21",
    "2026-12-24"
  );
  assert.equal(freshRes.available, false);
});

test("decrementStockForItems uses atomic decrement_product_stock RPC when available", async () => {
  let calledRpc = null;
  const mockWithRpc = {
    async rpc(fnName, params) {
      calledRpc = { fnName, params };
      return { data: [{ id: params.p_product_id, stock: 1, is_sold: false }], error: null };
    },
  };

  await decrementStockForItems(mockWithRpc, [{ id: "prod-1", quantity: 2 }]);
  assert.deepEqual(calledRpc, {
    fnName: "decrement_product_stock",
    params: { p_product_id: "prod-1", p_qty: 2 },
  });
});


test("checkRentalOverlap enforces 2-day studio buffer and respects returned/cancelled statuses", async () => {
  const makeMock = (rows) => ({
    from() {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        then(resolve) { return resolve({ data: rows, error: null }); },
      };
      return builder;
    },
  });

  // Active delivered rental Dec 10 -> Dec 13 (buffer blocks Dec 8 -> Dec 15)
  const dbWithDelivered = makeMock([
    {
      order_ref: "MCS-RENT-1",
      status: "delivered",
      order_status: "active_rental",
      rental_details: { startDate: "2026-12-10", endDate: "2026-12-13" },
      items: [{ id: "101" }],
    },
  ]);

  const bufferConflict = await checkRentalOverlap(
    dbWithDelivered,
    "101",
    "2026-12-14",
    "2026-12-17"
  );
  assert.equal(bufferConflict.available, false);
  assert.equal(bufferConflict.bufferDays, 2);

  const afterBuffer = await checkRentalOverlap(
    dbWithDelivered,
    "101",
    "2026-12-16",
    "2026-12-19"
  );
  assert.equal(afterBuffer.available, true);

  // Returned rental no longer blocks overlapping dates
  const dbWithReturned = makeMock([
    {
      order_ref: "MCS-RENT-2",
      status: "returned",
      order_status: "returned",
      rental_details: { startDate: "2026-12-10", endDate: "2026-12-13" },
      items: [{ id: "101" }],
    },
  ]);
  const freedRes = await checkRentalOverlap(
    dbWithReturned,
    "101",
    "2026-12-11",
    "2026-12-14"
  );
  assert.equal(freedRes.available, true);
});

test("validateAndPriceOrder enforces min_rental_days and returns untaxed securityDeposit", async () => {
  const mockDb = createMockSupabase({
    products: [
      {
        id: "202",
        brand: "Dior",
        title: "Archival Gown",
        price: 2000,
        rental_available: true,
        rental_price: 300,
        rental_deposit: 400,
        min_rental_days: 3,
        stock: 1,
        is_sold: false,
      },
    ],
  });

  const tooShort = await validateAndPriceOrder(mockDb, {
    items: [{ id: "202", quantity: 1 }],
    isRental: true,
    rentalStartDate: "2027-01-10",
    rentalEndDate: "2027-01-12",
    fulfillment_method: "pickup",
  });
  assert.equal(tooShort.ok, false);
  assert.equal(tooShort.code, "MIN_RENTAL_DAYS");

  const valid = await validateAndPriceOrder(mockDb, {
    items: [{ id: "202", quantity: 1 }],
    isRental: true,
    rentalStartDate: "2027-01-10",
    rentalEndDate: "2027-01-13",
    fulfillment_method: "pickup",
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.subtotal, 300);
  assert.equal(valid.tax.amount, 39); // 13% of 300, deposit is NOT taxed
  assert.equal(valid.grandTotal, 339);
  assert.equal(valid.rentalPricing.securityDeposit, 400);
});

test("validateAndPriceOrder rejects purchasing a rental-only item but allows renting it", async () => {
  const mockDb = createMockSupabase({
    products: [
      {
        id: "303",
        brand: "Valentino",
        title: "Archive Runway Gown",
        price: 0,
        rental_available: true,
        rental_price: 280,
        rental_deposit: 250,
        min_rental_days: 3,
        stock: 1,
        is_sold: false,
      },
    ],
  });

  const buyAttempt = await validateAndPriceOrder(mockDb, {
    items: [{ id: "303", quantity: 1 }],
    isRental: false,
    fulfillment_method: "pickup",
  });
  assert.equal(buyAttempt.ok, false);
  assert.equal(buyAttempt.code, "RENTAL_ONLY_ITEM");

  const rentAttempt = await validateAndPriceOrder(mockDb, {
    items: [{ id: "303", quantity: 1 }],
    isRental: true,
    rentalStartDate: "2027-02-01",
    rentalEndDate: "2027-02-04",
    fulfillment_method: "pickup",
  });
  assert.equal(rentAttempt.ok, true);
  assert.equal(rentAttempt.subtotal, 280);
});
