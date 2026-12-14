import * as auth from "./admin-auth.js";
import { startCamera, readFromPhoto } from "./scanner.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const LOW_STOCK_THRESHOLD = 3;

const gate = $("[data-admin-gate]");
const dashboard = $("[data-admin-dashboard]");
const loading = $("[data-admin-loading]");

let products = [];
let summary = new Map();
let movements = [];
let orders = [];
let editingProductId = null;

/* ============================================================
   HELPERS
============================================================ */
function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

const usd = (cents) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(cents || 0) / 100);

const when = (iso) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function setStatus(selector, message, type = "") {
  const element = $(selector);
  if (!element) return;
  element.textContent = message;
  element.className = `form-status${type ? ` form-status--${type}` : ""}`;
}

const toastEl = $("[data-toast]");
let toastTimer = 0;

function toast(message) {
  toastEl.innerHTML = `<span>${esc(message)}</span>`;
  toastEl.classList.add("is-on");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("is-on"), 3800);
}

function safeImage(url) {
  const value = String(url || "").trim();
  return /^https:\/\//i.test(value) || /^[a-z0-9][a-z0-9/_.-]*\.(jpe?g|png|webp|avif)$/i.test(value) ? value : "";
}

const REASON_LABELS = {
  initial_stock: "Starting stock",
  restock: "New delivery",
  "scan-in": "New delivery (scanned)",
  returned: "Customer return",
  stocktake: "Stocktake correction",
  adjustment: "Manual correction",
  "sold-in-store": "Sold in store",
  "sale-cancelled": "Sale cancelled",
  damaged: "Damaged or lost",
  gifted: "Gift or sample",
  "sale-paynow": "Sold online (Paynow)",
};

const IN_REASONS = ["scan-in", "returned", "stocktake"];
const OUT_REASONS = ["sold-in-store", "damaged", "gifted", "stocktake"];

/* ============================================================
   API
============================================================ */
async function api(path, options = {}) {
  const token = await auth.getAccessToken();

  if (!token) {
    showGate("Your session has ended. Sign in again.");
    throw new Error("Your session has ended. Sign in again.");
  }

  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${token}`);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");

  const response = await fetch(path, { ...options, headers });
  let body = null;

  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (response.status === 401 || response.status === 403) {
    auth.forgetSession();
    showGate(body?.error || "Sign in again.");
  }

  if (!response.ok) {
    throw new Error(body?.error || `Request failed (${response.status}).`);
  }

  return body;
}

/* ============================================================
   SIGN IN / OUT
============================================================ */
function showGate(message = "") {
  stopCamera();
  loading.hidden = true;
  dashboard.hidden = true;
  gate.hidden = false;
  setStatus("[data-login-status]", message, message ? "error" : "");
}

function showDashboard() {
  loading.hidden = true;
  gate.hidden = true;
  dashboard.hidden = false;
  $("[data-admin-user]").textContent = auth.currentEmail() ? `Signed in as ${auth.currentEmail()}` : "";
}

async function start() {
  try {
    await auth.initAuth();
  } catch (error) {
    showGate(error.message);
    return;
  }

  if (!(await auth.getAccessToken())) {
    showGate();
    return;
  }

  try {
    await api("/api/admin/session");
    showDashboard();
    await loadEverything();
  } catch (error) {
    if (!gate.hidden) return;
    showDashboard();
    toast(error.message);
  }
}

$("[data-login-form]")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;

  if (!email || !password) {
    setStatus("[data-login-status]", "Enter your email and password.", "error");
    return;
  }

  setStatus("[data-login-status]", "Signing in…");

  try {
    await auth.signIn(email, password);
    await api("/api/admin/session"); // must also be an admin, checked server-side
    form.reset();
    setStatus("[data-login-status]", "");
    showDashboard();
    await loadEverything();
  } catch (error) {
    await auth.signOut();
    showGate(
      /admin access/i.test(error.message)
        ? "This account isn't a PeaceMagents admin."
        : error.message || "Unable to sign in."
    );
  }
});

$("[data-admin-signout]")?.addEventListener("click", async () => {
  const done = auth.signOut(); // the local session is cleared at once
  showGate();
  await done;
});

/* ============================================================
   THEME + TABS
============================================================ */
const themeToggle = $("[data-theme-toggle]");

function reflectTheme() {
  themeToggle?.setAttribute("aria-pressed", String(document.documentElement.dataset.theme === "dark"));
}

themeToggle?.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("peacemagents-theme", next);
  } catch {
    /* not persisted */
  }
  reflectTheme();
});

reflectTheme();

const tabs = $$("[data-admin-tab]");

function showTab(name) {
  tabs.forEach((tab) => {
    const on = tab.dataset.adminTab === name;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
  });
  $$("[data-admin-panel]").forEach((panel) => (panel.hidden = panel.dataset.adminPanel !== name));
  if (name !== "scan") stopCamera();
  if (name === "staff") renderStaff().catch(() => {});
  if (name === "revenue") renderRevenue().catch(() => {});
}

tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => showTab(tab.dataset.adminTab));
  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const next = tabs[(index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next.focus();
    showTab(next.dataset.adminTab);
  });
});

/* ============================================================
   DATA
============================================================ */
async function loadProducts() {
  const result = await api("/api/admin/products");
  products = Array.isArray(result.products) ? result.products : [];
}

async function loadLedger() {
  const result = await api("/api/admin/inventory");
  movements = result.movements || [];
  summary = new Map((result.summary || []).map((row) => [row.productId, row]));
}

async function refreshStock() {
  await Promise.all([loadProducts(), loadLedger()]);
  renderStats();
  renderInventory();
  renderLedger();
}

async function loadEverything() {
  const results = await Promise.allSettled([refreshStock(), renderOrders(), renderEnquiries(), renderStaff(), renderRevenue()]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) toast(failed.reason?.message || "Some data couldn't be loaded.");
}

/* ============================================================
   STATS — how much is in, how much is out
============================================================ */
function renderStats() {
  const active = products;
  const onHand = active.reduce((sum, p) => sum + Number(p.stock || 0), 0);
  const reserved = active.reduce((sum, p) => sum + Number(p.reserved_stock || 0), 0);
  const out = [...summary.values()].reduce((sum, row) => sum + row.unitsOut, 0);
  const online = [...summary.values()].reduce((sum, row) => sum + row.unitsSoldOnline, 0);
  const low = active.filter((p) => p.active && Number(p.stock || 0) <= LOW_STOCK_THRESHOLD).length;

  $('[data-stat="onhand"]').textContent = String(onHand);
  $('[data-stat="reserved"]').textContent = String(reserved);
  $('[data-stat="out"]').textContent = String(out);
  $('[data-stat="out-note"]').textContent = `${online} sold online, ${out - online} other`;
  $('[data-stat="low"]').textContent = String(low);
}

/* ============================================================
   STOCK TABLE
============================================================ */
let inventorySearch = "";

function stockPill(product) {
  const stock = Number(product.stock || 0);
  if (stock === 0) return `<span class="pill pill--out">Sold out</span>`;
  if (stock <= LOW_STOCK_THRESHOLD) return `<span class="pill pill--low">${stock}</span>`;
  return `<span class="pill pill--ok">${stock}</span>`;
}

function renderInventory() {
  const tbody = $("[data-inventory-body]");
  if (!tbody) return;

  const visible = products.filter((p) =>
    `${p.name} ${p.category || ""} ${(p.barcodes || []).map((b) => b.barcode).join(" ")}`
      .toLowerCase()
      .includes(inventorySearch)
  );

  if (!visible.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted">${
      products.length ? "No product matches that." : "No products yet. Scan a barcode or add a product to begin."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = visible
    .map((product) => {
      const totals = summary.get(product.id) || { unitsIn: 0, unitsOut: 0 };
      const image = safeImage(product.image_url);
      const codes = (product.barcodes || []).length;

      return `
      <tr data-product-row="${esc(product.id)}">
        <td data-label="Product">
          <div class="cell-product">
            <span class="thumb">${image ? `<img src="${esc(image)}" alt="" loading="lazy" />` : ""}</span>
            <span>
              <strong>${esc(product.name)}</strong>
              <small>${esc(product.category || "No category")}, ${codes ? `${codes} barcode${codes === 1 ? "" : "s"}` : "no barcode"}${
        product.active ? "" : `, <em>hidden from shop</em>`
      }</small>
            </span>
          </div>
        </td>
        <td class="num" data-label="Price">${usd(product.price_cents)}</td>
        <td class="num" data-label="In stock">${stockPill(product)}</td>
        <td class="num" data-label="Held">${Number(product.reserved_stock || 0)}</td>
        <td class="num" data-label="Came in">${totals.unitsIn}</td>
        <td class="num" data-label="Went out">${totals.unitsOut}</td>
        <td data-label="Actions">
          <div class="row-actions">
            <button type="button" data-adjust="-1" aria-label="Take one ${esc(product.name)} out of stock">−1</button>
            <button type="button" data-adjust="1" aria-label="Add one ${esc(product.name)} to stock">+1</button>
            <button type="button" data-edit>Edit</button>
            <button type="button" data-publish>${product.active ? "Hide" : "Show"}</button>
          </div>
        </td>
      </tr>`;
    })
    .join("");
}

$("[data-inventory-search]")?.addEventListener("input", (event) => {
  inventorySearch = event.target.value.trim().toLowerCase();
  renderInventory();
});

$("[data-inventory-body]")?.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  const row = event.target.closest("[data-product-row]");
  if (!button || !row) return;

  const product = products.find((item) => item.id === row.dataset.productRow);
  if (!product) return;

  if (button.hasAttribute("data-edit")) {
    startEditProduct(product);
    return;
  }

  button.disabled = true;

  try {
    if (button.dataset.adjust) {
      const delta = Number(button.dataset.adjust);
      await api("/api/admin/inventory", {
        method: "POST",
        body: JSON.stringify({ productId: product.id, quantity: delta, reason: delta > 0 ? "restock" : "adjustment" }),
      });
      setStatus("[data-inventory-status]", `${product.name}: ${delta > 0 ? "added 1" : "took 1 out"}.`, "success");
    } else if (button.hasAttribute("data-publish")) {
      await api("/api/admin/products", {
        method: "PATCH",
        body: JSON.stringify({ id: product.id, active: !product.active }),
      });
      setStatus(
        "[data-inventory-status]",
        `${product.name} is now ${product.active ? "hidden from" : "showing in"} the shop.`,
        "success"
      );
    }

    await refreshStock();
  } catch (error) {
    setStatus("[data-inventory-status]", error.message, "error");
    button.disabled = false;
  }
});

/* ============================================================
   LEDGER — in and out
============================================================ */
let ledgerFilter = "all";

function renderLedger() {
  const tbody = $("[data-ledger-body]");
  if (!tbody) return;

  const visible = movements.filter(
    (m) => ledgerFilter === "all" || (ledgerFilter === "in" ? m.delta > 0 : m.delta < 0)
  );

  if (!visible.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">No stock has ${
      ledgerFilter === "out" ? "gone out" : ledgerFilter === "in" ? "come in" : "moved"
    } yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = visible
    .map(
      (m) => `
      <tr>
        <td data-label="When">${esc(when(m.createdAt))}</td>
        <td data-label="Product"><strong>${esc(m.productName)}</strong>${m.size ? ` <small>${esc(m.size)}</small>` : ""}</td>
        <td class="num" data-label="Change"><span class="delta delta--${m.delta > 0 ? "in" : "out"}">${m.delta > 0 ? "+" : "−"}${Math.abs(m.delta)}</span></td>
        <td data-label="Why">${esc(REASON_LABELS[m.reason] || m.reason)}${m.barcode ? ` <small>scanned</small>` : ""}</td>
        <td class="num" data-label="Stock after">${m.stockAfter}</td>
      </tr>`
    )
    .join("");
}

function wireSegmented(attribute, onChange) {
  $$(`[${attribute}]`).forEach((button) =>
    button.addEventListener("click", () => {
      $$(`[${attribute}]`).forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
      onChange(button.getAttribute(attribute));
    })
  );
}

wireSegmented("data-ledger-filter", (value) => {
  ledgerFilter = value;
  renderLedger();
});

/* ============================================================
   SCAN — camera, photo or typed number
============================================================ */
let scanMode = "in";
let camera = null;
let scanBusy = false;
const scanResult = $("[data-scan-result]");
const scanLog = $("[data-scan-log]");
const video = $("[data-scan-video]");

wireSegmented("data-scan-mode", (value) => {
  scanMode = value;
  const current = scanResult.querySelector("[data-scan-code]")?.dataset.scanCode;
  if (current) handleCode(current, true);
});

function stopCamera() {
  camera?.stop();
  camera = null;
  $("[data-viewfinder]")?.classList.remove("is-live");
  const idle = $("[data-scan-idle]");
  if (idle) idle.hidden = false;
  const stop = $("[data-scan-stop]");
  if (stop) stop.hidden = true;
}

$("[data-scan-start]")?.addEventListener("click", async () => {
  setStatus("[data-scan-status]", "Opening the camera…");

  try {
    camera = await startCamera(video, (code) => handleCode(code));
    $("[data-viewfinder]").classList.add("is-live");
    $("[data-scan-idle]").hidden = true;
    $("[data-scan-stop]").hidden = false;
    setStatus("[data-scan-status]", "Camera on. Hold the barcode inside the frame.");
  } catch (error) {
    setStatus("[data-scan-status]", error.message, "error");
  }
});

$("[data-scan-stop]")?.addEventListener("click", () => {
  stopCamera();
  setStatus("[data-scan-status]", "");
});

$("[data-scan-photo]")?.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;

  setStatus("[data-scan-status]", "Reading the barcode from your photo…");

  try {
    const code = await readFromPhoto(file);

    if (!code) {
      setStatus(
        "[data-scan-status]",
        "No barcode found in that photo. Fill the frame with the barcode, keep it flat and well lit, or type the number.",
        "error"
      );
      return;
    }

    handleCode(code);
  } catch (error) {
    setStatus("[data-scan-status]", error.message || "That photo couldn't be read.", "error");
  }
});

$("[data-scan-manual]")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const input = event.currentTarget.elements.code;
  const code = input.value.trim();

  if (!/^[A-Za-z0-9._/+%$ -]{4,64}$/.test(code)) {
    setStatus("[data-scan-status]", "Type the full number printed under the barcode (at least 4 characters).", "error");
    input.focus();
    return;
  }

  input.value = "";
  handleCode(code);
});

async function handleCode(rawCode, quiet = false) {
  const code = String(rawCode).trim();
  if (scanBusy || !code) return;

  if (!/^[A-Za-z0-9._/+%$ -]{4,64}$/.test(code)) {
    setStatus("[data-scan-status]", "That code can't be used as a product barcode.", "error");
    return;
  }

  scanBusy = true;
  camera?.pause();
  if (!quiet) setStatus("[data-scan-status]", `Read ${code}. Looking it up…`);
  if (!quiet && navigator.vibrate) navigator.vibrate(40);

  try {
    const result = await api(`/api/admin/products?barcode=${encodeURIComponent(code)}`);
    if (result.found) renderKnown(code, result.product, result.size);
    else renderUnknown(code);
    if (!quiet) setStatus("[data-scan-status]", "");
    if (window.innerWidth < 900) scanResult.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) {
    setStatus("[data-scan-status]", error.message, "error");
    camera?.resume();
  } finally {
    scanBusy = false;
  }
}

function renderKnown(code, product, size) {
  const coming = scanMode === "in";
  const reasons = coming ? IN_REASONS : OUT_REASONS;
  const free = Number(product.stock || 0) - Number(product.reserved_stock || 0);
  const image = safeImage(product.image_url);
  const blocked = !coming && free <= 0;

  scanResult.innerHTML = `
    <form class="found" data-scan-code="${esc(code)}" data-scan-confirm novalidate>
      <div class="found__head">
        <span class="thumb thumb--lg">${image ? `<img src="${esc(image)}" alt="" />` : ""}</span>
        <div>
          <h2>${esc(product.name)}</h2>
          <p class="muted">${size ? `Size ${esc(size)}, ` : ""}barcode ${esc(code)}</p>
          <p><strong>${Number(product.stock || 0)}</strong> in stock${
    product.reserved_stock ? `, ${Number(product.reserved_stock)} held for unpaid online orders` : ""
  }</p>
        </div>
      </div>
      <div class="form__row">
        <div class="field">
          <label for="scan-qty">${coming ? "How many came in?" : "How many are going out?"}</label>
          <div class="stepper stepper--wide">
            <button type="button" data-qty-step="-1" aria-label="One fewer">−</button>
            <input id="scan-qty" name="quantity" type="number" inputmode="numeric" min="1" ${
              coming ? 'max="10000"' : `max="${Math.max(free, 1)}"`
            } step="1" value="1" required />
            <button type="button" data-qty-step="1" aria-label="One more">+</button>
          </div>
        </div>
        <div class="field">
          <label for="scan-reason">Why?</label>
          <select id="scan-reason" name="reason">
            ${reasons.map((reason) => `<option value="${reason}">${esc(REASON_LABELS[reason])}</option>`).join("")}
          </select>
        </div>
      </div>
      ${blocked ? `<p class="form-status form-status--error">Nothing is free to take out: every unit is sold out or held for an online order.</p>` : ""}
      <div class="actions">
        <button type="submit" class="btn btn--solid" ${blocked ? "disabled" : ""}>${coming ? "Add to stock" : "Take out of stock"}</button>
        <button type="button" class="btn btn--ghost" data-scan-dismiss>Scan something else</button>
      </div>
      <p class="form-status" data-confirm-status role="status" aria-live="polite"></p>
    </form>`;

  $("#scan-qty", scanResult)?.select();
}

function renderUnknown(code) {
  scanResult.innerHTML = `
    <div class="found" data-scan-code="${esc(code)}">
      <h2>New barcode</h2>
      <p class="muted">${esc(code)} isn't linked to a product yet.</p>
      <div class="actions">
        <button type="button" class="btn btn--solid" data-scan-create>Add as a new product</button>
        <button type="button" class="btn btn--ghost" data-scan-dismiss>Scan something else</button>
      </div>
      ${
        products.length
          ? `<form class="link" data-scan-link novalidate>
              <h3>Or link it to a product you already have</h3>
              <div class="form__row">
                <div class="field">
                  <label for="link-product">Product</label>
                  <select id="link-product" name="product">
                    ${products.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}
                  </select>
                </div>
                <div class="field">
                  <label for="link-size">Size on this label <span class="optional">optional</span></label>
                  <select id="link-size" name="size"></select>
                </div>
              </div>
              <button type="submit" class="btn btn--ghost">Link barcode</button>
              <p class="form-status" data-link-status role="status" aria-live="polite"></p>
            </form>`
          : ""
      }
    </div>`;

  fillLinkSizes();
}

function fillLinkSizes() {
  const select = $("#link-size", scanResult);
  const product = products.find((p) => p.id === $("#link-product", scanResult)?.value);
  if (!select || !product) return;
  select.innerHTML =
    `<option value="">Any size</option>` +
    (product.sizes || []).map((size) => `<option value="${esc(size)}">${esc(size)}</option>`).join("");
}

function clearScanResult() {
  scanResult.innerHTML = `
    <div class="scan__empty">
      <h2>Ready for the next one</h2>
      <p>Scan a barcode, take a photo of it, or type its number.</p>
    </div>`;
  camera?.resume();
}

function logScan(text, kind) {
  if (scanLog.querySelector(".muted")) scanLog.innerHTML = "";
  const item = document.createElement("li");
  item.innerHTML = `<span class="delta delta--${kind}">${kind === "in" ? "In" : kind === "out" ? "Out" : "New"}</span> ${esc(
    text
  )} <small>${esc(new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }))}</small>`;
  scanLog.prepend(item);
}

scanResult?.addEventListener("change", (event) => {
  if (event.target.id === "link-product") fillLinkSizes();
});

scanResult?.addEventListener("click", (event) => {
  const step = event.target.closest("[data-qty-step]");

  if (step) {
    const input = $("#scan-qty", scanResult);
    const max = Number(input.max) || 10000;
    input.value = String(Math.min(Math.max((Number(input.value) || 1) + Number(step.dataset.qtyStep), 1), max));
    return;
  }

  if (event.target.closest("[data-scan-dismiss]")) {
    clearScanResult();
    return;
  }

  if (event.target.closest("[data-scan-create]")) {
    const code = scanResult.querySelector("[data-scan-code]").dataset.scanCode;
    resetProductForm();
    $("[data-product-form]").elements.barcode.value = code;
    showTab("product");
    $("#p-name").focus();
    setStatus("[data-product-status]", `Barcode ${code} will be linked to this product.`);
  }
});

scanResult?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const code = form.closest("[data-scan-code]")?.dataset.scanCode;

  /* ---- link an unknown barcode to an existing product ---- */
  if (form.matches("[data-scan-link]")) {
    try {
      await api("/api/admin/products", {
        method: "POST",
        body: JSON.stringify({
          action: "link-barcode",
          barcode: code,
          productId: form.elements.product.value,
          size: form.elements.size.value || null,
        }),
      });
      await loadProducts();
      renderInventory();
      await handleCode(code, true);
      toast("Barcode linked.");
    } catch (error) {
      setStatus("[data-link-status]", error.message, "error");
    }
    return;
  }

  /* ---- confirm stock in / out ---- */
  if (!form.matches("[data-scan-confirm]")) return;

  const quantity = Number(form.elements.quantity.value);

  if (!Number.isInteger(quantity) || quantity < 1) {
    setStatus("[data-confirm-status]", "Enter a whole number of 1 or more.", "error");
    return;
  }

  const coming = scanMode === "in";
  const button = $("button[type=submit]", form);
  button.disabled = true;

  try {
    const result = await api("/api/admin/inventory", {
      method: "POST",
      body: JSON.stringify({
        barcode: code,
        quantity: coming ? quantity : -quantity,
        reason: form.elements.reason.value,
      }),
    });

    const name = result.product?.name || "Product";
    const message = `${coming ? "Added" : "Took out"} ${quantity} × ${name}. Now ${result.product?.stock} in stock.`;
    logScan(message, coming ? "in" : "out");
    setStatus("[data-scan-status]", message, "success");
    clearScanResult();
    await refreshStock();
  } catch (error) {
    setStatus("[data-confirm-status]", error.message, "error");
    button.disabled = false;
  }
});

/* ============================================================
   PRODUCT FORM — add, or edit (one form, editingProductId decides)
============================================================ */
const productForm = $("[data-product-form]");

function renderLinkedBarcodes(product) {
  const wrap = $("[data-linked-barcodes]");
  const codes = product?.barcodes || [];
  wrap.hidden = !product;
  if (!product) return;

  wrap.innerHTML = `
    <p class="linked__title">Barcodes linked to this product</p>
    ${
      codes.length
        ? `<ul>${codes
            .map(
              (item) =>
                `<li><span>${esc(item.barcode)}${item.size ? ` <small>size ${esc(item.size)}</small>` : ""}</span><button type="button" class="text-link" data-unlink="${esc(
                  item.barcode
                )}">Remove</button></li>`
            )
            .join("")}</ul>`
        : `<p class="muted">None yet. Scan one on the Scan tab and link it to this product.</p>`
    }`;
}

function startEditProduct(product) {
  editingProductId = product.id;
  productForm.elements.name.value = product.name || "";
  productForm.elements.price.value = (Number(product.price_cents || 0) / 100).toFixed(2);
  productForm.elements.stock.value = product.stock ?? 0;
  productForm.elements.stock.disabled = true; // stock only changes through the ledger
  productForm.elements.category.value = product.category || "tees";
  productForm.elements.tag.value = product.tag || "";
  productForm.elements.sizes.value = (product.sizes || []).join(", ");
  productForm.elements.image.value = product.image_url || "";
  productForm.elements.description.value = product.description || "";
  productForm.elements.allowDirectCheckout.checked = product.allow_direct_checkout !== false;
  productForm.elements.active.checked = product.active !== false;

  $("[data-barcode-fields]").hidden = true;
  renderLinkedBarcodes(product);
  $("[data-product-heading]").textContent = `Edit ${product.name}`;
  $("[data-product-submit]").textContent = "Save changes";
  $("[data-product-cancel]").hidden = false;
  $("#tab-product").textContent = "Edit product";
  setStatus("[data-product-status]", "");
  showTab("product");
  $("#p-name").focus();
}

function resetProductForm() {
  editingProductId = null;
  productForm.reset();
  productForm.elements.stock.disabled = false;
  $("[data-barcode-fields]").hidden = false;
  renderLinkedBarcodes(null);
  $("[data-product-heading]").textContent = "Add a product";
  $("[data-product-submit]").textContent = "Add product";
  $("[data-product-cancel]").hidden = true;
  $("#tab-product").textContent = "Add product";
  setStatus("[data-product-status]", "");
  setStatus("[data-image-status]", "");
}

$("[data-product-cancel]")?.addEventListener("click", () => {
  resetProductForm();
  showTab("inventory");
});

$("[data-linked-barcodes]")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-unlink]");
  if (!button) return;

  try {
    await api("/api/admin/products", {
      method: "POST",
      body: JSON.stringify({ action: "unlink-barcode", barcode: button.dataset.unlink }),
    });
    await loadProducts();
    renderInventory();
    renderLinkedBarcodes(products.find((p) => p.id === editingProductId));
  } catch (error) {
    setStatus("[data-product-status]", error.message, "error");
  }
});

$("[data-image-file]")?.addEventListener("change", async (event) => {
  const file = event.currentTarget.files?.[0];
  if (!file) return;

  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    setStatus("[data-image-status]", "Use a JPEG, PNG or WebP photo.", "error");
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    setStatus("[data-image-status]", "That photo is over 5 MB. Choose a smaller one.", "error");
    return;
  }

  setStatus("[data-image-status]", "Uploading…");

  try {
    const result = await api("/api/admin/upload-image", {
      method: "POST",
      headers: { "Content-Type": file.type },
      body: await file.arrayBuffer(),
    });
    $("[data-image-path]").value = result.url;
    setStatus("[data-image-status]", "Photo uploaded.", "success");
  } catch (error) {
    setStatus("[data-image-status]", error.message, "error");
  }
});

productForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(productForm);
  const name = String(data.get("name") || "").trim();
  const price = Number(data.get("price"));
  const stock = Number(productForm.elements.stock.value);
  const barcode = String(data.get("barcode") || "").trim();
  const editing = Boolean(editingProductId);

  if (!name) {
    setStatus("[data-product-status]", "Give the product a name.", "error");
    $("#p-name").focus();
    return;
  }

  if (String(data.get("price")).trim() === "" || !Number.isFinite(price) || price < 0) {
    setStatus("[data-product-status]", "Enter a price, like 15 or 15.50.", "error");
    $("#p-price").focus();
    return;
  }

  if (!editing && (!Number.isInteger(stock) || stock < 0)) {
    setStatus("[data-product-status]", "Units in stock must be a whole number, 0 or more.", "error");
    $("#p-stock").focus();
    return;
  }

  if (barcode && !/^[A-Za-z0-9._/+%$ -]{4,64}$/.test(barcode)) {
    setStatus("[data-product-status]", "That barcode doesn't look right. Use the number printed under the bars.", "error");
    $("#p-barcode").focus();
    return;
  }

  const sizes = String(data.get("sizes") || "")
    .split(",")
    .map((size) => size.trim())
    .filter(Boolean);

  const payload = {
    name,
    priceCents: Math.round(price * 100),
    category: data.get("category") || null,
    tag: String(data.get("tag") || "").trim() || null,
    sizes: sizes.length ? sizes : ["One size"],
    image: String(data.get("image") || "").trim(),
    description: String(data.get("description") || "").trim(),
    allowDirectCheckout: data.get("allowDirectCheckout") === "on",
    active: data.get("active") === "on",
  };

  const button = $("[data-product-submit]");
  button.disabled = true;

  try {
    if (editing) {
      await api("/api/admin/products", { method: "PATCH", body: JSON.stringify({ id: editingProductId, ...payload }) });
      resetProductForm();
      setStatus("[data-product-status]", `Saved changes to ${name}.`, "success");
    } else {
      const result = await api("/api/admin/products", {
        method: "POST",
        body: JSON.stringify({
          ...payload,
          stock,
          barcode: barcode || undefined,
          barcodeSize: String(data.get("barcodeSize") || "").trim() || undefined,
        }),
      });

      // New products are created visible; apply "Show in the shop" if it was unticked.
      if (!payload.active && result.product?.id) {
        await api("/api/admin/products", { method: "PATCH", body: JSON.stringify({ id: result.product.id, active: false }) });
      }

      resetProductForm();
      setStatus(
        "[data-product-status]",
        result.warning || `Added ${name} with ${stock} in stock${barcode ? " and linked its barcode" : ""}.`,
        result.warning ? "error" : "success"
      );
      if (barcode) logScan(`${name} created from barcode ${barcode}`, "new");
    }

    await refreshStock();
  } catch (error) {
    setStatus("[data-product-status]", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

/* ============================================================
   ORDERS
============================================================ */
let orderFilter = "paid";

const ORDER_STATUS = {
  paid: ["Paid", "ok"],
  fulfilled: ["Fulfilled", "ok"],
  pending_payment: ["Awaiting payment", "low"],
  cancelled: ["Cancelled", "out"],
  payment_failed: ["Payment failed", "out"],
};

async function renderOrders(reload = true) {
  const tbody = $("[data-orders-body]");
  if (!tbody) return;

  try {
    if (reload) orders = (await api("/api/admin/orders")).orders || [];
  } catch (error) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">${esc(error.message)}</td></tr>`;
    throw error;
  }

  const visible = orders.filter(
    (order) =>
      orderFilter === "all" ||
      order.status === orderFilter ||
      (orderFilter === "paid" && (order.status === "fulfilled" || order.needs_review))
  );

  if (!visible.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">${
      orderFilter === "paid" ? "No paid orders yet." : "No orders here."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = visible
    .map((order) => {
      const [label, tone] = ORDER_STATUS[order.status] || [order.status, "out"];
      const items = (order.items || [])
        .map((item) => `${esc(item.name)}${item.size ? ` (${esc(item.size)})` : ""} × ${Number(item.quantity)}`)
        .join("<br>");

      return `
      <tr>
        <td data-label="When">${esc(when(order.created_at))}</td>
        <td data-label="Order"><strong>${esc(order.order_number)}</strong></td>
        <td data-label="Items">${items || "—"}</td>
        <td data-label="Customer">${esc(order.customer_name || "—")}<br><small>${esc(order.customer_email || "")}${
        order.customer_phone ? `<br>${esc(order.customer_phone)}` : ""
      }</small></td>
        <td class="num" data-label="Total">${usd(order.total_cents)}</td>
        <td data-label="Status"><span class="pill pill--${tone}">${esc(label)}</span>${
        order.needs_review
          ? `<br><span class="pill pill--alert">Paid after cancel: refund or fulfil by hand</span>`
          : ""
      }</td>
      </tr>`;
    })
    .join("");
}

wireSegmented("data-order-filter", (value) => {
  orderFilter = value;
  renderOrders(false);
});

/* ============================================================
   ENQUIRIES
============================================================ */
const ENQUIRY_STATUSES = { open: "Open", contacted: "Contacted", sold: "Sold", closed: "Closed" };
const CHANNELS = { whatsapp: "WhatsApp", email: "Email", phone: "Call" };

async function renderEnquiries() {
  const tbody = $("[data-enquiries-body]");
  if (!tbody) return;

  let enquiries = [];

  try {
    enquiries = (await api("/api/admin/enquiries")).enquiries || [];
  } catch (error) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(error.message)}</td></tr>`;
    throw error;
  }

  if (!enquiries.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">No enquiries yet. They appear here when a shopper taps Enquire or sends the contact form.</td></tr>`;
    return;
  }

  tbody.innerHTML = enquiries
    .map(
      (enquiry) => `
      <tr>
        <td data-label="When">${esc(when(enquiry.created_at))}</td>
        <td data-label="About"><strong>${esc(enquiry.product_name)}</strong>${
        enquiry.message ? `<br><small>${esc(enquiry.message)}</small>` : ""
      }</td>
        <td data-label="From">${esc(enquiry.customer_name || "Not given")}${
        enquiry.customer_contact ? `<br><small>${esc(enquiry.customer_contact)}</small>` : ""
      }</td>
        <td data-label="Channel">${esc(CHANNELS[enquiry.channel] || enquiry.channel)}</td>
        <td data-label="Status">
          <select data-enquiry-status="${esc(enquiry.id)}" aria-label="Status of enquiry about ${esc(enquiry.product_name)}">
            ${Object.entries(ENQUIRY_STATUSES)
              .map(([value, label]) => `<option value="${value}" ${value === enquiry.status ? "selected" : ""}>${label}</option>`)
              .join("")}
          </select>
        </td>
      </tr>`
    )
    .join("");
}

$("[data-enquiries-body]")?.addEventListener("change", async (event) => {
  const select = event.target.closest("[data-enquiry-status]");
  if (!select) return;

  try {
    await api("/api/admin/enquiries", {
      method: "PATCH",
      body: JSON.stringify({ id: select.dataset.enquiryStatus, status: select.value }),
    });
    toast(`Enquiry marked ${ENQUIRY_STATUSES[select.value].toLowerCase()}.`);
  } catch (error) {
    toast(error.message);
    renderEnquiries().catch(() => {});
  }
});

/* ============================================================
   REVENUE and STAFF — what was made, who sold it, and their logins
============================================================ */
let revenuePeriod = "7";
let revenueSeller = "";
let revenueRequest = 0;

const salesWord = (n) => `${n} ${n === 1 ? "sale" : "sales"}`;
const PERIOD_NAMES = { today: "today", 7: "in the last 7 days", 30: "in the last 30 days", all: "since the start" };

function bucketName(date, monthly, long = false) {
  const day = new Date(`${date}T12:00:00`);
  return day.toLocaleDateString(undefined, monthly ? { month: "short", year: "numeric" } : long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });
}

/** A tidy top for the axis: 1, 2 or 5 times a power of ten, in cents. */
function niceMax(cents) {
  const step = 10 ** Math.floor(Math.log10(Math.max(cents, 1000)));
  return [1, 2, 5, 10].map((n) => n * step).find((n) => n >= cents);
}

function renderBars(buckets, monthly) {
  const figure = $("[data-revenue-figure]");
  const total = buckets.reduce((sum, b) => sum + b.onlineCents + b.storeCents, 0);
  figure.hidden = buckets.length < 2 || total === 0; // a single day is already in the figures above
  if (figure.hidden) return;

  const top = niceMax(Math.max(...buckets.map((b) => b.onlineCents + b.storeCents)));
  const every = Math.ceil(buckets.length / (window.innerWidth < 700 ? 5 : 10));
  $("[data-revenue-caption]").textContent = monthly ? "Revenue by month" : "Revenue by day";
  $("[data-revenue-axis]").innerHTML = [1, 0.5, 0].map((part) => `<span data-at="${part}"><b>${usd(top * part).replace(/\.00$/, "")}</b></span>`).join("");
  $$("[data-at]").forEach((line) => (line.style.top = `${(1 - Number(line.dataset.at)) * 100}%`));

  const bars = $("[data-revenue-bars]");
  bars.innerHTML = buckets
    .map((b, index) => {
      const name = bucketName(b.date, monthly, true);
      return `<button type="button" class="bar" aria-label="${esc(name)}: online ${usd(b.onlineCents)}, in person ${usd(b.storeCents)}">
        ${b.storeCents ? `<i class="bar__store" data-cents="${b.storeCents}"></i>` : ""}${b.onlineCents ? `<i class="bar__online" data-cents="${b.onlineCents}"></i>` : ""}
        ${(buckets.length - 1 - index) % every === 0 ? `<span class="bar__label">${esc(bucketName(b.date, monthly))}</span>` : ""}
        <span class="bar__tip"><strong>${esc(name)}</strong><br><span class="key key--online"></span>Online ${usd(b.onlineCents)}<br><span class="key key--store"></span>In person ${usd(b.storeCents)}</span>
      </button>`;
    })
    .join("");
  $$("[data-cents]", bars).forEach((bar) => (bar.style.height = `${(Number(bar.dataset.cents) / top) * 100}%`));
  $("[data-revenue-table]").innerHTML = [...buckets].reverse()
    .map((b) => `<tr><td data-label="When">${esc(bucketName(b.date, monthly, true))}</td><td class="num" data-label="Online">${usd(b.onlineCents)}</td><td class="num" data-label="In person">${usd(b.storeCents)}</td><td class="num" data-label="Total">${usd(b.onlineCents + b.storeCents)}</td></tr>`)
    .join("");
}

async function renderRevenue() {
  const request = ++revenueRequest;
  let data;
  try {
    data = await api(`/api/admin/revenue?period=${revenuePeriod}&seller=${encodeURIComponent(revenueSeller)}`);
  } catch (error) {
    setStatus("[data-revenue-status]", error.message, "error");
    throw error;
  }
  if (request !== revenueRequest) return; // a newer choice is already on its way
  setStatus("[data-revenue-status]", "");

  const money = (key, text) => ($(`[data-money="${key}"]`).textContent = text);
  money("total", usd(data.onlineCents + data.storeCents));
  money("total-note", `${salesWord(data.onlineSales + data.storeSales)} ${PERIOD_NAMES[revenuePeriod]}`);
  money("online", usd(data.onlineCents));
  money("online-note", `${data.onlineSales} paid ${data.onlineSales === 1 ? "order" : "orders"}`);
  money("store", usd(data.storeCents));
  money("store-note", salesWord(data.storeSales));
  renderBars(data.buckets, revenuePeriod === "all");

  const sellers = [...data.sellers].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name));
  $("[data-sellers-body]").innerHTML = sellers.length
    ? sellers
        .map((person) => `<tr><td data-label="Name"><strong>${esc(person.name)}</strong></td><td class="num" data-label="Sales">${person.sales}</td><td class="num" data-label="Revenue">${usd(person.cents)}</td>
          <td data-label="Actions"><div class="row-actions"><button type="button" data-see-seller="${esc(person.id)}" aria-label="See ${esc(person.name)}'s sales">See sales</button></div></td></tr>`)
        .join("")
    : `<tr><td colspan="4" class="muted">Nobody has sold anything yet.</td></tr>`;
  $("[data-top-body]").innerHTML = data.top.length
    ? data.top.map((item) => `<tr><td data-label="Item">${esc(item.name)}</td><td class="num" data-label="Sold">${Number(item.units)}</td><td class="num" data-label="Revenue">${usd(item.cents)}</td></tr>`).join("")
    : `<tr><td colspan="3" class="muted">Nothing sold in this period.</td></tr>`;

  const filter = $("[data-seller-filter]");
  filter.innerHTML = `<option value="">Everyone</option>${sellers.map((person) => `<option value="${esc(person.id)}">${esc(person.name)}</option>`).join("")}`;
  filter.value = revenueSeller;

  salesBody.innerHTML = data.sales.length
    ? data.sales
        .map(
          (sale) => `
      <tr>
        <td data-label="When">${esc(when(sale.createdAt))}</td>
        <td data-label="Sale">${esc(sale.number)}</td>
        <td data-label="Items"><span>${sale.items.map((item) => `${esc(item.name)}${item.size ? ` (${esc(item.size)})` : ""} × ${Number(item.quantity)}`).join("<br>")}</span></td>
        <td data-label="Sold by">${esc(sale.seller)}</td>
        <td data-label="Paid by">${esc(PAID_BY[sale.method] || sale.method)}</td>
        <td class="num" data-label="Total">${usd(sale.totalCents)}</td>
        <td data-label="Actions"><div class="row-actions">${
          sale.cancelled ? `<span class="pill pill--out">Cancelled</span>` : `<button type="button" data-cancel-sale="${esc(sale.id)}">Cancel sale</button>`
        }</div></td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="7" class="muted">No sales in person for this choice yet.</td></tr>`;
}

wireSegmented("data-revenue-period", (value) => {
  revenuePeriod = value;
  renderRevenue().catch(() => {});
});

function chooseSeller(id) {
  revenueSeller = id;
  return renderRevenue().catch(() => {});
}
$("[data-seller-filter]").addEventListener("change", (event) => chooseSeller(event.target.value));
$("[data-sellers-body]").addEventListener("click", async (event) => {
  const id = event.target.closest("[data-see-seller]")?.dataset.seeSeller;
  if (!id) return;
  await chooseSeller(id);
  $("#person-sales").scrollIntoView({ block: "start" });
});

const PAID_BY = { cash: "Cash", ecocash: "EcoCash", onemoney: "OneMoney", card: "Card" };
const staffBody = $("[data-staff-body]");
const salesBody = $("[data-sales-body]");
const resetDialog = $("[data-reset-dialog]");
let resetId = null;

async function renderStaff() {
  let data;
  try {
    data = await api("/api/admin/staff");
  } catch (error) {
    staffBody.innerHTML = `<tr><td colspan="6" class="muted">${esc(error.message)}</td></tr>`;
    throw error;
  }

  staffBody.innerHTML = data.staff.length
    ? data.staff
        .map(
          (person) => `
      <tr>
        <td data-label="Name"><strong>${esc(person.name)}</strong></td>
        <td data-label="Signs in with"><span>${[person.username, person.phone, person.email].filter(Boolean).map(esc).join("<br>")}</span></td>
        <td class="num" data-label="Sold today">${usd(person.centsToday)}<br><small>${person.salesToday} ${person.salesToday === 1 ? "sale" : "sales"}</small></td>
        <td class="num" data-label="Sold in total">${usd(person.centsAll)}<br><small>${person.salesAll} ${person.salesAll === 1 ? "sale" : "sales"}</small></td>
        <td data-label="Login"><span class="pill pill--${person.active ? "ok" : "out"}">${person.active ? "On" : "Switched off"}</span></td>
        <td data-label="Actions"><div class="row-actions" data-person="${esc(person.id)}" data-name="${esc(person.name)}">
          <button type="button" data-staff-action="reset">New password</button>
          <button type="button" data-staff-action="${person.active ? "switch-off" : "switch-on"}">${person.active ? "Switch off" : "Switch on"}</button>
        </div></td>
      </tr>`
        )
        .join("")
    : `<tr><td colspan="6" class="muted">Nobody yet. Create the first login below.</td></tr>`;
}

$("[data-staff-form]").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $("button[type=submit]", form);
  const values = Object.fromEntries(new FormData(form));
  button.disabled = true;
  setStatus("[data-staff-status]", "Creating the login…");
  try {
    await api("/api/admin/staff", { method: "POST", body: JSON.stringify(values) });
    form.reset();
    setStatus("[data-staff-status]", `${values.name.trim()} can now sign in at ${location.host}/staff.`, "success");
    await renderStaff();
  } catch (error) {
    setStatus("[data-staff-status]", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

staffBody.addEventListener("click", async (event) => {
  const action = event.target.closest("[data-staff-action]")?.dataset.staffAction;
  if (!action) return;
  const { person, name } = event.target.closest("[data-person]").dataset;

  if (action === "reset") {
    resetId = person;
    $("[data-reset-form]").reset();
    $("[data-reset-who]").textContent = `For ${name}. Their old password stops working.`;
    setStatus("[data-reset-status]", "");
    resetDialog.showModal();
    return;
  }

  try {
    await api("/api/admin/staff", { method: "PATCH", body: JSON.stringify({ id: person, action }) });
    toast(`${name}'s login is ${action === "switch-off" ? "switched off" : "on again"}.`);
    await renderStaff();
  } catch (error) {
    toast(error.message);
  }
});

$("[data-reset-close]").addEventListener("click", () => resetDialog.close());
$("[data-reset-form]").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/admin/staff", { method: "PATCH", body: JSON.stringify({ id: resetId, action: "reset-password", password: event.currentTarget.elements.password.value }) });
    resetDialog.close();
    toast("New password saved.");
  } catch (error) {
    setStatus("[data-reset-status]", error.message, "error");
  }
});

// Cancelling puts stock back, so it takes a second tap.
salesBody.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-cancel-sale]");
  if (!button) return;
  if (!button.dataset.sure) {
    button.dataset.sure = "yes";
    button.textContent = "Tap again to cancel";
    window.setTimeout(() => {
      delete button.dataset.sure;
      button.textContent = "Cancel sale";
    }, 4000);
    return;
  }
  button.disabled = true;
  try {
    await api("/api/admin/staff", { method: "PATCH", body: JSON.stringify({ action: "cancel-sale", saleId: button.dataset.cancelSale }) });
    toast("Sale cancelled. The stock is back.");
    await Promise.all([renderRevenue(), refreshStock()]);
  } catch (error) {
    toast(error.message);
    renderRevenue().catch(() => {});
  }
});

window.addEventListener("pagehide", stopCamera);

start();
