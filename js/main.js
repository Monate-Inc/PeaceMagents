import { SELLER, LOW_STOCK_THRESHOLD, STAGE_BEATS } from "./config.js";
import * as store from "./store.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/* Everything that reaches innerHTML goes through this first. */
function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function money(amount, currency = "USD") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/* ============================================================
   THEME — light / dark. theme-init.js has already applied the
   right one before first paint; this wires the toggle.
============================================================ */
const THEME_KEY = "peacemagents-theme";
const root = document.documentElement;
const themeToggle = $("[data-theme-toggle]");

function reflectTheme() {
  const dark = root.getAttribute("data-theme") === "dark";
  themeToggle?.setAttribute("aria-pressed", String(dark));
}

function storedTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

themeToggle?.addEventListener("click", () => {
  const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
  root.classList.add("theme-switching");
  root.setAttribute("data-theme", next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* the choice just won't persist */
  }
  reflectTheme();
  window.setTimeout(() => root.classList.remove("theme-switching"), 320);
});

// Follow the operating system until the visitor makes their own choice.
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (event) => {
  if (storedTheme()) return;
  root.setAttribute("data-theme", event.matches ? "dark" : "light");
  reflectTheme();
});

reflectTheme();

/* ============================================================
   TOAST
============================================================ */
const toastEl = $("[data-toast]");
let toastTimer = 0;

function toast(message, action) {
  if (!toastEl) return;
  toastEl.innerHTML = `<span>${esc(message)}</span>${
    action ? `<button type="button" data-toast-action>${esc(action.label)}</button>` : ""
  }`;
  $("[data-toast-action]", toastEl)?.addEventListener("click", () => {
    hideToast();
    action.run();
  });
  toastEl.classList.add("is-on");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(hideToast, 3600);
}

function hideToast() {
  toastEl?.classList.remove("is-on");
}

/* ============================================================
   BUY CONTROLS — size choice + Add to bag + Enquire.
   The same block is used on grid cards, the opening sequence
   cards and the product dialog.
============================================================ */
const CATEGORY_LABELS = {
  all: "All",
  new: "New",
  tees: "Tees",
  hoodies: "Hoodies",
  bottoms: "Bottoms",
  tracksuits: "Tracksuits",
  caps: "Caps",
  windbreakers: "Windbreakers",
};

function categoryLabel(key) {
  return CATEGORY_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

function availability(product) {
  if (product.stock <= 0) return { state: "out", text: "Sold out" };
  if (product.stock <= LOW_STOCK_THRESHOLD) return { state: "low", text: `Only ${product.stock} left` };
  return { state: "in", text: "In stock" };
}

function sizesHtml(product, context) {
  if (product.sizes.length <= 1) {
    return `<p class="sizes sizes--single">${esc(product.sizes[0] || "One size")}</p>`;
  }

  const name = `size-${context}-${product.slug}`;
  return `
    <fieldset class="sizes" data-sizes>
      <legend class="visually-hidden">Size for ${esc(product.name)}</legend>
      ${product.sizes
        .map(
          (size) => `
        <label class="size">
          <input type="radio" name="${esc(name)}" value="${esc(size)}" />
          <span>${esc(size)}</span>
        </label>`
        )
        .join("")}
      <p class="sizes__error" data-size-error hidden>Choose a size</p>
    </fieldset>`;
}

function actionsHtml(product) {
  const soldOut = product.stock <= 0;
  const canBuy = product.allowDirectCheckout;

  return `
    <div class="actions">
      ${
        canBuy
          ? `<button type="button" class="btn btn--solid" data-add ${soldOut ? "disabled" : ""}>${
              soldOut ? "Sold out" : "Add to bag"
            }</button>`
          : ""
      }
      <button type="button" class="btn btn--ghost" data-enquire>${canBuy ? "Enquire" : "Enquire to buy"}</button>
    </div>`;
}

function chosenSize(container, product) {
  if (product.sizes.length <= 1) return { ok: true, size: product.sizes[0] || null };
  const checked = $("input[type=radio]:checked", container);
  return checked ? { ok: true, size: checked.value } : { ok: false, size: null };
}

function flagMissingSize(container) {
  const fieldset = $("[data-sizes]", container);
  const error = $("[data-size-error]", container);
  fieldset?.classList.add("is-invalid");
  if (error) error.hidden = false;
  $("input[type=radio]", container)?.focus();
}

document.addEventListener("change", (event) => {
  const fieldset = event.target.closest?.("[data-sizes]");
  if (!fieldset) return;
  fieldset.classList.remove("is-invalid");
  const error = $("[data-size-error]", fieldset);
  if (error) error.hidden = true;
});

document.addEventListener("click", (event) => {
  const addButton = event.target.closest("[data-add]");
  const enquireButton = event.target.closest("[data-enquire]");
  const openButton = event.target.closest("[data-open-product]");

  if (openButton) {
    openProductDialog(openButton.dataset.openProduct);
    return;
  }

  if (!addButton && !enquireButton) return;

  const container = (addButton || enquireButton).closest("[data-buy]");
  const product = store.getProduct(container?.dataset.buy);
  if (!product) return;

  const choice = chosenSize(container, product);

  if (enquireButton) {
    openEnquireDialog(product, choice.size);
    return;
  }

  if (!choice.ok) {
    flagMissingSize(container);
    return;
  }

  const qty = Number($("[data-qty-value]", container)?.textContent) || 1;
  const result = store.addToCart(product.slug, choice.size, qty);

  if (!result.ok) {
    toast(result.error);
    return;
  }

  updateBagCount(true);
  const sizeNote = product.sizes.length > 1 ? `, size ${choice.size}` : "";
  const short = result.added < qty ? ` (only ${result.added} available)` : "";
  toast(`Added ${product.name}${sizeNote}${short}`, { label: "View bag", run: openBag });

  const dialog = container.closest("dialog");
  if (dialog) dialog.close();
});

/* ============================================================
   SHOP GRID — live products, search, category filter
============================================================ */
const grid = $("[data-shop-grid]");
const shopStatus = $("[data-shop-status]");
const filtersWrap = $("[data-category-filters]");
const searchInput = $("[data-search]");
let activeCategory = "all";
let searchTerm = "";
let loadFailed = false;

function productCard(product) {
  const stock = availability(product);

  return `
    <article class="card" data-buy="${esc(product.slug)}">
      <button type="button" class="card__frame${stock.state === "out" ? " is-out" : ""}" data-open-product="${esc(product.slug)}" aria-label="View ${esc(product.name)}">
        ${
          product.image
            ? `<img src="${esc(product.image)}" alt="${esc(product.alt)}" loading="lazy" decoding="async" />`
            : `<span class="card__noimage">Photo coming soon</span>`
        }
        ${product.tag ? `<span class="badge">${esc(product.tag)}</span>` : ""}
      </button>
      <div class="card__meta">
        <h3>${esc(product.name)}</h3>
        <span class="price">${money(product.price, product.currency)}</span>
      </div>
      <p class="card__sub">
        <span>${esc(categoryLabel(product.category || "other"))}</span>
        <span class="stock stock--${stock.state}">${esc(stock.text)}</span>
      </p>
      ${sizesHtml(product, "grid")}
      ${actionsHtml(product)}
    </article>`;
}

function renderFilters(products) {
  if (!filtersWrap) return;

  const categories = Array.from(new Set(products.map((p) => p.category).filter(Boolean)));
  const options = ["all", ...(products.some((p) => p.tag === "New") ? ["new"] : []), ...categories];
  if (!options.includes(activeCategory)) activeCategory = "all";

  filtersWrap.innerHTML = options
    .map(
      (key) =>
        `<button type="button" class="filter" data-filter="${esc(key)}" aria-pressed="${key === activeCategory}">${esc(
          categoryLabel(key)
        )}</button>`
    )
    .join("");
}

filtersWrap?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-filter]");
  if (!button) return;
  activeCategory = button.dataset.filter;
  renderShop();
});

searchInput?.addEventListener("input", () => {
  searchTerm = searchInput.value.trim().toLowerCase();
  renderShop();
});

function renderShop() {
  if (!grid) return;

  const all = store.getProducts();
  renderFilters(all);

  const visible = all.filter((product) => {
    if (activeCategory === "new" && product.tag !== "New") return false;
    if (activeCategory !== "all" && activeCategory !== "new" && product.category !== activeCategory) return false;
    if (!searchTerm) return true;
    return `${product.name} ${product.description} ${product.category} ${product.tag}`
      .toLowerCase()
      .includes(searchTerm);
  });

  if (loadFailed) {
    grid.innerHTML = `
      <div class="empty">
        <p>The shop couldn't load.</p>
        <p class="empty__hint">Check your connection and try again, or order on WhatsApp in the meantime.</p>
        <div class="actions actions--center">
          <button type="button" class="btn btn--solid" data-retry>Try again</button>
          <a class="btn btn--ghost" data-contact="whatsapp" target="_blank" rel="noopener">Order on WhatsApp</a>
        </div>
      </div>`;
    wireContactLinks(grid);
    if (shopStatus) shopStatus.textContent = "";
    return;
  }

  if (!visible.length) {
    grid.innerHTML = `
      <div class="empty">
        <p>${all.length ? "Nothing matches that." : "The next drop is being loaded in."}</p>
        <p class="empty__hint">${
          all.length ? "Clear the search or pick another category." : "Check back soon, or message us to hear first."
        }</p>
        ${all.length ? `<button type="button" class="btn btn--ghost" data-clear-filters>Show everything</button>` : ""}
      </div>`;
  } else {
    grid.innerHTML = visible.map(productCard).join("");
  }

  if (shopStatus) {
    shopStatus.textContent =
      searchTerm || activeCategory !== "all"
        ? `${visible.length} of ${all.length} pieces`
        : `${all.length} pieces`;
  }
}

grid?.addEventListener("click", (event) => {
  if (event.target.closest("[data-retry]")) initShop();
  if (event.target.closest("[data-clear-filters]")) {
    activeCategory = "all";
    searchTerm = "";
    if (searchInput) searchInput.value = "";
    renderShop();
  }
});

$$("[data-footer-filter]").forEach((link) =>
  link.addEventListener("click", () => {
    activeCategory = link.dataset.footerFilter;
    searchTerm = "";
    if (searchInput) searchInput.value = "";
    renderShop();
  })
);

/* Very wide product photos (two garments side by side) are shown whole, not cropped. */
grid?.addEventListener(
  "load",
  (event) => {
    const img = event.target;
    if (img.tagName === "IMG" && img.naturalWidth / img.naturalHeight > 1.5) img.classList.add("is-wide");
  },
  true
);

async function refreshProducts({ trimBag = false } = {}) {
  try {
    await store.loadProducts();
    loadFailed = false;
  } catch (error) {
    console.error("Failed to load products:", error);
    loadFailed = store.getProducts().length === 0;
  }

  // While one of this shopper's own orders is awaiting payment, its held
  // stock looks "unavailable": leave the bag alone unless checkout itself
  // has just refused it.
  if ((trimBag || !store.getPendingOrder()) && store.reconcileCart()) updateBagCount();
  renderShop();
  renderStageCards();
}

async function initShop() {
  if (shopStatus) shopStatus.textContent = "Loading the collection…";
  await refreshProducts();
}

/* ============================================================
   PRODUCT DIALOG
============================================================ */
const productDialog = $("[data-product-dialog]");

function closeButtonHtml(label) {
  return `<button type="button" class="icon-btn dialog__close" data-dialog-close aria-label="${esc(label)}">
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
  </button>`;
}

function openProductDialog(slug) {
  const product = store.getProduct(slug);
  if (!product || !productDialog) return;

  const stock = availability(product);
  const maxQty = Math.max(product.stock - store.cartQtyForProduct(product.slug), 1);

  productDialog.innerHTML = `
    ${closeButtonHtml("Close product")}
    <div class="product" data-buy="${esc(product.slug)}">
      <div class="product__image">
        ${product.image ? `<img src="${esc(product.image)}" alt="${esc(product.alt)}" />` : `<span class="card__noimage">Photo coming soon</span>`}
      </div>
      <div class="product__info">
        ${product.tag ? `<span class="badge badge--inline">${esc(product.tag)}</span>` : ""}
        <h2 id="product-dialog-title">${esc(product.name)}</h2>
        <p class="product__price">${money(product.price, product.currency)}</p>
        <p class="product__desc">${esc(product.description)}</p>
        <p class="card__sub">
          <span>${esc(categoryLabel(product.category || "other"))}</span>
          <span class="stock stock--${stock.state}">${esc(stock.text)}</span>
        </p>
        ${sizesHtml(product, "dialog")}
        ${
          product.allowDirectCheckout && product.stock > 0
            ? `<div class="qty" data-qty data-max="${maxQty}">
                <span class="qty__label" id="qty-label">Quantity</span>
                <div class="stepper" role="group" aria-labelledby="qty-label">
                  <button type="button" data-qty-step="-1" aria-label="One fewer">−</button>
                  <span data-qty-value aria-live="polite">1</span>
                  <button type="button" data-qty-step="1" aria-label="One more">+</button>
                </div>
              </div>`
            : ""
        }
        ${actionsHtml(product)}
        ${
          product.allowDirectCheckout
            ? ""
            : `<p class="form-hint">This piece is sold by enquiry so we can confirm sizing with you first.</p>`
        }
      </div>
    </div>`;

  productDialog.showModal();
}

productDialog?.addEventListener("click", (event) => {
  const step = event.target.closest("[data-qty-step]");
  if (!step) return;
  const wrap = step.closest("[data-qty]");
  const valueEl = $("[data-qty-value]", wrap);
  const max = Number(wrap.dataset.max) || 1;
  const next = Math.min(Math.max(Number(valueEl.textContent) + Number(step.dataset.qtyStep), 1), max);
  valueEl.textContent = String(next);
});

/* Shared dialog behaviour: close button and click on the backdrop. */
$$("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog || event.target.closest("[data-dialog-close]")) dialog.close();
  });
});

/* ============================================================
   ENQUIRE DIALOG — WhatsApp / email / call, and logs the enquiry
============================================================ */
const enquireDialog = $("[data-enquire-dialog]");

function openEnquireDialog(product, size) {
  if (!enquireDialog) return;

  const sizeNote = size && product.sizes.length > 1 ? `, size ${size}` : "";
  const message = `Hi PeaceMagents, I'd like to ask about the ${product.name}${sizeNote} (${money(product.price, product.currency)}).`;
  const whatsappUrl = `https://wa.me/${SELLER.whatsappNumber}?text=${encodeURIComponent(message)}`;
  const mailUrl = `mailto:${SELLER.email}?subject=${encodeURIComponent(`Enquiry: ${product.name}`)}&body=${encodeURIComponent(message)}`;

  enquireDialog.innerHTML = `
    ${closeButtonHtml("Close")}
    <div class="dialog__body">
      <h2 id="enquire-dialog-title">Ask about ${esc(product.name)}</h2>
      <p class="form-hint">Pick how you'd like to talk. We carry the item${sizeNote ? ", size" : ""} and price across for you.</p>
      <div class="channels">
        <a class="btn btn--whatsapp" href="${esc(whatsappUrl)}" target="_blank" rel="noopener" data-channel="whatsapp">Message on WhatsApp</a>
        <a class="btn btn--ghost" href="${esc(mailUrl)}" data-channel="email">Send an email</a>
        <a class="btn btn--ghost" href="tel:${esc(SELLER.phone)}" data-channel="call">Call ${esc(SELLER.phoneDisplay)}</a>
      </div>
    </div>`;

  $$("[data-channel]", enquireDialog).forEach((link) =>
    link.addEventListener("click", () => {
      store.recordEnquiry({
        productId: product.slug,
        productName: product.name,
        channel: link.dataset.channel,
        message: size ? `Size: ${size}` : undefined,
      });
    })
  );

  if (productDialog?.open) productDialog.close();
  enquireDialog.showModal();
}

/* ============================================================
   BAG DRAWER
============================================================ */
const bag = $("[data-bag]");
const scrim = $("[data-scrim]");
const bagLines = $("[data-bag-lines]");
const checkoutForm = $("[data-checkout-form]");
const bagCountEl = $("[data-bag-count]");
const pageRegions = [$("[data-header]"), $("#main"), $(".site-footer")];
let bagReturnFocus = null;

function updateBagCount(bump = false) {
  if (!bagCountEl) return;
  bagCountEl.textContent = String(store.cartItemCount());
  if (bump && !reducedMotion.matches) {
    bagCountEl.classList.remove("is-bumped");
    void bagCountEl.offsetWidth;
    bagCountEl.classList.add("is-bumped");
  }
}

function renderBag() {
  const lines = store
    .getCart()
    .map((line) => ({ ...line, product: store.getProduct(line.slug) }))
    .filter((line) => line.product);

  if (!lines.length) {
    bagLines.innerHTML = `
      <div class="empty empty--bag">
        <p>Your bag is empty.</p>
        <p class="empty__hint">Pick a piece from the collection and it will wait for you here.</p>
        <button type="button" class="btn btn--ghost" data-bag-shop>Browse the collection</button>
      </div>`;
    checkoutForm.hidden = true;
    return;
  }

  let subtotal = 0;

  bagLines.innerHTML = `<ul class="lines">${lines
    .map((line) => {
      const { product } = line;
      const lineTotal = product.price * line.qty;
      const atMax = store.cartQtyForProduct(product.slug) >= product.stock;
      subtotal += lineTotal;

      return `
        <li class="line" data-line data-slug="${esc(product.slug)}" data-size="${esc(line.size || "")}">
          <div class="line__thumb">${product.image ? `<img src="${esc(product.image)}" alt="" />` : ""}</div>
          <div class="line__main">
            <p class="line__name">${esc(product.name)}</p>
            <p class="line__sub">${line.size ? `${esc(line.size)}, ` : ""}${money(product.price, product.currency)} each</p>
            <div class="line__controls">
              <div class="stepper" role="group" aria-label="Quantity of ${esc(product.name)}">
                <button type="button" data-line-step="-1" aria-label="One fewer">−</button>
                <span>${line.qty}</span>
                <button type="button" data-line-step="1" aria-label="One more" ${atMax ? "disabled" : ""}>+</button>
              </div>
              <button type="button" class="text-link" data-line-remove>Remove</button>
            </div>
            ${atMax ? `<p class="line__note">That's all we have in stock.</p>` : ""}
          </div>
          <p class="line__total">${money(lineTotal, product.currency)}</p>
        </li>`;
    })
    .join("")}</ul>`;

  $("[data-bag-subtotal]").textContent = money(subtotal);
  checkoutForm.hidden = false;
}

bagLines?.addEventListener("click", (event) => {
  if (event.target.closest("[data-bag-shop]")) {
    closeBag();
    $("#shop")?.scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth" });
    return;
  }

  const lineEl = event.target.closest("[data-line]");
  if (!lineEl) return;

  const slug = lineEl.dataset.slug;
  const size = lineEl.dataset.size || null;
  const current = store.getCart().find((line) => line.slug === slug && (line.size || null) === size);
  if (!current) return;

  const step = event.target.closest("[data-line-step]");

  if (step) {
    const delta = Number(step.dataset.lineStep);
    if (delta > 0) store.addToCart(slug, size, 1);
    else store.setCartQty(slug, size, current.qty - 1);
  } else if (event.target.closest("[data-line-remove]")) {
    store.setCartQty(slug, size, 0);
  } else {
    return;
  }

  updateBagCount();
  renderBag();
});

function openBag() {
  if (!bag) return;
  bagReturnFocus = document.activeElement;
  renderBag();
  setCheckoutStatus("");
  bag.inert = false;
  bag.classList.add("is-open");
  scrim.hidden = false;
  requestAnimationFrame(() => scrim.classList.add("is-on"));
  pageRegions.forEach((region) => region && (region.inert = true));
  document.body.classList.add("is-locked");
  $("[data-bag-close]")?.focus();
}

function closeBag() {
  if (!bag || !bag.classList.contains("is-open")) return;
  bag.classList.remove("is-open");
  bag.inert = true;
  scrim.classList.remove("is-on");
  window.setTimeout(() => (scrim.hidden = true), 300);
  pageRegions.forEach((region) => region && (region.inert = false));
  document.body.classList.remove("is-locked");
  if (bagReturnFocus instanceof HTMLElement) bagReturnFocus.focus();
}

$("[data-bag-open]")?.addEventListener("click", openBag);
$("[data-bag-close]")?.addEventListener("click", closeBag);
scrim?.addEventListener("click", closeBag);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("dialog[open]")) closeBag();
});

/* ============================================================
   CHECKOUT — validates, creates the order, hands over to Paynow
============================================================ */
const checkoutStatus = $("[data-checkout-status]");

function setCheckoutStatus(message, type = "") {
  if (!checkoutStatus) return;
  checkoutStatus.textContent = message;
  checkoutStatus.className = `form-status${type ? ` form-status--${type}` : ""}`;
}

function fieldError(input, message) {
  const field = input.closest(".field");
  let error = $(".field__error", field);

  if (!message) {
    field.classList.remove("is-invalid");
    input.removeAttribute("aria-invalid");
    error?.remove();
    return;
  }

  if (!error) {
    error = document.createElement("p");
    error.className = "field__error";
    error.id = `${input.id}-error`;
    field.appendChild(error);
    input.setAttribute("aria-describedby", error.id);
  }

  error.textContent = message;
  field.classList.add("is-invalid");
  input.setAttribute("aria-invalid", "true");
}

function validate(form, rules) {
  let firstInvalid = null;

  for (const [name, check] of Object.entries(rules)) {
    const input = form.elements[name];
    const message = check(input.value.trim());
    fieldError(input, message);
    if (message && !firstInvalid) firstInvalid = input;
  }

  firstInvalid?.focus();
  return !firstInvalid;
}

document.addEventListener("input", (event) => {
  if (event.target.closest?.(".field.is-invalid")) fieldError(event.target, "");
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

checkoutForm?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const valid = validate(checkoutForm, {
    name: (value) => (value.length < 2 ? "Enter your full name." : ""),
    email: (value) => (EMAIL.test(value) ? "" : "Enter an email like name@example.com."),
    phone: (value) => (!value || /^[+\d][\d\s()-]{6,}$/.test(value) ? "" : "Enter a phone number, or leave this empty."),
  });

  if (!valid) return;

  const button = $("[data-checkout-button]");
  button.disabled = true;
  setCheckoutStatus("Holding your items and starting Paynow…");

  const result = await store.checkout({
    customerName: checkoutForm.elements.name.value.trim(),
    customerEmail: checkoutForm.elements.email.value.trim(),
    customerPhone: checkoutForm.elements.phone.value.trim(),
  });

  if (!result.ok) {
    button.disabled = false;
    setCheckoutStatus(result.error, "error");
    // Stock may have moved (another shopper's reservation): refresh it.
    await refreshProducts({ trimBag: true });
    renderBag();
    return;
  }

  setCheckoutStatus("Taking you to Paynow…", "success");
  window.location.assign(result.browserUrl);
});

/* ============================================================
   ORDER RETURN — Paynow sends the shopper back here. The bag is
   only cleared once the server confirms the payment.
============================================================ */
const orderDialog = $("[data-order-dialog]");
let orderPollTimer = 0;

function renderOrder(state, order) {
  const number = `<span class="nowrap">${esc(order.orderNumber || "")}</span>`;
  const items = (order.items || [])
    .map(
      (item) =>
        `<li><span>${esc(item.name)}${item.size ? `, ${esc(item.size)}` : ""} × ${Number(item.quantity)}</span><span>${money(
          item.lineTotalCents / 100,
          order.currency
        )}</span></li>`
    )
    .join("");

  const summary = items
    ? `<ul class="receipt">${items}<li class="receipt__total"><span>Total</span><span>${money(order.totalCents / 100, order.currency)}</span></li></ul>`
    : "";

  const views = {
    paid: `
      <p class="order__state order__state--paid">Payment received</p>
      <h2 id="order-dialog-title">Thank you. Order ${number} is confirmed.</h2>
      ${summary}
      <p class="form-hint">Keep this order number. We'll contact you to arrange pickup or delivery.</p>
      <div class="actions"><a class="btn btn--whatsapp" target="_blank" rel="noopener" href="https://wa.me/${SELLER.whatsappNumber}?text=${encodeURIComponent(
        `Hi PeaceMagents, I've just paid for order ${order.orderNumber}.`
      )}">Message us about delivery</a><button type="button" class="btn btn--ghost" data-dialog-close>Keep shopping</button></div>`,
    pending: `
      <p class="order__state">Checking with Paynow…</p>
      <h2 id="order-dialog-title">We're confirming payment for order ${number}.</h2>
      <p class="form-hint">This usually takes a few seconds. Your order is not confirmed until Paynow tells us the payment went through.</p>
      <div class="progress" aria-hidden="true"><span></span></div>`,
    waiting: `
      <p class="order__state">Not confirmed yet</p>
      <h2 id="order-dialog-title">Paynow hasn't confirmed payment for order ${number}.</h2>
      <p class="form-hint">If you approved the payment on your phone, it can take a minute to reach us. Your items are still held and your bag is untouched. If you were charged and this doesn't update, message us with the order number.</p>
      <div class="actions"><button type="button" class="btn btn--solid" data-order-recheck>Check again</button><a class="btn btn--ghost" target="_blank" rel="noopener" href="https://wa.me/${SELLER.whatsappNumber}?text=${encodeURIComponent(
        `Hi PeaceMagents, I need help with order ${order.orderNumber}.`
      )}">Get help on WhatsApp</a></div>`,
    cancelled: `
      <p class="order__state order__state--failed">Payment not completed</p>
      <h2 id="order-dialog-title">Order ${number} was not paid, so nothing was charged.</h2>
      <p class="form-hint">Your bag is still here if you'd like to try again.</p>
      <div class="actions"><button type="button" class="btn btn--solid" data-order-retry>Back to my bag</button><button type="button" class="btn btn--ghost" data-dialog-close>Close</button></div>`,
    error: `
      <p class="order__state order__state--failed">Couldn't check the order</p>
      <h2 id="order-dialog-title">We couldn't check order ${number} right now.</h2>
      <p class="form-hint">${esc(order.error || "")} Your bag has not been changed.</p>
      <div class="actions"><button type="button" class="btn btn--solid" data-order-recheck>Check again</button></div>`,
  };

  orderDialog.innerHTML = `${closeButtonHtml("Close")}<div class="dialog__body order">${views[state]}</div>`;
  if (!orderDialog.open) orderDialog.showModal();
}

async function trackOrder(orderNumber, attempt = 0) {
  window.clearTimeout(orderPollTimer);
  if (attempt === 0) renderOrder("pending", { orderNumber });

  const order = await store.fetchOrderStatus(orderNumber);

  if (!order.ok) {
    if (order.notFound) store.clearPendingOrder();
    renderOrder("error", { orderNumber, error: order.error });
    return;
  }

  if (order.paid) {
    store.clearCart();
    store.clearPendingOrder();
    updateBagCount();
    renderOrder("paid", order);
    refreshProducts();
    return;
  }

  if (order.status === "cancelled" || order.status === "payment_failed") {
    store.clearPendingOrder();
    renderOrder("cancelled", order);
    refreshProducts();
    return;
  }

  // Still pending: poll for about a minute, then let the shopper re-check.
  if (attempt < 12 && orderDialog.open) {
    orderPollTimer = window.setTimeout(() => trackOrder(orderNumber, attempt + 1), 5000);
  } else {
    renderOrder("waiting", order);
  }
}

orderDialog?.addEventListener("click", (event) => {
  const number = store.getPendingOrder();
  if (event.target.closest("[data-order-recheck]") && number) trackOrder(number);
  if (event.target.closest("[data-order-retry]")) {
    orderDialog.close();
    openBag();
  }
});

orderDialog?.addEventListener("close", () => window.clearTimeout(orderPollTimer));

function handlePaymentReturn() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("payment") !== "return") return;

  const orderNumber = (params.get("order") || store.getPendingOrder() || "").toUpperCase();
  history.replaceState(null, "", window.location.pathname + window.location.hash);

  if (/^PM-\d{8}-[0-9A-F]{8}$/.test(orderNumber)) trackOrder(orderNumber);
}

/* ============================================================
   CONTACT — links from config, and the enquiry form
============================================================ */
function wireContactLinks(scope = document) {
  $$("[data-contact='whatsapp']", scope).forEach((el) => (el.href = `https://wa.me/${SELLER.whatsappNumber}`));
  $$("[data-contact='email']", scope).forEach((el) => (el.href = `mailto:${SELLER.email}`));
  $$("[data-contact='call']", scope).forEach((el) => (el.href = `tel:${SELLER.phone}`));
  $$("[data-contact='instagram']", scope).forEach((el) => (el.href = SELLER.instagram));
}

wireContactLinks();

const contactText = {
  whatsapp: SELLER.whatsappDisplay,
  call: SELLER.phoneDisplay,
  email: SELLER.email,
  instagram: SELLER.instagramHandle,
};
$$("[data-contact-text]").forEach((el) => (el.textContent = contactText[el.dataset.contactText] || ""));

const enquiryForm = $("[data-enquiry-form]");
const enquiryStatus = $("[data-enquiry-status]");

enquiryForm?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const valid = validate(enquiryForm, {
    name: (value) => (value.length < 2 ? "Enter your name." : ""),
    contact: (value) =>
      EMAIL.test(value) || /^[+\d][\d\s()-]{6,}$/.test(value) ? "" : "Enter an email address or phone number we can reply to.",
    message: (value) => (value.length < 5 ? "Tell us what you'd like to know." : ""),
  });

  if (!valid) return;

  const button = $("button[type=submit]", enquiryForm);
  button.disabled = true;
  enquiryStatus.textContent = "Sending…";
  enquiryStatus.className = "form-status";

  const result = await store.recordEnquiry({
    productName: "General enquiry",
    channel: "email",
    customerName: enquiryForm.elements.name.value.trim(),
    customerContact: enquiryForm.elements.contact.value.trim(),
    message: enquiryForm.elements.message.value.trim(),
    website: enquiryForm.elements.website.value,
  });

  button.disabled = false;

  if (!result.ok) {
    enquiryStatus.textContent = `${result.error} You can also reach us on WhatsApp.`;
    enquiryStatus.className = "form-status form-status--error";
    return;
  }

  enquiryForm.reset();
  enquiryStatus.textContent = "Enquiry sent. We'll reply using the contact you gave.";
  enquiryStatus.className = "form-status form-status--success";
});

/* ============================================================
   HEADER — mobile menu, and matching the section underneath
============================================================ */
const header = $("[data-header]");
const nav = $("[data-nav]");
const navToggle = $("[data-nav-toggle]");

function setNav(open) {
  nav?.classList.toggle("is-open", open);
  navToggle?.setAttribute("aria-expanded", String(open));
}

navToggle?.addEventListener("click", () => setNav(!nav.classList.contains("is-open")));
nav?.addEventListener("click", (event) => event.target.closest("a") && setNav(false));
document.addEventListener("keydown", (event) => event.key === "Escape" && setNav(false));

const tonedSections = $$("main > [data-tone], .site-footer");

let stageHeaderTone = null; // set by the stage while a card sits under the header tools

function updateHeaderTone() {
  if (!header) return;
  const probe = header.getBoundingClientRect().bottom - 8;
  let tone = "dark";

  if (stageHeaderTone) {
    if (header.dataset.tone !== stageHeaderTone) header.dataset.tone = stageHeaderTone;
    return;
  }

  for (const section of tonedSections) {
    const rect = section.getBoundingClientRect();
    if (rect.top <= probe && rect.bottom > probe) {
      tone = section.dataset.tone || "dark";
      break;
    }
  }

  if (header.dataset.tone !== tone) header.dataset.tone = tone;
}

/* ============================================================
   STAGE — the opening sequence. One scroll moves through four
   photographs; each time it settles on one, the piece in that
   photograph slides in beside it, ready to buy.

   A single requestAnimationFrame, scheduled only when the page
   scrolls or resizes, reads progress and writes transforms
   directly. With reduced motion (or no JavaScript) the same
   content is a plain, unpinned column.
============================================================ */
const stage = $("[data-stage]");
const beatsWrap = $("[data-stage-beats]");
const rail = $("[data-stage-rail]");
const stageBeats = [];

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const range = (value, a, b) => clamp((value - a) / (b - a));
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeIn = (t) => t * t * t;

const HERO_END = 0.16;
const OUTRO_START = 0.88;

function buildStage() {
  if (!stage || !beatsWrap) return;

  STAGE_BEATS.forEach((beat, index) => {
    const figure = document.createElement("figure");
    figure.className = `plate plate--${beat.shape === "wide" ? "wide" : "tall"}`;
    figure.innerHTML = `<img src="${esc(beat.image)}" alt="${esc(beat.alt)}" loading="${index === 0 ? "eager" : "lazy"}" decoding="async" />`;

    const card = document.createElement("aside");
    card.className = `stage-card stage-card--${beat.side === "left" ? "left" : "right"}`;
    card.dataset.tone = "light";
    card.hidden = true;

    const group = document.createElement("div");
    group.className = "beat";
    group.append(figure, card);
    beatsWrap.appendChild(group);

    const tick = document.createElement("li");
    rail?.appendChild(tick);

    stageBeats.push({ ...beat, figure, card, tick, ready: false, amount: -1 });
  });
}

function renderStageCards() {
  stageBeats.forEach((beat, index) => {
    const product = store.getProduct(beat.product);
    beat.ready = Boolean(product);
    beat.card.hidden = !product;
    beat.amount = -1;
    beat.tick.textContent = product ? product.name : "";

    if (!product) {
      beat.card.innerHTML = "";
      return;
    }

    const stock = availability(product);

    beat.card.setAttribute("aria-label", `${product.name}, in this photograph`);
    beat.card.innerHTML = `
      <div class="stage-card__inner" data-buy="${esc(product.slug)}">
        <p class="stage-card__count" data-k>In this photograph <span>${index + 1} of ${stageBeats.length}</span></p>
        <h2 data-k>${esc(product.name)}</h2>
        <p class="stage-card__price" data-k>${money(product.price, product.currency)}</p>
        <p class="stage-card__desc" data-k>${esc(product.description)}</p>
        <button type="button" class="stage-card__image" data-k data-open-product="${esc(product.slug)}" aria-label="View ${esc(product.name)} details">
          ${product.image ? `<img src="${esc(product.image)}" alt="${esc(product.alt)}" loading="lazy" />` : ""}
        </button>
        <p class="card__sub" data-k>
          <span>${esc(categoryLabel(product.category || "other"))}</span>
          <span class="stock stock--${stock.state}">${esc(stock.text)}</span>
        </p>
        <div data-k>${sizesHtml(product, "stage")}</div>
        <div data-k>${actionsHtml(product)}</div>
      </div>`;
  });

  scheduleFrame();
}

let frameQueued = false;

function scheduleFrame() {
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(() => {
    frameQueued = false;
    updateHeaderTone();
    if (stageLive) stageFrame();
  });
}

let stageLive = false;
const heroPlate = $("[data-plate-hero]");
const heroCopy = $("[data-stage-hero]");
const heroNodes = $$("[data-out]", heroCopy || document);
const outro = $("[data-stage-outro]");
const outroLines = $$("[data-line]", outro || document);

function stageFrame() {
  const rect = stage.getBoundingClientRect();
  const viewport = window.innerHeight;
  if (rect.bottom < -viewport || rect.top > viewport * 2) return;

  const u = clamp(-rect.top / Math.max(1, rect.height - viewport));
  const mobile = window.innerWidth < 860;
  const span = (OUTRO_START - HERO_END) / stageBeats.length;

  // Hero: type blurs away line by line, the poster eases back.
  const heroOut = range(u, 0.012, 0.1);
  const stagger = 0.4 / Math.max(1, heroNodes.length - 1);
  heroNodes.forEach((node, index) => {
    const k = clamp((heroOut - index * stagger) / 0.6);
    node.style.opacity = String(1 - k);
    node.style.filter = k > 0.001 ? `blur(${(k * 12).toFixed(2)}px)` : "none";
    node.style.transform = `translate3d(0, ${(-k * 24).toFixed(1)}px, 0)`;
  });
  heroCopy.style.visibility = heroOut >= 1 ? "hidden" : "visible";

  const heroFade = range(u, 0.09, HERO_END + 0.02);
  heroPlate.style.opacity = String(1 - heroFade);
  heroPlate.style.transform = `scale(${(1 + 0.1 * range(u, 0, HERO_END)).toFixed(4)})`;
  heroPlate.style.visibility = heroFade >= 1 ? "hidden" : "visible";

  let active = -1;

  stageBeats.forEach((beat, index) => {
    const start = HERO_END + index * span;
    const enter = easeOut(range(u, start - 0.03, start + 0.045));
    const leave = easeIn(range(u, start + span - 0.05, start + span + 0.015));
    const hold = range(u, start, start + span);
    const amount = beat.ready
      ? easeOut(range(u, start + 0.04, start + 0.085)) * (1 - easeIn(range(u, start + span - 0.085, start + span - 0.045)))
      : 0;
    const visible = enter > 0.001 && leave < 0.999;

    if (enter > 0.5 && leave < 0.5) active = index;

    // Photograph: rises in, drifts while held, lifts away.
    let x = 0;
    let y = ((1 - enter) * 34 - leave * 26) * (viewport / 100);
    let scale = 0.9 + 0.1 * enter + 0.04 * hold;

    if (amount > 0) {
      if (mobile) {
        // Fit the photograph into the space between the header and the sheet.
        const top = 84;
        const free = viewport - beat.card.offsetHeight - top - 16;
        const fit = 0.96 * Math.min(1, free / beat.figure.offsetHeight, (window.innerWidth - 32) / beat.figure.offsetWidth);
        y += (top + free / 2 - viewport / 2) * amount;
        scale *= 1 + (fit - 1) * amount;
      } else {
        x = ((beat.side === "left" ? 1 : -1) * beat.card.offsetWidth * amount) / 2;
      }
    }

    beat.figure.style.visibility = visible ? "visible" : "hidden";
    beat.figure.style.opacity = String(enter * (1 - leave));
    beat.figure.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;

    // Card: slides in from its edge (from the bottom on phones).
    if (amount !== beat.amount) {
      beat.amount = amount;
      const off = (1 - amount) * 100;
      beat.card.style.transform = mobile
        ? `translate3d(0, ${off}%, 0)`
        : `translate3d(${beat.side === "left" ? -off : off}%, 0, 0)`;
      beat.card.style.visibility = amount < 0.002 ? "hidden" : "visible";
      beat.card.inert = amount < 0.6;
      $$("[data-k]", beat.card).forEach((node, i) => {
        const t = clamp((amount - 0.3 - i * 0.05) / 0.4);
        node.style.opacity = String(t);
        node.style.transform = `translate3d(0, ${((1 - t) * 18).toFixed(1)}px, 0)`;
      });
    }

    beat.tick.classList.toggle("is-on", index === active);
  });

  // A card slides in under the header: match the header to it.
  const under = stageBeats.find((beat) => beat.amount > 0.5);
  const nextTone = under && !mobile && rect.bottom > viewport * 0.5 ? "light" : null;
  if (nextTone !== stageHeaderTone) {
    stageHeaderTone = nextTone;
    updateHeaderTone();
  }

  // Outro: the pool photograph fades up, the last line rises out of its masks.
  const outroIn = range(u, OUTRO_START, OUTRO_START + 0.05);
  const lines = range(u, OUTRO_START + 0.03, 0.985);
  outro.style.opacity = String(outroIn);
  outro.style.visibility = outroIn <= 0 ? "hidden" : "visible";
  outroLines.forEach((line, index) => {
    const t = easeOut(clamp((lines - index * 0.18) / 0.7));
    line.style.transform = `translate3d(0, ${((1 - t) * 110).toFixed(1)}%, 0)`;
  });

  rail.style.opacity = u > HERO_END - 0.02 && u < OUTRO_START ? "1" : "0";
  rail.style.setProperty("--fill", range(u, HERO_END, OUTRO_START).toFixed(4));
}

function setStageMode() {
  const live = Boolean(stage) && !reducedMotion.matches;
  if (live === stageLive) return;
  stageLive = live;
  stage?.classList.toggle("stage--live", live);

  if (!live && stage) {
    stageHeaderTone = null;
    // Hand every element back to the stylesheet.
    $$("[style]", stage).forEach((node) => node.removeAttribute("style"));
    stageBeats.forEach((beat) => {
      beat.card.inert = false;
      beat.amount = -1;
    });
  }

  scheduleFrame();
}

/* ============================================================
   FOOTER WORDMARK — sized to span the footer exactly
============================================================ */
function fitText() {
  $$("[data-fit-text]").forEach((el) => {
    const parent = el.parentElement;
    if (!parent) return;
    el.style.fontSize = "100px";
    const natural = el.offsetWidth;
    if (natural > 0) el.style.fontSize = `${(100 * parent.clientWidth) / natural}px`;
  });
}

/* ============================================================
   START
============================================================ */
buildStage();
setStageMode();
reducedMotion.addEventListener("change", setStageMode);

window.addEventListener("scroll", scheduleFrame, { passive: true });
window.addEventListener("resize", () => {
  stageBeats.forEach((beat) => (beat.amount = -1));
  fitText();
  scheduleFrame();
});

fitText();
document.fonts?.ready.then(fitText);

const yearEl = $("[data-year]");
if (yearEl) yearEl.textContent = String(new Date().getFullYear());

updateBagCount();
scheduleFrame();
initShop().then(handlePaymentReturn);

// Stock moves while a tab sits open: refresh when the shopper comes back to it.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !$("dialog[open]") && !bag?.classList.contains("is-open")) {
    refreshProducts();
  }
});
