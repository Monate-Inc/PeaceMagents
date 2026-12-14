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
  assert.equal(files.length, 12);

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
