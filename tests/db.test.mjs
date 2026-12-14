/**
 * Runs every SQL migration, in order, on a real Postgres (PGlite, in
 * process) with stand-ins for the parts Supabase provides (auth schema
 * and the anon / authenticated / service_role roles), then exercises
 * the order and stock functions the API depends on.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const dir = path.resolve(import.meta.dirname, "../supabase/migrations");
const db = new PGlite({ extensions: { pgcrypto } });

const ADMIN = "00000000-0000-0000-0000-0000000000aa";

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const fails = (sql, params, pattern) => assert.rejects(() => db.query(sql, params), pattern);

test("all migrations apply cleanly, in order, twice", async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  `);

  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  assert.equal(files.length, 14);

  for (let pass = 0; pass < 2; pass++) {
    for (const file of files) {
      await db.exec(fs.readFileSync(path.join(dir, file), "utf8"));
    }
  }

  assert.equal((await one("select count(*)::int as n from products")).n, 27);
  // The December drop can be seen but not paid for until it has been counted.
  const drop = await one("select count(*)::int as n, bool_or(allow_direct_checkout) as direct, sum(stock)::int as stock, min(price_cents) as low, max(price_cents) as high from products where sort_order >= 20");
  assert.deepEqual(drop, { n: 13, direct: false, stock: 0, low: 1500, high: 1500 });
  await db.query("insert into auth.users (id, email) values ($1, 'owner@example.com')", [ADMIN]);
});

test("checkout: prices come from the database and stock is reserved, not removed", async () => {
  const order = await one(
    `select * from create_pending_order($1::jsonb, 'Tari Moyo', 'tari@example.com', null, null)`,
    [JSON.stringify([{ slug: "worldwide-jersey", quantity: 2, size: "M" }])]
  );
  assert.match(order.order_number, /^PM-\d{8}-[0-9A-F]{8}$/);
  assert.equal(order.total_cents, 3000);
  assert.equal(order.status, "pending_payment");

  const product = await one("select stock, reserved_stock from products where slug = 'worldwide-jersey'");
  assert.deepEqual(product, { stock: 12, reserved_stock: 2 });
});

test("checkout refuses: more than available, sold out, enquiry-only, bad size, unknown product", async () => {
  const order = (items) => [`select create_pending_order($1::jsonb, 'A B', 'a@b.co', null, null)`, [JSON.stringify(items)]];
  await fails(...order([{ slug: "worldwide-jersey", quantity: 11 }]), /Insufficient available stock/);
  await fails(...order([{ slug: "camo-raglan", quantity: 1 }]), /Insufficient available stock/);
  await fails(...order([{ slug: "chrome-claw-tee", quantity: 1 }]), /requires an enquiry/);
  await fails(...order([{ slug: "sage-graphic-tee", quantity: 1, size: "XXL" }]), /Invalid size/);
  await fails(...order([{ slug: "does-not-exist", quantity: 1 }]), /do not exist/);
});

test("payment: confirming turns the reservation into a sale, once", async () => {
  const order = await one("select id from orders where customer_email = 'tari@example.com'");
  await db.query(`select confirm_order_paid($1, 'PAYNOW-1', 3000, '{}'::jsonb)`, [order.id]);
  await db.query(`select confirm_order_paid($1, 'PAYNOW-1', 3000, '{}'::jsonb)`, [order.id]); // idempotent

  assert.deepEqual(await one("select stock, reserved_stock from products where slug = 'worldwide-jersey'"), { stock: 10, reserved_stock: 0 });
  assert.equal((await one("select status from orders where id = $1", [order.id])).status, "paid");
  assert.equal((await one("select count(*)::int as n from stock_movements where order_id = $1", [order.id])).n, 1);
});

test("payment: an amount that doesn't match the order is refused", async () => {
  const order = await one(
    `select * from create_pending_order($1::jsonb, 'Low Baller', 'low@example.com', null, null)`,
    [JSON.stringify([{ slug: "camo-snapback", quantity: 1 }])]
  );
  await fails(`select confirm_order_paid($1, 'PAYNOW-2', 100, '{}'::jsonb)`, [order.id], /./);
  assert.equal((await one("select status from orders where id = $1", [order.id])).status, "pending_payment");
});

test("cancelled payment releases the stock and can never be confirmed afterwards", async () => {
  const order = await one("select id from orders where customer_email = 'low@example.com'");
  await db.query(`select release_order_reservation($1, 'paynow-cancelled')`, [order.id]);
  assert.deepEqual(await one("select stock, reserved_stock from products where slug = 'camo-snapback'"), { stock: 15, reserved_stock: 0 });
  assert.equal((await one("select status from orders where id = $1", [order.id])).status, "cancelled");
  await fails(`select confirm_order_paid($1, 'PAYNOW-3', 500, '{}'::jsonb)`, [order.id], /cannot be paid/);
});

test("barcodes: link, scan in, scan out, and the ledger adds up", async () => {
  const cap = await one("select id from products where slug = 'camo-snapback'");

  await db.query(`select admin_link_barcode('6001234567892', $1, null, $2)`, [cap.id, ADMIN]);
  let product = await one(`select * from admin_scan_adjust('6001234567892', 5, 'scan-in', $1)`, [ADMIN]);
  assert.equal(product.stock, 20);
  product = await one(`select * from admin_scan_adjust('6001234567892', -3, 'sold-in-store', $1)`, [ADMIN]);
  assert.equal(product.stock, 17);

  const summary = await one("select * from admin_stock_summary() where product_id = $1", [cap.id]);
  assert.equal(Number(summary.units_in), 5);
  assert.equal(Number(summary.units_out), 3);
  assert.equal(Number(summary.units_sold_online), 0);

  const jersey = await one("select id from products where slug = 'worldwide-jersey'");
  const sold = await one("select * from admin_stock_summary() where product_id = $1", [jersey.id]);
  assert.equal(Number(sold.units_sold_online), 2);

  const last = await one("select barcode, reason, stock_before, stock_after from stock_movements where barcode is not null order by created_at desc, stock_after asc limit 1");
  assert.deepEqual(last, { barcode: "6001234567892", reason: "sold-in-store", stock_before: 20, stock_after: 17 });
});

test("barcodes: guards", async () => {
  const tee = await one("select id from products where slug = 'sage-graphic-tee'");
  await fails(`select admin_scan_adjust('0000000000000', 1, 'scan-in', $1)`, [ADMIN], /No product is linked/);
  await fails(`select admin_scan_adjust('6001234567892', -500, 'damaged', $1)`, [ADMIN], /Only 17 in stock/);
  await fails(`select admin_scan_adjust('6001234567892', 0, 'scan-in', $1)`, [ADMIN], /cannot be zero/);
  await fails(`select admin_link_barcode('6001234567892', $1, null, $2)`, [tee.id, ADMIN], /already linked to another product/);
  await fails(`select admin_link_barcode('5901234123457', $1, 'XXL', $2)`, [tee.id, ADMIN], /not one of this product's sizes/);
  await fails(`insert into product_barcodes (barcode, product_id) values ('<script>', $1)`, [tee.id], /check constraint/);

  await db.query(`select admin_link_barcode('5901234123457', $1, 'L', $2)`, [tee.id, ADMIN]);
  assert.equal((await one("select size from product_barcodes where barcode = '5901234123457'")).size, "L");
});

test("barcodes: stock held by an unpaid online order cannot be scanned out", async () => {
  await db.query(
    `select create_pending_order($1::jsonb, 'Hold Er', 'hold@example.com', null, null)`,
    [JSON.stringify([{ slug: "sage-graphic-tee", quantity: 7, size: "L" }])]
  );
  await fails(`select admin_scan_adjust('5901234123457', -2, 'sold-in-store', $1)`, [ADMIN], /reserved by online orders/);
  const product = await one(`select * from admin_scan_adjust('5901234123457', -1, 'sold-in-store', $1)`, [ADMIN]);
  assert.equal(product.stock, 7);
});

test("security: shoppers cannot call server-only functions or read private tables", async () => {
  const functions = [
    "create_pending_order(jsonb, text, text, text, uuid)",
    "confirm_order_paid(uuid, text, integer, jsonb)",
    "release_order_reservation(uuid, text)",
    "admin_adjust_inventory(uuid, integer, text, uuid)",
    "admin_scan_adjust(text, integer, text, uuid)",
    "admin_link_barcode(text, uuid, text, uuid)",
    "admin_stock_summary()",
  ];

  for (const fn of functions) {
    for (const role of ["anon", "authenticated"]) {
      const row = await one(`select has_function_privilege($1, $2, 'execute') as allowed`, [role, `public.${fn}`]);
      assert.equal(row.allowed, false, `${role} must not execute ${fn}`);
    }
    const service = await one(`select has_function_privilege('service_role', $1, 'execute') as allowed`, [`public.${fn}`]);
    assert.equal(service.allowed, true, `service_role must execute ${fn}`);
  }

  for (const table of ["orders", "order_items", "stock_movements", "enquiries", "profiles", "product_barcodes"]) {
    const row = await one(`select has_table_privilege('anon', $1, 'select') as allowed`, [`public.${table}`]);
    assert.equal(row.allowed, false, `anon must not read ${table}`);
  }

  assert.equal((await one(`select has_table_privilege('anon', 'public.products', 'select') as allowed`)).allowed, true);
  assert.equal((await one(`select has_table_privilege('anon', 'public.products', 'update') as allowed`)).allowed, false);

  const rls = await db.query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`);
  assert.deepEqual(rls.rows, [], "every public table has row level security enabled");
});

test("security: a signed-in customer cannot make themselves an admin", async () => {
  const id = "00000000-0000-4000-8000-0000000000c1";
  await db.query("insert into auth.users (id, email) values ($1, 'customer@example.com')", [id]);
  await db.exec(`create or replace function auth.uid() returns uuid language sql stable as $$ select '${id}'::uuid $$; grant usage on schema auth to authenticated; set role authenticated`);
  try {
    await fails("update public.profiles set role = 'admin' where id = $1", [id], /permission denied/);
    await db.query("update public.profiles set full_name = 'Tari' where id = $1", [id]);
  } finally {
    await db.exec("reset role; create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;");
  }
  const profile = await one("select role, full_name from public.profiles where id = $1", [id]);
  assert.deepEqual(profile, { role: "customer", full_name: "Tari" });
});

/* ---------- staff and store sales ---------- */

const STAFF = "00000000-0000-4000-8000-0000000000d1";
const sell = (by, items, request, method = "cash") =>
  one("select (record_store_sale($1, $2::jsonb, $3, $4)).*", [by, JSON.stringify(items), method, request]);
const req = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stockOf = async (slug) => (await one("select stock from products where slug = $1", [slug])).stock;

test("staff: a sale lowers stock, uses database prices, names the seller, and counts once", async () => {
  await db.query("insert into auth.users (id, email) values ($1, 'x@staff.test')", [STAFF]);
  await db.query("insert into staff_members (id, full_name, username, phone, auth_email) values ($1, 'Rudo Moyo', 'rudo', '+263771234567', 'x@staff.test')", [STAFF]);
  const before = await stockOf("worldwide-mascot-tee");
  const items = [{ slug: "worldwide-mascot-tee", size: "M", quantity: 1, price_cents: 1 }, { slug: "worldwide-mascot-tee", size: "L", quantity: 1 }];
  const sale = await sell(STAFF, items, req(1), "ecocash");
  assert.equal(sale.total_cents, 3000);
  assert.equal((await sell(STAFF, items, req(1), "ecocash")).id, sale.id);
  assert.equal(await stockOf("worldwide-mascot-tee"), before - 2);
  const moves = (await db.query("select * from stock_movements where created_by = $1", [STAFF])).rows;
  assert.equal(moves.length, 2);
  assert.ok(moves.every((m) => m.reason === "sold-in-store" && m.stock_before - 1 === m.stock_after));
});

test("staff: overselling, missing sizes, bad payment and hidden items are refused whole", async () => {
  const before = await stockOf("worldwide-mascot-tee");
  const ask = (items, method = "cash") => ["select record_store_sale($1, $2::jsonb, $3, gen_random_uuid())", [STAFF, JSON.stringify(items), method]];
  const ok = { slug: "worldwide-mascot-tee", size: "M", quantity: 1 };
  await fails(...ask([{ ...ok, quantity: 99 }]), /Only \d+ of/);
  await fails(...ask([ok, { slug: "go-crazy-tee", quantity: 1 }]), /Choose a size/);
  await fails(...ask([ok], "iou"), /how the customer paid/);
  await fails(...ask([ok, { slug: "nope", quantity: 1 }]), /no longer for sale/);
  await fails(...ask([{ ...ok, quantity: -1 }]), /quantity between/);
  assert.equal(await stockOf("worldwide-mascot-tee"), before);
});

test("staff: switched-off staff cannot sell; only the owner can cancel, once, and stock returns", async () => {
  const sale = await sell(STAFF, [{ slug: "camo-snapback", quantity: 2 }], req(2));
  const after = await stockOf("camo-snapback");
  await fails("select void_store_sale($1, $2)", [sale.id, STAFF], /Only the owner/);
  await db.query("update profiles set role = 'admin' where id = $1", [ADMIN]);
  await db.query("select void_store_sale($1, $2)", [sale.id, ADMIN]);
  assert.equal(await stockOf("camo-snapback"), after + 2);
  await fails("select void_store_sale($1, $2)", [sale.id, ADMIN], /already cancelled/);
  await db.query("update staff_members set active = false where id = $1", [STAFF]);
  await fails("select record_store_sale($1, '[]'::jsonb, 'cash', gen_random_uuid())", [STAFF], /cannot record sales/);
});

test("staff: eight wrong passwords lock a login, a success clears it", async () => {
  for (let i = 0; i < 7; i++) await db.query("select login_result('staff:a', false)");
  assert.equal((await one("select login_allowed('staff:a') as ok")).ok, true);
  await db.query("select login_result('staff:a', false)");
  assert.equal((await one("select login_allowed('staff:a') as ok")).ok, false);
  await db.query("select login_result('staff:a', true)");
  assert.equal((await one("select login_allowed('staff:a') as ok")).ok, true);
});

test("security: browsers cannot read staff or sales, or call the staff functions", async () => {
  for (const role of ["anon", "authenticated"]) {
    for (const table of ["staff_members", "store_sales", "store_sale_items", "login_attempts"]) {
      assert.equal((await one("select has_table_privilege($1, $2, 'select, insert, update, delete') as ok", [role, `public.${table}`])).ok, false);
    }
    for (const fn of ["record_store_sale(uuid, jsonb, text, uuid)", "void_store_sale(uuid, uuid)", "staff_sales_totals()", "login_allowed(text)", "login_result(text, boolean)", "revenue_report(timestamptz, text)", "seller_totals(uuid, timestamptz)"]) {
      assert.equal((await one("select has_function_privilege($1, $2, 'execute') as ok", [role, `public.${fn}`])).ok, false, `${role} ${fn}`);
    }
  }
});

test("revenue: online and in-store add up, cancelled and unpaid count for nothing, sellers stay apart", async () => {
  const OTHER = "00000000-0000-4000-8000-0000000000d2";
  await db.query("insert into auth.users (id, email) values ($1, 'y@staff.test')", [OTHER]);
  await db.query("insert into staff_members (id, full_name, username, phone, auth_email) values ($1, 'Tari', 'tari', '+263770000009', 'y@staff.test')", [OTHER]);
  await db.query("update staff_members set active = true");
  const from = "2000-01-01";
  const report = async (bucket = "month") => (await one("select revenue_report($1::timestamptz, $2) as r", [from, bucket])).r;
  const mine = async (id) => (await one("select cents::int as cents from seller_totals($1, null)", [id])).cents;
  const before = await report();
  const rudoBefore = await mine(STAFF);

  await sell(OTHER, [{ slug: "camo-snapback", quantity: 1 }], req(10));
  const wrong = await sell(OTHER, [{ slug: "camo-snapback", quantity: 1 }], req(11));
  await db.query("select void_store_sale($1, $2)", [wrong.id, ADMIN]);
  await db.query("insert into orders (order_number, status, subtotal_cents, total_cents) values ('PM-T1', 'paid', 4500, 4500), ('PM-T2', 'pending_payment', 9900, 9900), ('PM-T3', 'cancelled', 9900, 9900)");

  const after = await report();
  assert.equal(after.storeCents - before.storeCents, 500);
  assert.equal(after.onlineCents - before.onlineCents, 4500);
  assert.equal(await mine(OTHER), 500);
  assert.equal(await mine(STAFF), rudoBefore);
  assert.equal(after.sellers.find((s) => s.id === OTHER).cents, 500);
  assert.equal(after.buckets.reduce((n, b) => n + b.onlineCents + b.storeCents, 0), after.onlineCents + after.storeCents);

  const week = (await one("select revenue_report(now() - interval '6 days', 'day') as r")).r;
  assert.equal(week.buckets.length, 7);
  const empty = (await one("select revenue_report(now() + interval '1 hour', 'day') as r")).r;
  assert.deepEqual([empty.onlineCents, empty.storeCents, empty.top, empty.sellers], [0, 0, [], []]);
});
