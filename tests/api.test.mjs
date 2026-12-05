/**
 * API handler tests. Supabase is replaced by a recording fake and
 * Paynow's network calls by canned, correctly-signed responses, so
 * these run offline and never touch real data or real money.
 *
 * The property that matters most: an order is marked paid only for a
 * hash-valid Paynow message with the right reference, the right
 * amount and a paid status. Everything else must leave it unpaid.
 */

import test, { mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
process.env.SUPABASE_ANON_KEY = "test-anon-key";
process.env.PAYNOW_INTEGRATION_ID = "12345";
process.env.PAYNOW_INTEGRATION_KEY = "test-integration-key";
process.env.CRON_SECRET = "cron-secret";

/* ---------- fake Supabase ---------- */

const state = { tables: {}, rpc: [], updates: [], rpcResults: {}, user: null, profile: null };

function query(table) {
  const q = {
    select: () => q, eq: () => q, order: () => q, limit: () => q, like: () => q, delete: () => q,
    insert: (row) => { state.updates.push({ table, insert: row }); return Promise.resolve({ error: null }); },
    update: (row) => { state.updates.push({ table, update: row }); return q; },
    maybeSingle: () => Promise.resolve({ data: state.tables[table]?.[0] ?? null, error: null }),
    single: () => Promise.resolve({ data: state.tables[table]?.[0] ?? null, error: null }),
    then: (resolve) => resolve({ data: state.tables[table] ?? [], error: null }),
  };
  return q;
}

const supabaseAdmin = {
  from: (table) => (table === "profiles" ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.profile, error: null }) }) }) } : query(table)),
  rpc: async (name, args) => {
    state.rpc.push({ name, args });
    return state.rpcResults[name] ?? { data: { order_number: "PM-20261205-ABCDEF12" }, error: null };
  },
  auth: { getUser: async () => (state.user ? { data: { user: state.user }, error: null } : { data: { user: null }, error: new Error("bad token") }) },
};

mock.module("../lib/supabase.js", { namedExports: { supabaseAdmin } });

const { verifyPaynowHash, parsePaynowMessage, buildPaynowRequest } = await import("../lib/paynow.js");
const { settleOrderFromPaynow, amountToCents } = await import("../lib/paynow-settle.js");
const callback = (await import("../api/paynow/callback.js")).default;
const orderStatus = (await import("../api/order-status.js")).default;
const reconcile = (await import("../api/paynow/reconcile.js")).default;
const inventory = (await import("../api/admin/inventory.js")).default;
const products = (await import("../api/admin/products.js")).default;
const enquiries = (await import("../api/enquiries.js")).default;
const checkout = (await import("../api/checkout.js")).default;

/* ---------- helpers ---------- */

function sign(values) {
  const joined = Object.values(values).join("");
  const hash = crypto.createHash("sha512").update(joined + process.env.PAYNOW_INTEGRATION_KEY, "utf8").digest("hex").toUpperCase();
  return new URLSearchParams({ ...values, hash }).toString();
}

const ORDER = { id: "order-1", order_number: "PM-20261205-ABCDEF12", total_cents: 3000, status: "pending_payment", payment_poll_url: "https://www.paynow.co.zw/poll/1", order_items: [] };

const paynow = (overrides = {}) => ({ reference: ORDER.order_number, paynowreference: "998877", amount: "30.00", status: "Paid", ...overrides });

function respond() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  res.setHeader = (key, value) => { res.headers[key] = value; };
  return res;
}

function reset(order = ORDER) {
  state.tables = { orders: [{ ...order }] };
  state.rpc = [];
  state.updates = [];
  state.rpcResults = {};
  state.user = null;
  state.profile = null;
}

const confirms = () => state.rpc.filter((call) => call.name === "confirm_order_paid");
const releases = () => state.rpc.filter((call) => call.name === "release_order_reservation");

function stubPoll(values) {
  return mock.method(globalThis, "fetch", async () => ({ ok: true, status: 200, text: async () => sign(values) }));
}

/* ---------- Paynow hashing ---------- */

test("Paynow hash: a correctly signed message verifies; any tampering fails", () => {
  const message = parsePaynowMessage(sign(paynow()));
  assert.equal(verifyPaynowHash(message), true);
  assert.equal(verifyPaynowHash({ ...message, amount: "1.00" }), false);
  assert.equal(verifyPaynowHash({ ...message, status: "Paid", reference: "PM-OTHER" }), false);
  assert.equal(verifyPaynowHash({ ...message, hash: undefined }), false);
  assert.equal(verifyPaynowHash({ ...message, hash: "00" }), false);
});

test("Paynow request: outgoing initiation carries a hash that verifies", () => {
  const request = buildPaynowRequest({ reference: "PM-1", amount: "30.00", additionalInfo: "x", returnUrl: "https://a/r", resultUrl: "https://a/c", authEmail: "a@b.co" });
  assert.equal(verifyPaynowHash(request), true);
  assert.equal(request.amount, "30.00");
});

test("amounts are parsed strictly", () => {
  assert.equal(amountToCents("30.00"), 3000);
  assert.equal(amountToCents("30"), 3000);
  assert.equal(amountToCents("29.999"), null);
  assert.equal(amountToCents("-5"), null);
  assert.equal(amountToCents("abc"), null);
  assert.equal(amountToCents(""), null);
});

/* ---------- the settlement rules ---------- */

test("settle: Paid with matching reference and amount confirms the order", async () => {
  reset();
  const result = await settleOrderFromPaynow(supabaseAdmin, ORDER, parsePaynowMessage(sign(paynow())));
  assert.equal(result.outcome, "paid");
  assert.equal(confirms().length, 1);
  assert.equal(confirms()[0].args.p_paynow_amount_cents, 3000);
});

for (const status of ["Created", "Sent", "Pending", "", "Unknown"]) {
  test(`settle: status "${status}" never marks the order paid`, async () => {
    reset();
    const result = await settleOrderFromPaynow(supabaseAdmin, ORDER, paynow({ status }));
    assert.equal(result.outcome, "pending");
    assert.equal(state.rpc.length, 0);
  });
}

test("settle: wrong amount, wrong reference or missing Paynow reference are rejected", async () => {
  for (const bad of [{ amount: "3.00" }, { amount: "30.01" }, { amount: "" }, { reference: "PM-20261205-00000000" }, { reference: "" }, { paynowreference: "" }]) {
    reset();
    const result = await settleOrderFromPaynow(supabaseAdmin, ORDER, paynow(bad));
    assert.equal(result.outcome, "rejected", JSON.stringify(bad));
    assert.equal(state.rpc.length, 0, JSON.stringify(bad));
  }
});

test("settle: Cancelled and Failed release the stock without confirming", async () => {
  reset();
  assert.equal((await settleOrderFromPaynow(supabaseAdmin, ORDER, paynow({ status: "Cancelled" }))).outcome, "cancelled");
  assert.equal((await settleOrderFromPaynow(supabaseAdmin, ORDER, paynow({ status: "Failed" }))).outcome, "failed");
  assert.equal(confirms().length, 0);
  assert.deepEqual(releases().map((call) => call.args.p_reason), ["paynow-cancelled", "payment-failed"]);
});

test("settle: a payment arriving after the order was cancelled is flagged, not dropped and not auto-confirmed", async () => {
  reset();
  const result = await settleOrderFromPaynow(supabaseAdmin, { ...ORDER, status: "cancelled" }, paynow());
  assert.equal(result.outcome, "manual_review");
  assert.equal(confirms().length, 0);
  assert.equal(state.updates[0].update.payment_raw_response.review, "paid-after-release");
});

test("settle: an already-paid order is left alone", async () => {
  reset();
  assert.equal((await settleOrderFromPaynow(supabaseAdmin, { ...ORDER, status: "paid" }, paynow())).outcome, "already_paid");
  assert.equal(state.rpc.length, 0);
});

/* ---------- /api/paynow/callback ---------- */

test("callback: a forged message (bad hash) is refused before any database work", async () => {
  reset();
  const res = respond();
  await callback({ method: "POST", body: sign(paynow()).replace("30.00", "30.01"), headers: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(state.rpc.length, 0);
});

test("callback: a valid Paid message, re-confirmed by polling Paynow, marks the order paid", async () => {
  reset();
  const poll = stubPoll(paynow());
  const res = respond();
  await callback({ method: "POST", body: sign(paynow({ pollurl: "https://www.paynow.co.zw/poll/1" })), headers: {} }, res);
  poll.mock.restore();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "paid");
  assert.equal(confirms().length, 1);
});

test("callback: message says Paid but Paynow's own poll says Created → order stays unpaid", async () => {
  reset();
  const poll = stubPoll(paynow({ status: "Created" }));
  const res = respond();
  await callback({ method: "POST", body: sign(paynow({ pollurl: "https://www.paynow.co.zw/poll/1" })), headers: {} }, res);
  poll.mock.restore();
  assert.equal(res.body.status, "pending");
  assert.equal(confirms().length, 0);
});

test("callback: body parsed into an object by the host still verifies", async () => {
  reset();
  const res = respond();
  await callback({ method: "POST", body: Object.fromEntries(new URLSearchParams(sign(paynow()))), headers: {} }, res);
  assert.equal(res.body.status, "paid");
});

test("callback: unknown order → 404, GET → 405", async () => {
  reset();
  state.tables.orders = [];
  let res = respond();
  await callback({ method: "POST", body: sign(paynow()), headers: {} }, res);
  assert.equal(res.statusCode, 404);
  res = respond();
  await callback({ method: "GET", headers: {} }, res);
  assert.equal(res.statusCode, 405);
});

/* ---------- /api/order-status ---------- */

test("order status: malformed order numbers are refused", async () => {
  for (const order of ["", "PM-1", "' or 1=1 --", "PM-20261205-ZZZZZZZZ"]) {
    const res = respond();
    await orderStatus({ method: "GET", query: { order }, headers: {} }, res);
    assert.equal(res.statusCode, 400, order);
  }
});

test("order status: pending order + Paynow says Created → reported unpaid, nothing confirmed", async () => {
  reset();
  const poll = stubPoll(paynow({ status: "Created" }));
  const res = respond();
  await orderStatus({ method: "GET", query: { order: ORDER.order_number }, headers: {} }, res);
  poll.mock.restore();
  assert.equal(res.body.paid, false);
  assert.equal(res.body.status, "pending_payment");
  assert.equal(confirms().length, 0);
});

test("order status: pending order + Paynow unreachable → still unpaid, no crash", async () => {
  reset();
  const poll = mock.method(globalThis, "fetch", async () => { throw new Error("network down"); });
  const res = respond();
  await orderStatus({ method: "GET", query: { order: ORDER.order_number }, headers: {} }, res);
  poll.mock.restore();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.paid, false);
});

test("order status: response carries no customer contact details", async () => {
  reset({ ...ORDER, status: "paid", customer_email: "x@y.z", customer_phone: "123" });
  const res = respond();
  await orderStatus({ method: "GET", query: { order: ORDER.order_number }, headers: {} }, res);
  assert.equal(res.body.paid, true);
  assert.doesNotMatch(JSON.stringify(res.body), /x@y\.z|customer/);
});

/* ---------- /api/paynow/reconcile ---------- */

test("reconcile: requires the cron secret", async () => {
  for (const authorization of [undefined, "Bearer wrong", "cron-secret"]) {
    const res = respond();
    await reconcile({ method: "POST", headers: { authorization }, query: {} }, res);
    assert.equal(res.statusCode, 401);
  }
});

test("reconcile: unpaid order just past expiry keeps its stock; long-abandoned one releases it", async () => {
  for (const [hours, expected] of [[0.2, "still_pending"], [30, "released_abandoned"]]) {
    reset();
    state.rpcResults.get_expired_pending_orders = { data: [{ ...ORDER, expires_at: new Date(Date.now() - hours * 36e5).toISOString() }], error: null };
    const poll = stubPoll(paynow({ status: "Created" }));
    const res = respond();
    await reconcile({ method: "POST", headers: { authorization: "Bearer cron-secret" }, query: {} }, res);
    poll.mock.restore();
    assert.equal(res.body.results[0].outcome, expected);
    assert.equal(confirms().length, 0);
    assert.equal(releases().length, expected === "released_abandoned" ? 1 : 0);
  }
});

/* ---------- admin endpoints ---------- */

test("admin endpoints: no token → 401, signed-in non-admin → 403", async () => {
  for (const handler of [inventory, products]) {
    reset();
    let res = respond();
    await handler({ method: "GET", headers: {}, query: {} }, res);
    assert.equal(res.statusCode, 401);

    state.user = { id: "u1", email: "shopper@example.com" };
    state.profile = { id: "u1", role: "customer" };
    res = respond();
    await handler({ method: "GET", headers: { authorization: "Bearer shopper-token" }, query: {} }, res);
    assert.equal(res.statusCode, 403);
  }
});

function asAdmin() {
  state.user = { id: "admin-1", email: "owner@example.com" };
  state.profile = { id: "admin-1", role: "admin" };
  return { authorization: "Bearer admin-token" };
}

test("admin inventory: scan uses the barcode function; bad input is refused", async () => {
  reset();
  const headers = asAdmin();

  let res = respond();
  await inventory({ method: "POST", headers, body: { barcode: "6001234567892", quantity: 3, reason: "scan-in" } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(state.rpc.at(-1), { name: "admin_scan_adjust", args: { p_barcode: "6001234567892", p_quantity_delta: 3, p_reason: "scan-in", p_created_by: "admin-1" } });

  res = respond();
  await inventory({ method: "POST", headers, body: { productId: "p1", quantity: -1, reason: "adjustment" } }, res);
  assert.equal(state.rpc.at(-1).name, "admin_adjust_inventory");

  for (const body of [{ barcode: "600", quantity: 0, reason: "scan-in" }, { barcode: "6001234567892", quantity: 1.5, reason: "scan-in" }, { barcode: "6001234567892", quantity: 1, reason: "because" }, { quantity: 1, reason: "scan-in" }]) {
    res = respond();
    await inventory({ method: "POST", headers, body }, res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
});

test("admin products: barcode lookup validates the code", async () => {
  reset();
  const headers = asAdmin();
  let res = respond();
  await products({ method: "GET", headers, query: { barcode: "<script>alert(1)</script>" } }, res);
  assert.equal(res.statusCode, 400);

  state.tables.product_barcodes = [];
  res = respond();
  await products({ method: "GET", headers, query: { barcode: "6001234567892" } }, res);
  assert.deepEqual({ found: res.body.found, barcode: res.body.barcode }, { found: false, barcode: "6001234567892" });
});

/* ---------- storefront endpoints ---------- */

test("enquiries: honeypot is swallowed, bad channel refused, good enquiry stored", async () => {
  reset();
  let res = respond();
  await enquiries({ method: "POST", headers: {}, body: { website: "http://spam", channel: "email", productName: "x" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(state.updates.length, 0);

  res = respond();
  await enquiries({ method: "POST", headers: {}, body: { channel: "telegram", productName: "x" } }, res);
  assert.equal(res.statusCode, 400);

  res = respond();
  await enquiries({ method: "POST", headers: {}, body: { channel: "email", productName: "General enquiry", customerName: "Rudo", message: "Hi" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(state.updates[0].insert.product_name_snapshot, "General enquiry");
});

test("checkout: empty bag, missing contact and bad quantities are refused before any order exists", async () => {
  for (const body of [{ items: [] }, { items: [{ slug: "a", quantity: 1 }], customerName: "", customerEmail: "" }, { items: [{ slug: "a", quantity: -1 }], customerName: "A B", customerEmail: "a@b.co" }, { items: [{ slug: "a", quantity: 1.5 }], customerName: "A B", customerEmail: "a@b.co" }]) {
    reset();
    const res = respond();
    await checkout({ method: "POST", headers: { host: "shop.test" }, body }, res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(state.rpc.length, 0);
  }
});

test("checkout: if Paynow can't be reached, the held stock is released and no payment link is returned", async () => {
  reset();
  state.rpcResults.create_pending_order = { data: { id: "order-1", order_number: ORDER.order_number, total_cents: 3000, currency: "USD" }, error: null };
  const net = mock.method(globalThis, "fetch", async () => { throw new Error("network down"); });
  const res = respond();
  await checkout({ method: "POST", headers: { host: "shop.test" }, body: { items: [{ slug: "a", quantity: 2 }], customerName: "A B", customerEmail: "a@b.co" } }, res);
  net.mock.restore();
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.browserUrl, undefined);
  assert.equal(releases().length, 1);
});
