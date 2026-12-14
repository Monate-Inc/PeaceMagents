import * as auth from "./admin-auth.js";
import * as store from "./store.js";
import { startCamera } from "./scanner.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[c]);
const usd = (cents) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const METHODS = { cash: "Cash", ecocash: "EcoCash", onemoney: "OneMoney", card: "Card" };

auth.useSession("pm_staff_session"); // separate from the owner's admin session

let lines = []; // { slug, size, quantity }
let requestId = crypto.randomUUID(); // same id until the sale is recorded, so a retry can't sell twice
let camera = null;
let toastTimer = 0;

function status(selector, message = "", type = "") {
  const el = $(selector);
  el.textContent = message;
  el.className = `form-status${type ? ` form-status--${type}` : ""}`;
}

function toast(message) {
  const el = $("[data-toast]");
  el.innerHTML = `<span>${esc(message)}</span>`;
  el.classList.add("is-on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("is-on"), 3600);
}

function show(view) {
  $("[data-loading]").hidden = true;
  $("[data-gate]").hidden = view !== "gate";
  $("[data-till]").hidden = view !== "till";
  if (view === "gate") {
    stopScan();
    $$("dialog[open]").forEach((dialog) => dialog.close());
  }
}

async function api(path, options = {}) {
  const token = await auth.getAccessToken();
  const response = token
    ? await fetch(path, { ...options, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } })
    : null;
  const body = await response?.json().catch(() => null);
  if (!response || response.status === 401 || response.status === 403) {
    auth.forgetSession();
    show("gate");
    const message = body?.error || "Your session has ended. Sign in again.";
    status("[data-login-status]", message, "error");
    throw new Error(message);
  }
  if (!response.ok) throw new Error(body?.error || "Something went wrong. Try again.");
  return body;
}

/* ---------- sign in ---------- */

$("[data-login-form]").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $("button[type=submit]", form);
  button.disabled = true;
  status("[data-login-status]", "Signing in…");
  try {
    const response = await fetch("/api/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login: form.elements.login.value, password: form.elements.password.value }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error || "Couldn't sign in right now. Try again.");
    auth.adoptSession(body.session);
    form.reset();
    status("[data-login-status]");
    await openTill();
  } catch (error) {
    status("[data-login-status]", error.message, "error");
  } finally {
    button.disabled = false;
  }
});

$("[data-signout]").addEventListener("click", async () => {
  await auth.signOut();
  lines = [];
  show("gate");
});

/* ---------- items ---------- */

const left = (product) => product.stock - lines.filter((l) => l.slug === product.slug).reduce((sum, l) => sum + l.quantity, 0);

function renderItems() {
  const term = $("[data-find]").value.trim().toLowerCase();
  const found = store.getProducts()
    .filter((p) => term.split(/\s+/).every((word) => `${p.name} ${p.category}`.toLowerCase().includes(word)))
    .sort((a, b) => (b.stock > 0) - (a.stock > 0));
  $("[data-items]").innerHTML = found
    .map((p) => {
      const n = left(p);
      return `<button type="button" class="till__item" data-slug="${esc(p.slug)}" ${n > 0 ? "" : "disabled"}>
        ${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" />` : ""}
        <span>${esc(p.name)}</span><small><b>${usd(p.priceCents)}</b> ${n > 0 ? `${n} left` : "None left"}</small></button>`;
    })
    .join("");
  status("[data-items-status]", found.length ? "" : "No item matches that.");
}

async function loadItems() {
  try {
    await store.loadProducts();
    renderItems();
  } catch {
    status("[data-items-status]", "The items couldn't load. Check your connection and reload.", "error");
  }
}

function add(slug, size) {
  const product = store.getProduct(slug);
  if (!product || left(product) < 1) return toast("None of that item left to sell.");
  const line = lines.find((l) => l.slug === slug && l.size === size);
  if (line) line.quantity += 1;
  else lines.push({ slug, size, quantity: 1 });
  renderSale();
}

function choose(slug, size = null) {
  const product = store.getProduct(slug);
  if (!product) return toast("That item isn't for sale right now.");
  if (product.sizes.length <= 1) return add(slug, product.sizes[0] || null);
  if (size && product.sizes.includes(size)) return add(slug, size);

  const dialog = $("[data-size-dialog]");
  dialog.innerHTML = `<div class="dialog__body"><h2 id="size-title">${esc(product.name)}</h2><p class="form-hint">Which size?</p>
    <div class="size-pick">${product.sizes.map((s) => `<button type="button" class="btn btn--ghost" data-size="${esc(s)}">${esc(s)}</button>`).join("")}</div>
    <button type="button" class="btn btn--ghost" data-close>Cancel</button></div>`;
  dialog.dataset.slug = slug;
  dialog.showModal();
}

$("[data-items]").addEventListener("click", (event) => {
  const item = event.target.closest("[data-slug]");
  if (item) choose(item.dataset.slug);
});
$("[data-size-dialog]").addEventListener("click", (event) => {
  const size = event.target.closest("[data-size]")?.dataset.size;
  if (!size) return;
  event.currentTarget.close();
  add(event.currentTarget.dataset.slug, size);
});
$$("dialog").forEach((dialog) =>
  dialog.addEventListener("click", (event) => (event.target === dialog || event.target.closest("[data-close]")) && dialog.close())
);

$("[data-find]").addEventListener("input", renderItems);
$("[data-find-form]").addEventListener("submit", (event) => {
  event.preventDefault();
  const code = $("[data-find]").value.trim();
  if (/^\d{6,}$/.test(code)) lookUp(code);
});

async function lookUp(code) {
  try {
    const { slug, size } = await api(`/api/staff/sales?barcode=${encodeURIComponent(code)}`);
    if (!slug) return toast("That barcode isn't linked to an item yet. Find it by name.");
    $("[data-find]").value = "";
    renderItems();
    choose(slug, size);
  } catch (error) {
    toast(error.message);
  }
}

function stopScan() {
  camera?.stop?.();
  camera = null;
  $("[data-viewfinder]").hidden = true;
  $("[data-scan]").textContent = "Scan barcode";
  $("[data-scan]").setAttribute("aria-pressed", "false");
}

$("[data-scan]").addEventListener("click", async () => {
  if (camera || !$("[data-viewfinder]").hidden) return stopScan();
  $("[data-viewfinder]").hidden = false;
  $("[data-viewfinder]").classList.add("is-live");
  $("[data-scan]").textContent = "Stop scanning";
  $("[data-scan]").setAttribute("aria-pressed", "true");
  try {
    camera = await startCamera($("[data-video]"), (code) => {
      stopScan();
      lookUp(code);
    });
    if ($("[data-viewfinder]").hidden) stopScan(); // stopped while the camera was opening
  } catch (error) {
    stopScan();
    toast(error.message || "The camera couldn't start. Type the barcode instead.");
  }
});

/* ---------- the sale ---------- */

function renderSale() {
  $("[data-lines]").innerHTML = lines
    .map((line, index) => {
      const product = store.getProduct(line.slug);
      return `<li class="line" data-index="${index}"><div><p class="line__name">${esc(product.name)}</p>
        <p class="line__sub">${line.size ? `${esc(line.size)}, ` : ""}${usd(product.priceCents)} each</p></div>
        <div class="stepper" role="group" aria-label="Quantity of ${esc(product.name)}"><button type="button" data-step="-1" aria-label="One fewer">−</button><span>${line.quantity}</span><button type="button" data-step="1" aria-label="One more" ${left(product) > 0 ? "" : "disabled"}>+</button></div></li>`;
    })
    .join("");
  $("[data-total]").textContent = usd(lines.reduce((sum, l) => sum + store.getProduct(l.slug).priceCents * l.quantity, 0));
  $("[data-complete]").disabled = !lines.length;
  status("[data-sale-status]");
  renderItems();
}

$("[data-lines]").addEventListener("click", (event) => {
  const step = Number(event.target.closest("[data-step]")?.dataset.step);
  if (!step) return;
  const index = Number(event.target.closest("[data-index]").dataset.index);
  lines[index].quantity += step;
  if (lines[index].quantity < 1) lines.splice(index, 1);
  renderSale();
});

$("[data-complete]").addEventListener("click", async (event) => {
  const method = $("input[name=method]:checked")?.value;
  if (!method) return status("[data-sale-status]", "Choose how the customer paid.", "error");
  const button = event.currentTarget;
  button.disabled = true;
  status("[data-sale-status]", "Recording the sale…");
  try {
    const sale = await api("/api/staff/sales", { method: "POST", body: JSON.stringify({ requestId, method, items: lines }) });
    lines = [];
    requestId = crypto.randomUUID();
    $$("input[name=method]").forEach((input) => (input.checked = false));
    await loadItems();
    renderSale();
    status("[data-sale-status]", `Sold. ${sale.number}, ${usd(sale.totalCents)}.`, "success");
    await loadMySales();
  } catch (error) {
    await loadItems();
    lines = lines.filter((line) => store.getProduct(line.slug));
    renderSale();
    status("[data-sale-status]", error.message, "error");
  }
});

/* ---------- my own sales, and start ---------- */

let myPeriod = "today";
const PERIOD_NAMES = { today: "today", 7: "in the last 7 days", 30: "in the last 30 days", all: "since you started" };

async function loadMySales() {
  const period = myPeriod;
  const { me, total, sales } = await api(`/api/staff/sales?period=${period}`);
  if (period !== myPeriod) return; // a newer choice is already on its way
  $("[data-user]").textContent = `${me.name}${me.username ? `, ${me.username}` : ""}${me.role === "admin" ? " (owner)" : ""}`;
  $("[data-my-cents]").textContent = usd(total.cents);
  $("[data-my-count]").textContent = `${total.sales} ${total.sales === 1 ? "sale" : "sales"} ${PERIOD_NAMES[period]}`;
  const time = period === "today" ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
  $("[data-today]").innerHTML = sales.length
    ? sales
        .map((sale) => `<tr><td data-label="When">${esc(new Date(sale.createdAt).toLocaleString([], time))}</td>
          <td data-label="Sale">${esc(sale.number)}${sale.cancelled ? " (cancelled)" : ""}</td>
          <td data-label="Items"><span>${sale.items.map((i) => `${esc(i.name)}${i.size ? ` (${esc(i.size)})` : ""} × ${i.quantity}`).join("<br />")}</span></td>
          <td data-label="Paid by">${esc(METHODS[sale.method])}</td><td class="num" data-label="Total">${usd(sale.totalCents)}</td></tr>`)
        .join("")
    : `<tr><td colspan="5" class="muted">Nothing sold yet.</td></tr>`;
}

$$("[data-my-period]").forEach((button) =>
  button.addEventListener("click", () => {
    myPeriod = button.dataset.myPeriod;
    $$("[data-my-period]").forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
    loadMySales().catch((error) => toast(error.message));
  })
);

async function openTill() {
  await loadMySales(); // proves the session is valid before the till shows
  show("till");
  await loadItems();
  renderSale();
}

$("[data-open-password]").addEventListener("click", () => {
  $("[data-password-form]").reset();
  status("[data-password-status]");
  $("[data-password-dialog]").showModal();
});

$("[data-password-form]").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await api("/api/staff/password", { method: "POST", body: JSON.stringify({ current: form.elements.current.value, next: form.elements.next.value }) });
    $("[data-password-dialog]").close();
    toast("Password changed");
  } catch (error) {
    status("[data-password-status]", error.message, "error");
  }
});

try {
  await auth.initAuth();
  if (await auth.getAccessToken()) await openTill();
  else show("gate");
} catch (error) {
  show("gate");
  if (!$("[data-login-status]").textContent) status("[data-login-status]", error.message, "error");
}
