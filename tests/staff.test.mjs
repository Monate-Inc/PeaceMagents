/** Staff login, till and hiring handlers against a small fake Supabase. */
import test, { mock } from "node:test";
import assert from "node:assert/strict";

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_ANON_KEY = "anon";

const db = { staff_members: [], profiles: [], store_sales: [], product_barcodes: [] };
const log = { rpc: [], auth: [] };
let allowed = true, rpcError = null, insertError = null;

function from(table) {
  let rows = db[table];
  const q = {
    select: () => q, order: () => q, limit: () => q, gte: () => q,
    eq: (column, value) => { rows = rows.filter((row) => row[column] === value); return q; },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    insert: async (row) => { if (!insertError) db[table].push({ active: true, ...row }); return { error: insertError }; },
    update: (patch) => ({ eq: async (c, v) => { db[table].filter((r) => r[c] === v).forEach((r) => Object.assign(r, patch)); return { error: null }; } }),
    then: (resolve) => resolve({ data: rows, error: null }),
  };
  return q;
}

const supabaseAdmin = {
  from,
  rpc: async (name, args) => {
    log.rpc.push({ name, args });
    if (name === "login_allowed") return { data: allowed, error: null };
    if (name === "staff_sales_totals") return { data: [], error: null };
    if (rpcError && name === "record_store_sale") return { data: null, error: rpcError };
    return { data: { sale_number: "S-1", total_cents: 1500 }, error: null };
  },
  auth: {
    getUser: async (token) => ({ data: { user: token ? { id: token, email: `${token}@x.co` } : null }, error: null }),
    admin: {
      createUser: async (u) => { log.auth.push(["create", u]); return { data: { user: { id: "new-id" } }, error: null }; },
      deleteUser: async (id) => { log.auth.push(["delete", id]); return { error: null }; },
      updateUserById: async (id, change) => { log.auth.push(["update", id, change]); return { error: null }; },
    },
  },
};
mock.module("../lib/supabase.js", { namedExports: { supabaseAdmin } });

const { normalisePhone } = await import("../lib/staff-rules.js");
const login = (await import("../api/login.js")).default;
const sales = (await import("../api/staff/sales.js")).default;
const { startOfToday } = await import("../api/staff/sales.js");
const password = (await import("../api/staff/password.js")).default;
const staff = (await import("../api/admin/staff.js")).default;

let asked = [];
mock.method(globalThis, "fetch", async (_url, init) => {
  const body = JSON.parse(init.body);
  asked.push(body.email);
  return body.password === "right-password" ? Response.json({ access_token: "t", refresh_token: "r", expires_in: 3600 }) : Response.json({}, { status: 400 });
});

const RUDO = { id: "rudo-id", full_name: "Rudo", username: "rudo", email: "rudo@x.co", phone: "+263771234567", auth_email: "rudo@staff.local", active: true };
function reset() {
  Object.assign(db, { staff_members: [{ ...RUDO }], profiles: [{ id: "owner-id", role: "admin" }, { id: "shopper-id", role: "customer" }], store_sales: [], product_barcodes: [] });
  log.rpc = []; log.auth = []; asked = []; allowed = true; rpcError = null; insertError = null;
}
async function call(handler, method, { body, as, query } = {}) {
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method, body, query: query || {}, headers: as ? { authorization: `Bearer ${as}` } : {} }, res);
  return res;
}
const signIn = (who, pass = "right-password") => call(login, "POST", { body: { login: who, password: pass } });

test("phone numbers are understood however they are typed", () => {
  for (const typed of ["0771234567", "077 123 4567", "+263 77 123 4567", "263771234567"]) assert.equal(normalisePhone(typed), "+263771234567");
  assert.equal(normalisePhone("+27821234567"), "+27821234567");
  for (const bad of ["rudo", "12345", "", null, "771234567"]) assert.equal(normalisePhone(bad), null);
});

test("login: username, email and phone all reach the same staff login", async () => {
  for (const who of ["rudo", "RUDO", "rudo@x.co", "0771234567"]) {
    reset();
    const res = await signIn(who);
    assert.equal(res.code, 200, who);
    assert.deepEqual(asked, ["rudo@staff.local"]);
  }
});

test("login: wrong password and unknown person get the same answer, and are counted", async () => {
  reset();
  const wrong = await signIn("rudo", "nope");
  const unknown = await signIn("nobody");
  assert.deepEqual([wrong.code, wrong.body], [unknown.code, unknown.body]);
  assert.equal(wrong.code, 401);
  assert.equal(log.rpc.filter((c) => c.name === "login_result" && c.args.p_success === false).length, 2);
});

test("login: locked logins never reach the password check; switched-off staff are refused", async () => {
  reset(); allowed = false;
  assert.equal((await signIn("rudo")).code, 429);
  assert.equal(asked.length, 0);
  reset(); db.staff_members[0].active = false;
  const off = await signIn("rudo");
  assert.equal(off.code, 403);
  assert.equal(off.body.session, undefined);
});

test("till: only active staff and the owner get in; the seller comes from the session", async () => {
  reset();
  assert.equal((await call(sales, "GET")).code, 401);
  assert.equal((await call(sales, "GET", { as: "shopper-id" })).code, 403);
  assert.equal((await call(sales, "GET", { as: "owner-id" })).body.me.role, "admin");
  const body = { requestId: "00000000-0000-4000-8000-000000000001", method: "cash", soldBy: "owner-id", items: [{ slug: "a", size: "M", quantity: 1, price: 1 }] };
  assert.equal((await call(sales, "POST", { as: "rudo-id", body })).code, 201);
  const sent = log.rpc.find((c) => c.name === "record_store_sale").args;
  assert.equal(sent.p_sold_by, "rudo-id");
  assert.deepEqual(sent.p_items, [{ slug: "a", size: "M", quantity: 1 }]);
  db.staff_members[0].active = false;
  assert.equal((await call(sales, "POST", { as: "rudo-id", body })).code, 403);
});

test("till: shop messages are shown, database internals are not", async () => {
  reset();
  const body = { requestId: "00000000-0000-4000-8000-000000000001", method: "cash", items: [{ slug: "a", quantity: 1 }] };
  rpcError = { code: "P0001", message: 'Only 1 of "Tee" can be sold right now.' };
  assert.match((await call(sales, "POST", { as: "rudo-id", body })).body.error, /Only 1 of/);
  rpcError = { code: "23505", message: "duplicate key secret_table" };
  assert.doesNotMatch((await call(sales, "POST", { as: "rudo-id", body })).body.error, /secret_table/);
});

test("today starts at midnight in Zimbabwe", () => {
  assert.equal(startOfToday(Date.parse("2026-12-14T21:59:00Z")), "2026-12-13T22:00:00.000Z");
  assert.equal(startOfToday(Date.parse("2026-12-14T22:01:00Z")), "2026-12-14T22:00:00.000Z");
});

test("password: staff must know the current one", async () => {
  reset();
  assert.equal((await call(password, "POST", { as: "rudo-id", body: { current: "nope", next: "longer-one" } })).code, 400);
  assert.equal((await call(password, "POST", { as: "rudo-id", body: { current: "right-password", next: "short" } })).code, 400);
  assert.equal(log.auth.length, 0);
  assert.equal((await call(password, "POST", { as: "rudo-id", body: { current: "right-password", next: "longer-one" } })).code, 200);
  assert.deepEqual(log.auth, [["update", "rudo-id", { password: "longer-one" }]]);
});

const TARI = { name: "Tari Moyo", username: "Tari", phone: "0779999999", password: "first-password" };

test("hiring: owner only; staff cannot hire, reset or cancel", async () => {
  for (const as of [undefined, "rudo-id", "shopper-id"]) {
    reset();
    for (const method of ["GET", "POST", "PATCH"]) assert.ok([401, 403].includes((await call(staff, method, { as, body: TARI })).code));
    assert.equal(log.auth.length, 0);
  }
});

test("hiring: creates a login, checks details, and never leaves half a login behind", async () => {
  reset();
  assert.equal((await call(staff, "POST", { as: "owner-id", body: TARI })).code, 201);
  assert.equal(db.staff_members[1].username, "tari");
  assert.equal(db.staff_members[1].phone, "+263779999999");
  for (const [change, code] of [[{ phone: "" }, 400], [{ username: "a b" }, 400], [{ username: "0771112223" }, 400], [{ password: "short" }, 400], [{ username: "rudo" }, 409], [{ username: "tari2", phone: "0771234567" }, 409]]) {
    assert.equal((await call(staff, "POST", { as: "owner-id", body: { ...TARI, ...change } })).code, code, JSON.stringify(change));
  }
  reset(); insertError = { message: "down" };
  assert.equal((await call(staff, "POST", { as: "owner-id", body: TARI })).code, 500);
  assert.deepEqual(log.auth.at(-1), ["delete", "new-id"]);
});

test("managing: switching off blocks the login; the owner's own login can't be touched here", async () => {
  reset();
  assert.equal((await call(staff, "PATCH", { as: "owner-id", body: { id: "rudo-id", action: "switch-off" } })).code, 200);
  assert.equal(db.staff_members[0].active, false);
  assert.equal(log.auth[0][2].ban_duration, "876000h");
  assert.equal((await call(staff, "PATCH", { as: "owner-id", body: { id: "owner-id", action: "reset-password", password: "long-enough" } })).code, 404);
});
