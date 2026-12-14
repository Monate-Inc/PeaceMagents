/**
 * DATA STORE
 * ============================================================
 * Products are read live from Supabase over its REST API with the
 * public anon key (row-level security limits that key to active
 * products). Checkout, order status and enquiries go through our
 * own /api endpoints. The bag lives in localStorage: it is
 * pre-checkout state, not the order of record.
 *
 * main.js never touches localStorage or the network directly.
 */

const CART_KEY = "pm_cart_v2";
const PENDING_ORDER_KEY = "pm_pending_order";

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  let data = null;

  try {
    data = await response.json();
  } catch {
    data = null;
  }

  return { response, data };
}

/* ============================================================
   PRODUCTS
============================================================ */

let configPromise = null;
let productsCache = [];

function loadConfig() {
  if (!configPromise) {
    configPromise = requestJson("/api/config").then(({ response, data }) => {
      if (!response.ok || !data?.ok) {
        configPromise = null;
        throw new Error(data?.error || "Unable to load shop configuration.");
      }
      return data;
    });
  }

  return configPromise;
}

/* Only same-site asset paths and https URLs are ever used as image sources. */
function safeImage(url) {
  const value = String(url || "").trim();
  if (/^https:\/\//i.test(value)) return value;
  if (/^[a-z0-9][a-z0-9/_.-]*\.(jpe?g|png|webp|avif)$/i.test(value)) return value;
  return "";
}

function mapProductRow(row) {
  return {
    id: row.slug,
    slug: row.slug,
    name: row.name,
    description: row.description || "",
    price: row.price_cents / 100,
    priceCents: row.price_cents,
    currency: row.currency || "USD",
    category: row.category || "",
    sizes: Array.isArray(row.sizes) && row.sizes.length ? row.sizes : ["One size"],
    tag: row.tag || "",
    image: safeImage(row.image_url),
    alt: row.alt_text || row.name,
    allowDirectCheckout: row.allow_direct_checkout !== false,
    // Available stock, not gross stock: what the checkout will actually
    // allow (stock minus units held by other shoppers' pending payments).
    stock: Math.max((row.stock ?? 0) - (row.reserved_stock ?? 0), 0),
  };
}

export async function loadProducts() {
  const config = await loadConfig();
  const columns =
    "slug,name,description,price_cents,currency,category,sizes,tag,image_url,alt_text,allow_direct_checkout,stock,reserved_stock,sort_order";

  const { response, data } = await requestJson(
    `${config.supabaseUrl}/rest/v1/products?select=${columns}&active=eq.true&order=sort_order.asc,name.asc`,
    {
      headers: {
        apikey: config.supabaseAnonKey,
        Authorization: `Bearer ${config.supabaseAnonKey}`,
      },
    }
  );

  if (!response.ok || !Array.isArray(data)) {
    throw new Error(data?.message || "Unable to load products.");
  }

  productsCache = data.map(mapProductRow);
  return productsCache;
}

/* False while the shop has no Paynow keys: orders then go by WhatsApp. */
export async function paymentsEnabled() {
  return (await loadConfig()).payments === true;
}

export function getProducts() {
  return productsCache;
}

export function getProduct(id) {
  return productsCache.find((product) => product.id === id) || null;
}

/* ============================================================
   SAVED — product slugs the shopper tapped the heart on
============================================================ */

const SAVED_KEY = "pm_saved";

export function getSaved() {
  const saved = read(SAVED_KEY, []);
  return Array.isArray(saved) ? saved.filter((slug) => typeof slug === "string") : [];
}

export function toggleSaved(slug) {
  const saved = getSaved();
  const isSaved = saved.includes(slug);
  write(SAVED_KEY, isSaved ? saved.filter((item) => item !== slug) : [...saved, slug]);
  return !isSaved;
}

/* ============================================================
   BAG — lines of { slug, size, qty }
============================================================ */

export function getCart() {
  const lines = read(CART_KEY, []);
  if (!Array.isArray(lines)) return [];

  return lines.filter(
    (line) =>
      line &&
      typeof line.slug === "string" &&
      Number.isInteger(line.qty) &&
      line.qty > 0
  );
}

function saveCart(lines) {
  write(CART_KEY, lines);
}

function sameLine(line, slug, size) {
  return line.slug === slug && (line.size || null) === (size || null);
}

/** Units of one product in the bag across every size (stock is per product). */
export function cartQtyForProduct(slug) {
  return getCart()
    .filter((line) => line.slug === slug)
    .reduce((sum, line) => sum + line.qty, 0);
}

/**
 * Adds to the bag without exceeding available stock.
 * @returns { ok, added, error? }
 */
export function addToCart(slug, size, qty = 1) {
  const product = getProduct(slug);
  if (!product) return { ok: false, added: 0, error: "That product is no longer available." };

  const room = product.stock - cartQtyForProduct(slug);
  const added = Math.min(qty, room);

  if (added <= 0) {
    return {
      ok: false,
      added: 0,
      error:
        product.stock <= 0
          ? `${product.name} is sold out.`
          : `Only ${product.stock} of ${product.name} available, and they're already in your bag.`,
    };
  }

  const lines = getCart();
  const existing = lines.find((line) => sameLine(line, slug, size));

  if (existing) existing.qty += added;
  else lines.push({ slug, size: size || null, qty: added });

  saveCart(lines);
  return { ok: true, added };
}

export function setCartQty(slug, size, qty) {
  let lines = getCart();

  if (qty <= 0) {
    lines = lines.filter((line) => !sameLine(line, slug, size));
  } else {
    const line = lines.find((item) => sameLine(item, slug, size));
    if (line) line.qty = qty;
  }

  saveCart(lines);
  return lines;
}

export function clearCart() {
  saveCart([]);
}

export function cartItemCount() {
  return getCart().reduce((sum, line) => sum + line.qty, 0);
}

/** Drops lines whose product has gone and trims quantities to live stock. */
export function reconcileCart() {
  const lines = getCart();
  const used = new Map();
  const kept = [];
  let changed = false;

  for (const line of lines) {
    const product = getProduct(line.slug);

    if (!product || !product.allowDirectCheckout) {
      changed = true;
      continue;
    }

    const room = product.stock - (used.get(line.slug) || 0);
    const qty = Math.min(line.qty, room);

    if (qty !== line.qty) changed = true;
    if (qty <= 0) continue;

    used.set(line.slug, (used.get(line.slug) || 0) + qty);
    kept.push({ ...line, qty });
  }

  if (changed) saveCart(kept);
  return changed;
}

/* ============================================================
   CHECKOUT — real Paynow flow via /api/checkout
============================================================ */

/**
 * Creates a pending order and a Paynow transaction on the server and
 * returns the Paynow URL to send the shopper to. The bag is kept
 * until the payment is confirmed, so a cancelled payment loses nothing.
 */
export async function checkout({ customerName, customerEmail, customerPhone }) {
  const items = getCart().map((line) => ({
    slug: line.slug,
    quantity: line.qty,
    size: line.size,
  }));

  if (!items.length) {
    return { ok: false, error: "Your bag is empty." };
  }

  try {
    const { response, data } = await requestJson("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, customerName, customerEmail, customerPhone }),
    });

    if (!response.ok || !data?.ok || !data.browserUrl) {
      return { ok: false, error: data?.error || "Checkout could not be started. Nothing has been charged." };
    }

    write(PENDING_ORDER_KEY, data.orderNumber);
    return { ok: true, browserUrl: data.browserUrl, orderNumber: data.orderNumber };
  } catch (error) {
    console.error("Checkout request failed:", error);
    return { ok: false, error: "Couldn't reach checkout. Check your connection and try again. Nothing has been charged." };
  }
}

export function getPendingOrder() {
  const value = read(PENDING_ORDER_KEY, null);
  return typeof value === "string" ? value : null;
}

export function clearPendingOrder() {
  write(PENDING_ORDER_KEY, null);
}

/** Asks the server (which asks Paynow) whether an order has been paid. */
export async function fetchOrderStatus(orderNumber) {
  try {
    const { response, data } = await requestJson(
      `/api/order-status?order=${encodeURIComponent(orderNumber)}`,
      { cache: "no-store" }
    );

    if (!response.ok || !data?.ok) {
      return { ok: false, notFound: response.status === 404, error: data?.error || "Unable to check the order." };
    }

    return data;
  } catch {
    return { ok: false, error: "Couldn't reach the shop to check your order." };
  }
}

/* ============================================================
   ENQUIRIES — logged server-side via /api/enquiries
============================================================ */

export async function recordEnquiry({ productId, productName, channel, customerName, customerContact, message, website }) {
  try {
    const { response, data } = await requestJson("/api/enquiries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        productSlug: productId || "",
        productName,
        channel: channel === "call" ? "phone" : channel,
        customerName,
        customerContact,
        message,
        website,
      }),
      keepalive: true,
    });

    if (!response.ok || !data?.ok) {
      return { ok: false, error: data?.error || "Could not send the enquiry." };
    }

    return data;
  } catch {
    return { ok: false, error: "Could not send the enquiry. Check your connection." };
  }
}
