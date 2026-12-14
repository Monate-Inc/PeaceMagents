/**
 * LOCAL PREVIEW SERVER — no Supabase, Paynow or Vercel account needed.
 *
 *   npm run preview        →  http://localhost:4173
 *   admin sign-in (/admin) →  admin@peacemagents.test / preview
 *   staff sign-in (/staff) →  create one under Admin > Staff
 *   SAMPLE=1 npm run preview  →  starts with a month of invented sales
 *
 * Serves the real storefront and admin files and stands in for the
 * backend with an in-memory copy of the catalogue (read from
 * supabase/migrations/002 and 011). Checkout goes to a
 * pretend Paynow page where you choose "pay" or "cancel".
 *
 * Nothing here is deployed: Vercel only serves /api, and this file
 * lives in /dev. Data resets every time the server restarts.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { normalisePhone, passwordProblem, periodStart } from "../lib/staff-rules.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 4173);
const ADMIN = { email: "admin@peacemagents.test", password: "preview" };
const TOKEN = "preview-admin-token";

/* ---------- seed ---------- */

function parseSeed() {
  const sql = ["002_seed_products.sql", "011_members_only_drop.sql"]
    .map((file) => fs.readFileSync(path.join(ROOT, "supabase/migrations", file), "utf8"))
    .join("\n");
  const rows = [];

  for (const line of sql.split("\n")) {
    if (!line.startsWith("  ('")) continue;
    const values = [];
    let i = line.indexOf("(") + 1;

    while (i < line.length) {
      while (line[i] === " " || line[i] === ",") i++;
      if (line[i] === ")") break;

      if (line[i] === "'") {
        let text = "";
        i++;
        while (i < line.length) {
          if (line[i] === "'" && line[i + 1] === "'") { text += "'"; i += 2; }
          else if (line[i] === "'") { i++; break; }
          else text += line[i++];
        }
        values.push(text);
      } else if (line.startsWith("array[", i)) {
        const end = line.indexOf("]::text[]", i);
        values.push(line.slice(i + 6, end).split(",").map((s) => s.trim().replace(/^'|'$/g, "")));
        i = end + 9;
      } else {
        const end = line.slice(i).search(/[,)]/) + i;
        const raw = line.slice(i, end).trim();
        values.push(raw === "null" ? null : raw === "true" ? true : raw === "false" ? false : Number(raw));
        i = end;
      }
    }

    const [slug, name, description, price_cents, currency, category, sizes, tag, image_url, alt_text, allow_direct_checkout, active, stock, sort_order] = values;
    rows.push({ id: crypto.randomUUID(), slug, name, description, price_cents, currency, category, sizes, tag, image_url, alt_text, allow_direct_checkout, active, stock, reserved_stock: 0, sort_order });
  }

  return rows;
}

const db = {
  products: parseSeed(),
  barcodes: [],
  movements: [],
  orders: [],
  enquiries: [],
  staff: [],
  sales: [],
};

db.products.forEach((p) => {
  if (p.stock > 0) move(p, p.stock, "initial_stock", { silent: true });
});

function move(product, delta, reason, extra = {}) {
  const before = extra.silent ? 0 : product.stock;
  if (!extra.silent) product.stock += delta;
  db.movements.unshift({
    id: crypto.randomUUID(), product_id: product.id, quantity_delta: delta,
    stock_before: before, stock_after: before + delta, reason,
    order_id: extra.orderId || null, barcode: extra.barcode || null, size: extra.size || null,
    created_at: new Date().toISOString(),
  });
}

/* SAMPLE=1 fills the last month with invented sales, so the Revenue page has something to show. */
if (process.env.SAMPLE) {
  const people = [["Demo Seller", "demo", "0770000000"], ["Test Seller Two", "seller2", "0770000002"]].map(([name, username, phone], i) => ({ id: crypto.randomUUID(), name, username, email: null, phone: normalisePhone(phone), password: `demo-pass-${i + 1}`, active: true }));
  db.staff.push(...people);
  const methods = ["cash", "ecocash", "onemoney", "card"];
  for (let day = 29; day >= 0; day--) {
    for (let n = 0; n < (day * 7) % 4 + (day % 6 === 0 ? 2 : 0); n++) {
      const product = db.products[(day * 3 + n * 5) % 14], at = new Date(Date.now() - day * 864e5 - (n + 1) * 18e5).toISOString(), quantity = n % 3 === 2 ? 2 : 1;
      if ((day + n) % 4 === 0) db.orders.unshift({ id: crypto.randomUUID(), order_number: `PM-SAMPLE-${day}${n}`, status: "paid", currency: "USD", total_cents: product.price_cents * quantity, customer_name: "Sample customer", customer_email: "sample@example.com", customer_phone: null, created_at: at, items: [{ product, name: product.name, size: "M", quantity, line_total_cents: product.price_cents * quantity }] });
      else db.sales.unshift({ id: crypto.randomUUID(), requestId: crypto.randomUUID(), number: `S-${crypto.randomBytes(3).toString("hex").toUpperCase()}`, soldBy: people[(day + n) % 2].id, seller: people[(day + n) % 2].name, method: methods[(day + n) % 4], totalCents: product.price_cents * quantity, cancelled: false, createdAt: at, items: [{ name: product.name, size: product.sizes.length > 1 ? "M" : product.sizes[0], quantity, unitPriceCents: product.price_cents, slug: product.slug }] });
    }
  }
}

/* ---------- http helpers ---------- */

// Serve pages with the same security headers production uses (vercel.json),
// so anything the Content-Security-Policy would block shows up here first.
const SECURITY_HEADERS = Object.fromEntries(
  JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"))
    .headers.find((rule) => rule.source === "/(.*)")
    .headers.filter((header) => header.key !== "Strict-Transport-Security")
    .map((header) => [header.key, header.value])
);

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".ico": "image/x-icon", ".json": "application/json", ".svg": "image/svg+xml" };

const send = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
};

const readBody = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });

const isAdmin = (req) => req.headers.authorization === `Bearer ${TOKEN}`;
const BARCODE = /^[A-Za-z0-9._/+%$ -]{4,64}$/;

/* ---------- routes ---------- */

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  const raw = req.method === "GET" ? null : await readBody(req);
  const json = () => { try { return JSON.parse(raw.toString() || "{}"); } catch { return {}; } };

  if (route === "GET /api/config") return send(res, 200, { ok: true, supabaseUrl: `http://${req.headers.host}`, supabaseAnonKey: "preview-anon-key", payments: process.env.PAYMENTS !== "off" });

  if (route === "GET /rest/v1/products") {
    return send(res, 200, db.products.filter((p) => p.active).sort((a, b) => a.sort_order - b.sort_order));
  }

  /* ----- auth ----- */
  if (route === "POST /auth/v1/token") {
    const body = json();
    const ok = url.searchParams.get("grant_type") === "refresh_token"
      ? body.refresh_token === "preview-refresh"
      : body.email === ADMIN.email && body.password === ADMIN.password;
    if (!ok) return send(res, 400, { error_description: "Invalid login credentials" });
    return send(res, 200, { access_token: TOKEN, refresh_token: "preview-refresh", expires_in: 3600, user: { email: ADMIN.email } });
  }
  if (route === "POST /auth/v1/logout") return send(res, 204, {});

  /* ----- storefront ----- */
  if (route === "POST /api/enquiries") {
    const body = json();
    if (body.website) return send(res, 200, { ok: true });
    if (!["whatsapp", "email", "phone"].includes(body.channel)) return send(res, 400, { ok: false, error: "Invalid enquiry channel." });
    const product = db.products.find((p) => p.slug === body.productSlug);
    const name = product?.name || body.productName;
    if (!name) return send(res, 400, { ok: false, error: "Product information is required." });
    db.enquiries.unshift({ id: crypto.randomUUID(), product_name: name, channel: body.channel, customer_name: body.customerName || null, customer_contact: body.customerContact || null, message: body.message || null, status: "open", created_at: new Date().toISOString() });
    return send(res, 200, { ok: true });
  }

  if (route === "POST /api/checkout") {
    const body = json();
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) return send(res, 400, { ok: false, error: "Your cart is empty." });
    if (!body.customerName || !/@/.test(body.customerEmail || "")) return send(res, 400, { ok: false, error: "Customer name and email are required." });

    const wanted = new Map();
    for (const item of items) {
      const product = db.products.find((p) => p.slug === item.slug && p.active);
      if (!product) return send(res, 400, { ok: false, error: "One or more requested products do not exist." });
      if (!product.allow_direct_checkout) return send(res, 400, { ok: false, error: `Product "${product.name}" requires an enquiry.` });
      if (item.size && !product.sizes.includes(item.size)) return send(res, 400, { ok: false, error: `Invalid size "${item.size}" for product "${product.name}".` });
      wanted.set(product, (wanted.get(product) || 0) + Number(item.quantity));
    }
    for (const [product, qty] of wanted) {
      const free = product.stock - product.reserved_stock;
      if (free < qty) return send(res, 400, { ok: false, error: `Insufficient available stock for "${product.name}". Available: ${Math.max(free, 0)}, requested: ${qty}.` });
    }
    for (const [product, qty] of wanted) product.reserved_stock += qty;

    const order = {
      id: crypto.randomUUID(),
      order_number: `PM-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
      status: "pending_payment", currency: "USD",
      customer_name: body.customerName, customer_email: body.customerEmail, customer_phone: body.customerPhone || null,
      created_at: new Date().toISOString(),
      items: items.map((item) => {
        const product = db.products.find((p) => p.slug === item.slug);
        return { product, name: product.name, size: item.size || null, quantity: Number(item.quantity), line_total_cents: product.price_cents * Number(item.quantity) };
      }),
    };
    order.total_cents = order.items.reduce((sum, item) => sum + item.line_total_cents, 0);
    db.orders.unshift(order);
    return send(res, 200, { ok: true, orderId: order.id, orderNumber: order.order_number, totalCents: order.total_cents, currency: "USD", browserUrl: `/dev-paynow?order=${order.order_number}` });
  }

  if (route === "GET /api/order-status") {
    const order = db.orders.find((o) => o.order_number === url.searchParams.get("order"));
    if (!order) return send(res, 404, { ok: false, error: "Order not found." });
    return send(res, 200, { ok: true, orderNumber: order.order_number, status: order.status, paid: order.status === "paid", totalCents: order.total_cents, currency: "USD", items: order.items.map((i) => ({ name: i.name, quantity: i.quantity, size: i.size, lineTotalCents: i.line_total_cents })) });
  }

  if (route === "GET /dev-paynow") {
    const order = db.orders.find((o) => o.order_number === url.searchParams.get("order"));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pretend Paynow</title>
      <body style="font:16px system-ui;max-width:420px;margin:12vh auto;padding:0 20px">
      <h1>Pretend Paynow</h1><p>This page stands in for Paynow in the local preview. No money moves.</p>
      <p><strong>${order ? order.order_number : "Unknown order"}</strong>${order ? ` — $${(order.total_cents / 100).toFixed(2)}` : ""}</p>
      <p><a id="pay" href="/dev-paynow/settle?order=${order?.order_number}&result=paid">Pay</a> &nbsp; <a id="cancel" href="/dev-paynow/settle?order=${order?.order_number}&result=cancelled">Cancel payment</a> &nbsp; <a id="leave" href="/?payment=return&order=${order?.order_number}">Return without paying</a></p>`);
  }

  if (route === "GET /dev-paynow/settle") {
    const order = db.orders.find((o) => o.order_number === url.searchParams.get("order"));
    if (order && order.status === "pending_payment") {
      const paid = url.searchParams.get("result") === "paid";
      for (const item of order.items) {
        item.product.reserved_stock -= item.quantity;
        if (paid) move(item.product, -item.quantity, "sale-paynow", { orderId: order.id });
      }
      order.status = paid ? "paid" : "cancelled";
    }
    res.writeHead(302, { Location: `/?payment=return&order=${order?.order_number}` });
    return res.end();
  }

  /* ----- staff: a simplified stand-in for api/login.js and api/staff ----- */
  if (route === "POST /api/login") {
    const body = json();
    const login = String(body.login || "").trim().toLowerCase();
    const phone = normalisePhone(login);
    if (login === ADMIN.email && body.password === ADMIN.password) return send(res, 200, { ok: true, session: { access_token: TOKEN, refresh_token: "preview-refresh", expires_in: 3600 } });
    const person = db.staff.find((s) => s.username === login || (s.email && s.email === login) || (s.phone && s.phone === phone));
    if (!person || person.password !== body.password) return send(res, 401, { ok: false, error: "That login and password don't match." });
    if (!person.active) return send(res, 403, { ok: false, error: "This staff login is switched off. Speak to the owner." });
    return send(res, 200, { ok: true, session: { access_token: `staff-${person.id}`, refresh_token: "none", expires_in: 36000 } });
  }

  if (url.pathname.startsWith("/api/staff/")) {
    const person = db.staff.find((s) => req.headers.authorization === `Bearer staff-${s.id}`);
    const seller = isAdmin(req) ? { id: "owner", name: "Owner", username: null, role: "admin" } : person && { ...person, role: "staff" };
    if (!seller) return send(res, 401, { ok: false, error: "Sign in first." });
    if (person && !person.active) return send(res, 403, { ok: false, error: "This staff login is switched off. Speak to the owner." });

    if (route === "POST /api/staff/password") {
      const { current, next } = json();
      if (passwordProblem(next)) return send(res, 400, { ok: false, error: passwordProblem(next) });
      if (!person || current !== person.password) return send(res, 400, { ok: false, error: "Your current password isn't right." });
      person.password = next;
      return send(res, 200, { ok: true });
    }
    if (route === "GET /api/staff/sales" && url.searchParams.has("barcode")) {
      const link = db.barcodes.find((b) => b.barcode === url.searchParams.get("barcode"));
      return send(res, 200, { ok: true, slug: db.products.find((p) => p.id === link?.product_id)?.slug || null, size: link?.size || null });
    }
    if (route === "GET /api/staff/sales") {
      const from = periodStart(url.searchParams.get("period") || "today");
      const sales = db.sales.filter((s) => s.soldBy === seller.id && (!from || s.createdAt >= from));
      const counted = sales.filter((s) => !s.cancelled);
      return send(res, 200, { ok: true, me: { name: seller.name, username: seller.username, role: seller.role }, total: { sales: counted.length, cents: counted.reduce((n, s) => n + s.totalCents, 0) }, sales });
    }
    if (route === "POST /api/staff/sales") {
      const body = json();
      const again = db.sales.find((s) => s.requestId === body.requestId);
      if (again) return send(res, 201, { ok: true, number: again.number, totalCents: again.totalCents });
      if (!["cash", "ecocash", "onemoney", "card"].includes(body.method)) return send(res, 400, { ok: false, error: "Choose how the customer paid." });
      const rows = (body.items || []).map((item) => ({ ...item, product: db.products.find((p) => p.slug === item.slug && p.active) }));
      if (!rows.length || rows.some((r) => !r.product)) return send(res, 400, { ok: false, error: "One of these items is no longer for sale." });
      for (const { product } of rows) {
        const free = product.stock - product.reserved_stock;
        if (free < rows.filter((r) => r.product === product).reduce((n, r) => n + r.quantity, 0)) return send(res, 400, { ok: false, error: `Only ${free} of "${product.name}" can be sold right now.` });
      }
      rows.forEach((r) => move(r.product, -r.quantity, "sold-in-store", { size: r.size }));
      const sale = { id: crypto.randomUUID(), requestId: body.requestId, number: `S-${crypto.randomBytes(3).toString("hex").toUpperCase()}`, soldBy: seller.id, seller: seller.name, method: body.method, totalCents: rows.reduce((n, r) => n + r.product.price_cents * r.quantity, 0), cancelled: false, createdAt: new Date().toISOString(), items: rows.map((r) => ({ name: r.product.name, size: r.size, quantity: r.quantity, unitPriceCents: r.product.price_cents, slug: r.slug })) };
      db.sales.unshift(sale);
      return send(res, 201, { ok: true, number: sale.number, totalCents: sale.totalCents });
    }
  }

  /* ----- admin ----- */
  if (url.pathname.startsWith("/api/admin/")) {
    if (!req.headers.authorization) return send(res, 401, { ok: false, error: "Authentication required." });
    if (!isAdmin(req)) return send(res, 401, { ok: false, error: "Invalid or expired authentication session." });
  }

  if (route === "GET /api/admin/revenue") {
    const period = url.searchParams.get("period") || "7", from = periodStart(period), seller = url.searchParams.get("seller");
    const local = (iso) => new Date(Date.parse(iso) + 2 * 36e5).toISOString().slice(0, from ? 10 : 7);
    const inPeriod = (iso) => !from || iso >= from;
    const online = db.orders.filter((o) => o.status === "paid" && inPeriod(o.created_at)).map((o) => ({ at: o.created_at, cents: o.total_cents, online: true, items: o.items.map((i) => ({ name: i.name, quantity: i.quantity, cents: i.line_total_cents })) }));
    const store = db.sales.filter((s) => !s.cancelled && inPeriod(s.createdAt)).map((s) => ({ at: s.createdAt, cents: s.totalCents, soldBy: s.soldBy, items: s.items.map((i) => ({ name: i.name, quantity: i.quantity, cents: i.quantity * i.unitPriceCents })) }));
    const all = [...online, ...store], sum = (rows) => rows.reduce((n, r) => n + r.cents, 0);
    const days = { today: 1, 7: 7, 30: 30 }[period];
    const keys = days ? Array.from({ length: days }, (_, i) => local(new Date(Date.now() - (days - 1 - i) * 864e5).toISOString())) : [local(new Date().toISOString())];
    const top = new Map();
    all.flatMap((r) => r.items).forEach((i) => { const t = top.get(i.name) || { name: i.name, units: 0, cents: 0 }; t.units += i.quantity; t.cents += i.cents; top.set(i.name, t); });
    const people = [...db.staff.map((s) => [s.id, s.name]), ...(db.sales.some((s) => s.soldBy === "owner") ? [["owner", "Owner"]] : [])];
    return send(res, 200, {
      ok: true, onlineCents: sum(online), onlineSales: online.length, storeCents: sum(store), storeSales: store.length,
      buckets: keys.map((k) => ({ date: k.length === 7 ? `${k}-01` : k, onlineCents: sum(online.filter((r) => local(r.at) === k)), storeCents: sum(store.filter((r) => local(r.at) === k)) })),
      sellers: people.map(([id, name]) => { const mine = store.filter((r) => r.soldBy === id); return { id, name, sales: mine.length, cents: sum(mine) }; }),
      top: [...top.values()].sort((a, b) => b.units - a.units).slice(0, 5),
      sales: db.sales.filter((s) => inPeriod(s.createdAt) && (!seller || s.soldBy === seller)),
    });
  }
  if (route === "GET /api/admin/staff") {
    return send(res, 200, { ok: true, staff: db.staff.map(({ password, ...s }) => {
      const mine = db.sales.filter((sale) => sale.soldBy === s.id && !sale.cancelled);
      const cents = mine.reduce((n, sale) => n + sale.totalCents, 0);
      return { ...s, salesToday: mine.length, centsToday: cents, salesAll: mine.length, centsAll: cents };
    }) });
  }
  if (route === "POST /api/admin/staff") {
    const b = json();
    const person = { id: crypto.randomUUID(), name: String(b.name || "").trim(), username: String(b.username || "").trim().toLowerCase(), email: String(b.email || "").trim().toLowerCase() || null, phone: normalisePhone(b.phone), password: b.password, active: true };
    const error = person.name.length < 2 ? "Enter their full name." : !/^[a-z0-9][a-z0-9._-]{2,23}$/.test(person.username) ? "Username: 3 to 24 letters or numbers, no spaces." : b.phone && !person.phone ? "Enter the phone number like 0771234567 or +263771234567." : !person.email && !person.phone ? "Enter an email or a phone number." : passwordProblem(b.password) || (db.staff.some((s) => s.username === person.username) ? "Another staff member already uses that username." : "");
    if (error) return send(res, 400, { ok: false, error });
    db.staff.push(person);
    return send(res, 201, { ok: true });
  }
  if (route === "PATCH /api/admin/staff") {
    const b = json();
    if (b.action === "cancel-sale") {
      const sale = db.sales.find((s) => s.id === b.saleId && !s.cancelled);
      if (!sale) return send(res, 400, { ok: false, error: "This sale was already cancelled." });
      sale.cancelled = true;
      sale.items.forEach((i) => move(db.products.find((p) => p.slug === i.slug), i.quantity, "sale-cancelled", { size: i.size }));
      return send(res, 200, { ok: true });
    }
    const person = db.staff.find((s) => s.id === b.id);
    if (!person) return send(res, 404, { ok: false, error: "Staff member not found." });
    if (b.action === "reset-password") {
      if (passwordProblem(b.password)) return send(res, 400, { ok: false, error: passwordProblem(b.password) });
      person.password = b.password;
    } else person.active = b.action === "switch-on";
    return send(res, 200, { ok: true });
  }

  if (route === "GET /api/admin/session") return send(res, 200, { ok: true, user: { email: ADMIN.email, role: "admin" } });

  if (route === "GET /api/admin/products") {
    if (url.searchParams.has("barcode")) {
      const code = url.searchParams.get("barcode").trim();
      if (!BARCODE.test(code)) return send(res, 400, { ok: false, error: "That does not look like a barcode." });
      const link = db.barcodes.find((b) => b.barcode === code);
      const product = link && db.products.find((p) => p.id === link.product_id);
      return send(res, 200, { ok: true, barcode: code, found: Boolean(product), size: link?.size || null, product: product || null });
    }
    return send(res, 200, { ok: true, products: db.products.map((p) => ({ ...p, barcodes: db.barcodes.filter((b) => b.product_id === p.id).map(({ barcode, size }) => ({ barcode, size })) })) });
  }

  if (route === "POST /api/admin/products") {
    const body = json();

    if (body.action === "link-barcode") {
      const product = db.products.find((p) => p.id === body.productId);
      if (!product || !BARCODE.test(body.barcode || "")) return send(res, 400, { ok: false, error: "A barcode and a product are required." });
      const existing = db.barcodes.find((b) => b.barcode === body.barcode);
      if (existing && existing.product_id !== product.id) return send(res, 400, { ok: false, error: "This barcode is already linked to another product." });
      if (existing) existing.size = body.size || null;
      else db.barcodes.push({ barcode: body.barcode, product_id: product.id, size: body.size || null });
      return send(res, 200, { ok: true });
    }
    if (body.action === "unlink-barcode") {
      db.barcodes = db.barcodes.filter((b) => b.barcode !== body.barcode);
      return send(res, 200, { ok: true });
    }

    if (!body.name) return send(res, 400, { ok: false, error: "Product name is required." });
    if (!Number.isInteger(body.priceCents) || body.priceCents < 0) return send(res, 400, { ok: false, error: "A valid non-negative price is required." });
    if (!Number.isInteger(body.stock) || body.stock < 0) return send(res, 400, { ok: false, error: "A valid non-negative stock quantity is required." });
    if (body.barcode && db.barcodes.some((b) => b.barcode === body.barcode)) return send(res, 409, { ok: false, error: "This barcode is already linked to a product." });

    let slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    while (db.products.some((p) => p.slug === slug)) slug += "-2";
    const product = { id: crypto.randomUUID(), slug, name: body.name, description: body.description || null, price_cents: body.priceCents, currency: "USD", category: body.category || null, sizes: body.sizes?.length ? body.sizes : ["One size"], tag: body.tag || null, image_url: body.image || null, alt_text: body.name, allow_direct_checkout: body.allowDirectCheckout !== false, active: true, stock: 0, reserved_stock: 0, sort_order: 0 };
    db.products.push(product);
    if (body.stock > 0) move(product, body.stock, "initial_stock");
    if (body.barcode) db.barcodes.push({ barcode: body.barcode, product_id: product.id, size: body.barcodeSize || null });
    return send(res, 201, { ok: true, product, warning: null });
  }

  if (route === "PATCH /api/admin/products") {
    const body = json();
    const product = db.products.find((p) => p.id === body.id);
    if (!product) return send(res, 404, { ok: false, error: "Product not found." });
    if (body.name !== undefined) product.name = body.name;
    if (body.priceCents !== undefined) product.price_cents = body.priceCents;
    if (body.category !== undefined) product.category = body.category;
    if (body.tag !== undefined) product.tag = body.tag;
    if (body.sizes !== undefined) product.sizes = body.sizes;
    if (body.image !== undefined) product.image_url = body.image || null;
    if (body.description !== undefined) product.description = body.description;
    if (body.allowDirectCheckout !== undefined) product.allow_direct_checkout = body.allowDirectCheckout;
    if (body.active !== undefined) product.active = body.active;
    return send(res, 200, { ok: true, product });
  }

  if (route === "GET /api/admin/inventory") {
    const totals = new Map();
    for (const m of db.movements) {
      const t = totals.get(m.product_id) || { productId: m.product_id, unitsIn: 0, unitsOut: 0, unitsSoldOnline: 0, lastMovementAt: m.created_at };
      if (m.quantity_delta > 0) t.unitsIn += m.quantity_delta;
      else { t.unitsOut -= m.quantity_delta; if (m.order_id) t.unitsSoldOnline -= m.quantity_delta; }
      totals.set(m.product_id, t);
    }
    return send(res, 200, {
      ok: true,
      movements: db.movements.slice(0, 200).map((m) => ({ id: m.id, productId: m.product_id, productName: db.products.find((p) => p.id === m.product_id)?.name || "Deleted product", delta: m.quantity_delta, stockBefore: m.stock_before, stockAfter: m.stock_after, reason: m.reason, online: Boolean(m.order_id), barcode: m.barcode, size: m.size, createdAt: m.created_at })),
      summary: [...totals.values()],
    });
  }

  if (route === "POST /api/admin/inventory") {
    const body = json();
    const link = body.barcode ? db.barcodes.find((b) => b.barcode === body.barcode) : null;
    if (body.barcode && !link) return send(res, 400, { ok: false, error: `No product is linked to barcode ${body.barcode}.` });
    const product = db.products.find((p) => p.id === (link ? link.product_id : body.productId));
    if (!product) return send(res, 400, { ok: false, error: "Product not found." });
    if (!Number.isInteger(body.quantity) || body.quantity === 0) return send(res, 400, { ok: false, error: "Quantity must be a whole number other than zero." });
    if (!body.reason) return send(res, 400, { ok: false, error: "Choose a reason for this stock change." });
    const next = product.stock + body.quantity;
    if (next < 0) return send(res, 400, { ok: false, error: `Only ${product.stock} in stock for "${product.name}". Cannot take out ${-body.quantity}.` });
    if (next < product.reserved_stock) return send(res, 400, { ok: false, error: `${product.reserved_stock} of "${product.name}" are reserved by online orders that are still being paid for. Only ${product.stock - product.reserved_stock} can be taken out right now.` });
    move(product, body.quantity, body.reason, { barcode: link?.barcode, size: link?.size });
    return send(res, 200, { ok: true, product });
  }

  if (route === "GET /api/admin/orders") {
    return send(res, 200, { ok: true, orders: db.orders.map((o) => ({ id: o.id, order_number: o.order_number, status: o.status, total_cents: o.total_cents, customer_name: o.customer_name, customer_email: o.customer_email, customer_phone: o.customer_phone, created_at: o.created_at, item_count: o.items.reduce((s, i) => s + i.quantity, 0), items: o.items.map((i) => ({ name: i.name, size: i.size, quantity: i.quantity })), needs_review: false })) });
  }

  if (route === "GET /api/admin/enquiries") return send(res, 200, { ok: true, enquiries: db.enquiries });

  if (route === "PATCH /api/admin/enquiries") {
    const body = json();
    const enquiry = db.enquiries.find((e) => e.id === body.id);
    if (!enquiry) return send(res, 404, { ok: false, error: "Enquiry not found." });
    enquiry.status = body.status;
    return send(res, 200, { ok: true, enquiry });
  }

  if (route === "POST /api/admin/upload-image") {
    return send(res, 200, { ok: true, url: "assets/shop/orbit-logo-tee-bone.jpg" });
  }

  return send(res, 404, { ok: false, error: "Not found." });
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);

    try {
      if (/^\/(api|rest|auth|dev-paynow)(\/|$)/.test(url.pathname)) return await api(req, res, url);

      let file = decodeURIComponent(url.pathname);
      if (file === "/") file = "/index.html";
      if (file === "/admin") file = "/admin.html";
      if (file === "/staff") file = "/staff.html";
      const full = path.join(ROOT, file);

      if (!full.startsWith(ROOT) || /\/(node_modules|supabase|api|lib|dev|\.git)\//.test(full) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        return res.end("Not found");
      }

      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": TYPES[path.extname(full)] || "application/octet-stream", "Cache-Control": "no-store" });
      fs.createReadStream(full).pipe(res);
    } catch (error) {
      console.error(error);
      send(res, 500, { ok: false, error: "Preview server error." });
    }
  })
  .listen(PORT, () => console.log(`PeaceMagents preview: http://localhost:${PORT}  (admin: ${ADMIN.email} / ${ADMIN.password})`));
