/**
 * Runs the same /api handlers on Cloudflare Workers that Vercel runs.
 *
 * The handlers are written as (req, res) functions. This file turns a
 * Worker request into that shape and their answer back into a Response.
 * Pages, styles and photographs are static assets and never reach here.
 *
 * Handlers are imported on first use, so a missing secret breaks only
 * the calls that need it and never stops a deployment.
 */

const ROUTES = {
  "/api/config": () => import("../api/config.js"),
  "/api/checkout": () => import("../api/checkout.js"),
  "/api/enquiries": () => import("../api/enquiries.js"),
  "/api/order-status": () => import("../api/order-status.js"),
  "/api/paynow/callback": () => import("../api/paynow/callback.js"),
  "/api/paynow/reconcile": () => import("../api/paynow/reconcile.js"),
  "/api/login": () => import("../api/login.js"),
  "/api/staff/sales": () => import("../api/staff/sales.js"),
  "/api/staff/password": () => import("../api/staff/password.js"),
  "/api/admin/staff": () => import("../api/admin/staff.js"),
  "/api/admin/revenue": () => import("../api/admin/revenue.js"),
  "/api/admin/session": () => import("../api/admin/session.js"),
  "/api/admin/products": () => import("../api/admin/products.js"),
  "/api/admin/inventory": () => import("../api/admin/inventory.js"),
  "/api/admin/orders": () => import("../api/admin/orders.js"),
  "/api/admin/enquiries": () => import("../api/admin/enquiries.js"),
  "/api/admin/upload-image": () => import("../api/admin/upload-image.js"),
};

const MAX_BODY = 6 * 1024 * 1024; // images are limited to 5 MB by the handler

const API_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
};

function reply(status, data, headers = new Headers()) {
  for (const [name, value] of Object.entries(API_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers });
}

async function buildRequest(request, url) {
  const raw = ["GET", "HEAD"].includes(request.method)
    ? new Uint8Array()
    : new Uint8Array(await request.arrayBuffer());

  if (raw.length > MAX_BODY) return { error: reply(413, { ok: false, error: "That upload is too large." }) };

  const type = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  let body;

  if (type === "application/json" && raw.length) {
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return { error: reply(400, { ok: false, error: "Invalid JSON." }) };
    }
  } else if (type === "application/x-www-form-urlencoded" || type === "text/plain") {
    // Left as text: Paynow signs its fields in the order they were sent.
    body = new TextDecoder().decode(raw);
  }

  return {
    req: {
      method: request.method,
      url: url.pathname + url.search,
      headers: { ...Object.fromEntries(request.headers), host: url.host, "x-forwarded-proto": url.protocol.slice(0, -1) },
      query: Object.fromEntries(url.searchParams),
      body,
      async *[Symbol.asyncIterator]() {
        if (raw.length) yield raw;
      },
    },
  };
}

function buildResponse() {
  const headers = new Headers();
  let status = 200;
  let finished = null;

  const res = {
    setHeader(name, value) {
      headers.set(name, String(value));
      return res;
    },
    status(code) {
      status = code;
      return res;
    },
    json(data) {
      finished = reply(status, data, headers);
      return res;
    },
    send(text) {
      for (const [name, value] of Object.entries(API_HEADERS)) if (!headers.has(name)) headers.set(name, value);
      finished = new Response(text ?? null, { status, headers });
      return res;
    },
    end(text) {
      return res.send(text);
    },
  };

  return { res, result: () => finished };
}

export async function handleApi(request, routes = ROUTES) {
  const url = new URL(request.url);
  const load = Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : null;
  if (!load) return reply(404, { ok: false, error: "Not found." });

  try {
    const { req, error } = await buildRequest(request, url);
    if (error) return error;

    const { res, result } = buildResponse();
    const { default: handler } = await load();
    await handler(req, res);
    return result() || reply(500, { ok: false, error: "No response." });
  } catch (error) {
    console.error("api_failed", url.pathname, error);
    return reply(500, { ok: false, error: "Something went wrong. Please try again." });
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) return handleApi(request);
    return env.ASSETS.fetch(request);
  },

  /* Settles payments whose callback was missed and frees abandoned stock. */
  async scheduled(_event, env) {
    if (!env.CRON_SECRET) {
      console.warn("reconcile_skipped: CRON_SECRET is not set");
      return;
    }
    const response = await handleApi(
      new Request("https://internal/api/paynow/reconcile", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
      })
    );
    if (!response.ok) throw new Error(`Reconcile failed: ${response.status} ${await response.text()}`);
  },
};
