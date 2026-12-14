import { SELLER, LOW_STOCK_THRESHOLD, MEMBERS_ONLY, CREW_SPOTS, SHOP_COLOURS } from "./config.js";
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
   The same block is used in the product dialog and Pick your peace.
============================================================ */
const CATEGORY_LABELS = {
  all: "All pieces",
  new: "New in",
  members: "Members Only",
  saved: "Saved",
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
  if (!product.allowDirectCheckout) return { state: "ask", text: "Order by enquiry" };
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
   SHOP GRID — live products, search, category, colour, sort
============================================================ */
const grid = $("[data-shop-grid]");
const shopStatus = $("[data-shop-status]");
const shopTitle = $("[data-shop-title]");
const shopMore = $("[data-shop-more]");
const coloursWrap = $("[data-colour-filters]");
const searchInput = $("[data-search]");
const readyOnly = $("[data-ready-only]");
const sortSelect = $("[data-sort]");
const FIRST_PAGE = window.innerWidth < 760 ? 12 : 20;
let activeCategory = "all";
let activeColour = "";
let searchTerm = "";
let showAll = false;
let loadFailed = false;

const HEART = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20Z"/></svg>`;

function productCard(product) {
  const stock = availability(product);
  const saved = store.getSaved().includes(product.slug);

  return `
    <article class="card">
      <div class="card__shot">
        <button type="button" class="card__frame${stock.state === "out" ? " is-out" : ""}" data-open-product="${esc(product.slug)}" aria-label="View ${esc(product.name)}">
          ${
            product.image
              ? `<img src="${esc(product.image)}" alt="${esc(product.alt)}" loading="lazy" decoding="async" />`
              : `<span class="card__noimage">Photo coming soon</span>`
          }
          ${product.tag ? `<span class="badge">${esc(product.tag)}</span>` : ""}
        </button>
        <button type="button" class="card__save" data-save="${esc(product.slug)}" aria-pressed="${saved}" aria-label="Save ${esc(product.name)}">${HEART}</button>
        <button type="button" class="card__quick" data-open-product="${esc(product.slug)}" aria-label="Choose a size for ${esc(product.name)}">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
        </button>
      </div>
      <h3>${esc(product.name)}</h3>
      <span class="price">${money(product.price, product.currency)}</span>
      ${stock.state === "in" ? "" : `<span class="stock stock--${stock.state}">${esc(stock.text)}</span>`}
    </article>`;
}

/* Every control that jumps to a filtered shop: tabs, tiles, footer, tab bar. */
document.addEventListener("click", (event) => {
  const go = event.target.closest("[data-go-filter]");
  if (!go) return;
  event.preventDefault();
  const filter = go.dataset.goFilter;
  const hash = filter === "all" ? "#shop" : `#${filter}`;
  if (window.location.hash !== hash) history.pushState(null, "", hash);
  openFilter(filter);
});

function openFilter(filter) {
  resetFilters();
  activeCategory = filter;
  renderShop();
  scrollToShop();
}

/* Every tab has its own address (/#tees, /#caps, /#crew…), so refresh,
   Back, and shared links all return to the same place. */
const FILTER_HASHES = { "#shop": "all", "#new": "new", "#tees": "tees", "#caps": "caps", "#members": "members", "#saved": "saved" };

window.addEventListener("popstate", () => {
  const { hash } = window.location;
  if (FILTER_HASHES[hash]) openFilter(FILTER_HASHES[hash]);
  else if (!hash) {
    resetFilters();
    renderShop();
    window.scrollTo({ top: 0 });
  } else if (/^#[a-z-]+$/.test(hash)) $(hash)?.scrollIntoView();
});
history.scrollRestoration = "manual"; // otherwise Back also jumps to the old scroll position

/* On arrival, land only once the products are in: they change the page height. */
function openAddress() {
  const { hash } = window.location;
  const target = FILTER_HASHES[hash] ? $("#shop") : /^#[a-z-]+$/.test(hash) ? $(hash) : null;
  if (!target) return;
  if (FILTER_HASHES[hash]) {
    activeCategory = FILTER_HASHES[hash];
    renderShop();
  }
  target.scrollIntoView({ behavior: "instant" });
}

/* One tab is highlighted: the section on screen, or the shop filter in use. */
const tabs = $$(".tabs > *");
let tabFrame = 0;

function highlightTab() {
  tabFrame = 0;
  const line = $("[data-header]").getBoundingClientRect().bottom + window.innerHeight * 0.25;
  const atEnd = window.innerHeight + window.scrollY >= root.scrollHeight - 4;
  const section = $$("main > section[id]").filter((el) => el.getBoundingClientRect().top <= line).pop();
  const id = atEnd ? "contact" : section?.id;
  const current = tabs.find((tab) =>
    ["top", "shop", undefined].includes(id) ? tab.dataset.goFilter === activeCategory : tab.getAttribute("href") === `#${id}`
  );
  if (current?.hasAttribute("aria-current")) return;
  tabs.forEach((tab) => tab.removeAttribute("aria-current"));
  if (!current) return;
  current.setAttribute("aria-current", "true");
  // Keep it in view on phones, where the bar scrolls sideways.
  const bar = current.parentElement;
  bar.scrollTo({ left: current.offsetLeft - (bar.clientWidth - current.offsetWidth) / 2, behavior: reducedMotion.matches ? "auto" : "smooth" });
}

function scheduleHighlight() {
  if (!tabFrame) tabFrame = requestAnimationFrame(highlightTab);
}
window.addEventListener("scroll", scheduleHighlight, { passive: true });
window.addEventListener("resize", scheduleHighlight);

function scrollToShop() {
  $("#shop")?.scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth" });
}

function resetFilters() {
  activeCategory = "all";
  activeColour = "";
  searchTerm = "";
  showAll = false;
  if (searchInput) searchInput.value = "";
  if (readyOnly) readyOnly.checked = false;
}

function renderColourFilters() {
  if (!coloursWrap) return;
  const stocked = SHOP_COLOURS.filter((colour) => colour.slugs.some((slug) => store.getProduct(slug)));
  coloursWrap.innerHTML = stocked
    .map(
      (colour) =>
        `<button type="button" class="swatch" data-colour="${esc(colour.key)}" aria-pressed="${colour.key === activeColour}" aria-label="${esc(colour.name)}" title="${esc(colour.name)}"></button>`
    )
    .join("");
  // Set through the DOM: the security policy blocks style attributes in markup.
  $$("[data-colour]", coloursWrap).forEach((button) =>
    button.style.setProperty("--swatch", stocked.find((colour) => colour.key === button.dataset.colour).swatch)
  );
}

coloursWrap?.addEventListener("click", (event) => {
  const key = event.target.closest("[data-colour]")?.dataset.colour;
  if (!key) return;
  activeColour = key === activeColour ? "" : key;
  renderShop();
  $(`[data-colour="${key}"]`, coloursWrap)?.focus();
});

searchInput?.addEventListener("input", () => {
  searchTerm = searchInput.value.trim().toLowerCase();
  renderShop();
  if (searchTerm && Math.abs($("#shop").getBoundingClientRect().top) > window.innerHeight * 0.4) {
    $("#shop").scrollIntoView({ behavior: "auto" });
  }
});

readyOnly?.addEventListener("change", renderShop);
sortSelect?.addEventListener("change", renderShop);
$("[data-show-all]")?.addEventListener("click", () => {
  showAll = true;
  renderShop();
  $$("[data-open-product]", grid)[FIRST_PAGE * 2]?.focus({ preventScroll: true });
});

function inCategory(product) {
  if (activeCategory === "all") return true;
  if (activeCategory === "new") return product.tag === "New" || product.tag === "Members Only";
  if (activeCategory === "members") return product.tag === "Members Only";
  if (activeCategory === "saved") return store.getSaved().includes(product.slug);
  return product.category === activeCategory;
}

const SORTS = {
  low: (a, b) => a.price - b.price,
  high: (a, b) => b.price - a.price,
  name: (a, b) => a.name.localeCompare(b.name),
};

function renderSavedCount() {
  const count = store.getSaved().filter((slug) => store.getProduct(slug)).length;
  $$("[data-saved-count]").forEach((el) => {
    el.textContent = String(count);
    el.hidden = count === 0;
  });
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-save]");
  if (!button) return;
  const slug = button.dataset.save;
  const saved = store.toggleSaved(slug);
  $$("[data-save]").forEach((el) => el.dataset.save === slug && el.setAttribute("aria-pressed", String(saved)));
  renderSavedCount();
  if (activeCategory === "saved") renderShop();
  toast(saved ? "Saved for later" : "Removed from saved");
});

function renderShop() {
  if (!grid) return;

  const all = store.getProducts();
  const colour = SHOP_COLOURS.find((item) => item.key === activeColour);
  renderColourFilters();
  renderSavedCount();
  scheduleHighlight();
  if (shopTitle) shopTitle.textContent = categoryLabel(activeCategory);
  if (shopMore) shopMore.hidden = true;

  const matches = all.filter((product) => {
    if (!inCategory(product)) return false;
    if (colour && !colour.slugs.includes(product.slug)) return false;
    if (readyOnly?.checked && !(product.allowDirectCheckout && product.stock > 0)) return false;
    if (!searchTerm) return true;
    const colours = SHOP_COLOURS.filter((item) => item.slugs.includes(product.slug)).map((item) => item.name);
    const text = `${product.name} ${product.description} ${product.category} ${product.tag} ${colours.join(" ")}`.toLowerCase();
    return searchTerm.split(/\s+/).every((word) => text.includes(word));
  });

  if (SORTS[sortSelect?.value]) matches.sort(SORTS[sortSelect.value]);

  const narrowed = activeCategory !== "all" || Boolean(colour || searchTerm || readyOnly?.checked);
  const visible = narrowed || showAll ? matches : matches.slice(0, FIRST_PAGE);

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
        <p>${!all.length ? "The next drop is being loaded in." : activeCategory === "saved" && !store.getSaved().length ? "Nothing saved yet." : "Nothing matches that."}</p>
        <p class="empty__hint">${
          all.length ? (activeCategory === "saved" ? "Tap the heart on a piece to keep it here." : "Try another colour or clear the search.") : "Check back soon, or message us to hear first."
        }</p>
        ${all.length ? `<button type="button" class="btn btn--ghost" data-clear-filters>Show everything</button>` : ""}
      </div>`;
  } else {
    grid.innerHTML = visible.map(productCard).join("");
  }

  if (shopStatus) {
    shopStatus.textContent = narrowed ? `${matches.length} of ${all.length} pieces` : `${all.length} pieces`;
  }
  if (shopMore && visible.length < matches.length) {
    shopMore.hidden = false;
    $("[data-show-all]").textContent = `Show all ${matches.length}`;
  }
}

grid?.addEventListener("click", (event) => {
  if (event.target.closest("[data-retry]")) initShop();
  if (event.target.closest("[data-clear-filters]")) {
    resetFilters();
    renderShop();
  }
});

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
  renderPeace();
  renderCrew();
}

/* Paynow checkout, or a WhatsApp order while Paynow isn't set up. */
async function applyPaymentMode() {
  let payments;
  try {
    payments = await store.paymentsEnabled();
  } catch {
    return; // the shop itself failed to load and says so
  }
  $$("[data-payments-only]").forEach((el) => (el.hidden = !payments));
  $$("[data-whatsapp-only]").forEach((el) => (el.hidden = payments));
}

$("[data-bag-whatsapp]")?.addEventListener("click", () => {
  const lines = store
    .getCart()
    .map((line) => ({ ...line, product: store.getProduct(line.slug) }))
    .filter((line) => line.product);
  if (!lines.length) return;

  const total = lines.reduce((sum, line) => sum + line.product.price * line.qty, 0);
  const list = lines.map(
    (line) => `${line.qty} x ${line.product.name}${line.size ? `, ${line.size}` : ""}: ${money(line.product.price * line.qty)}`
  );
  const message = `Hi PeaceMagents, I'd like to order:\n${list.join("\n")}\nTotal: ${money(total)}. Is everything available?`;

  store.recordEnquiry({ productName: "Bag order", channel: "whatsapp", message });
  window.open(`https://wa.me/${SELLER.whatsappNumber}?text=${encodeURIComponent(message)}`, "_blank", "noopener");
});

async function initShop() {
  applyPaymentMode();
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
        <div class="product__tools">
          <button type="button" class="btn btn--ghost" data-save="${esc(product.slug)}" aria-pressed="${store.getSaved().includes(product.slug)}">${HEART} Save</button>
          <button type="button" class="btn btn--ghost" data-share="${esc(product.slug)}">Share</button>
        </div>
        ${
          product.allowDirectCheckout
            ? ""
            : `<p class="form-hint">This piece is sold by enquiry so we can confirm sizing with you first.</p>`
        }
      </div>
      ${moreLikeHtml(product)}
    </div>`;

  productDialog.scrollTop = 0;
  if (!productDialog.open) productDialog.showModal();
}

function moreLikeHtml(product) {
  const others = store.getProducts().filter((item) => item.slug !== product.slug && item.image && availability(item).state !== "out");
  const score = (item) => (item.tag === product.tag ? 2 : 0) + (item.category === product.category ? 1 : 0);
  const picks = others.sort((a, b) => score(b) - score(a)).slice(0, 4);
  if (!picks.length) return "";

  return `
    <div class="more">
      <h3>More like this</h3>
      <div class="more__row">${picks
        .map(
          (item) =>
            `<button type="button" data-open-product="${esc(item.slug)}"><img src="${esc(item.image)}" alt="" loading="lazy" /><span>${esc(item.name)}</span></button>`
        )
        .join("")}</div>
    </div>`;
}

productDialog?.addEventListener("click", async (event) => {
  const slug = event.target.closest("[data-share]")?.dataset.share;
  if (!slug) return;
  const product = store.getProduct(slug);
  const url = `${window.location.origin}${window.location.pathname}?item=${encodeURIComponent(slug)}`;
  try {
    if (navigator.share) await navigator.share({ title: product.name, url });
    else {
      await navigator.clipboard.writeText(url);
      toast("Link copied");
    }
  } catch (error) {
    if (error.name !== "AbortError") toast("Couldn't share that link");
  }
});

/* A shared link (?item=slug) opens straight on that piece. */
function openSharedItem() {
  const slug = new URLSearchParams(window.location.search).get("item");
  if (slug) openProductDialog(slug);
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
const bagCountEls = $$("[data-bag-count]");
const pageRegions = [$("[data-header]"), $("#main"), $(".site-footer"), $("[data-tabbar]")];
let bagReturnFocus = null;

function updateBagCount(bump = false) {
  const count = store.cartItemCount();
  bagCountEls.forEach((el) => {
    el.textContent = String(count);
    if (el.classList.contains("dot-count")) el.hidden = count === 0;
    if (bump && !reducedMotion.matches) {
      el.classList.remove("is-bumped");
      void el.offsetWidth;
      el.classList.add("is-bumped");
    }
  });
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

$$("[data-bag-open]").forEach((button) => button.addEventListener("click", openBag));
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
   PICK YOUR PEACE — choose a Members Only colour: it floods the
   section from the swatch you pressed, and tints the shop.
============================================================ */
const PEACE_KEY = "pm_peace";
const peace = $("[data-peace]");
const peaceFlood = $("[data-peace-flood]");
const peaceWord = $("[data-peace-word]");
const peacePhoto = $("[data-peace-photo]");
const peaceColours = $("[data-peace-colours]");
const peaceBuy = $("[data-peace-buy]");
let peaceColour = MEMBERS_ONLY[0];

function buildPeace() {
  if (!peace) return;
  let stored = null;
  try {
    stored = localStorage.getItem(PEACE_KEY);
  } catch {
    /* start on the first colour */
  }
  peaceColour = MEMBERS_ONLY.find((colour) => colour.key === stored) || MEMBERS_ONLY[0];

  MEMBERS_ONLY.forEach((colour) => {
    const label = document.createElement("label");
    label.className = "peace__colour";
    label.title = colour.name;
    label.innerHTML = `<input type="radio" name="peace" value="${esc(colour.key)}" aria-label="${esc(colour.name)}" /><span></span>`;
    label.style.setProperty("--swatch", colour.flood);
    $("input", label).checked = colour === peaceColour;
    peaceColours.appendChild(label);
  });

  // Fetch the other photographs just before they are needed.
  new IntersectionObserver(
    (entries, observer) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      MEMBERS_ONLY.forEach((colour) => (new Image().src = colour.image));
    },
    { rootMargin: "800px" }
  ).observe(peace);

  applyPeace();
}

function applyPeace() {
  root.style.setProperty("--peace", peaceColour.flood);
  root.style.setProperty("--peace-ink", peaceColour.ink === "light" ? "#ffffff" : "#0c0d0e");
  peace.dataset.tone = peaceColour.ink === "light" ? "dark" : "paper";
  peaceWord.textContent = peaceColour.name;
  peacePhoto.src = peaceColour.image;
  renderPeace();
}

function renderPeace() {
  if (!peaceBuy) return;
  const product = store.getProduct(peaceColour.slug);
  peacePhoto.alt = product?.alt || `Members Only tee in ${peaceColour.name.toLowerCase()}`;

  if (!product) {
    peaceBuy.innerHTML = "";
    return;
  }

  peaceBuy.innerHTML = `
    <div class="peace__buy" data-buy="${esc(product.slug)}">
      <h3>${esc(product.name)}</h3>
      <p class="price">${money(product.price, product.currency)}</p>
      <p>${esc(product.description)}</p>
      ${sizesHtml(product, "peace")}
      ${actionsHtml(product)}
    </div>`;
}

peaceColours?.addEventListener("change", (event) => {
  const previous = peaceColour.flood;
  peaceColour = MEMBERS_ONLY.find((colour) => colour.key === event.target.value) || peaceColour;
  try {
    localStorage.setItem(PEACE_KEY, peaceColour.key);
  } catch {
    /* the choice just won't persist */
  }
  applyPeace();

  if (reducedMotion.matches) return;

  // The new colour grows out of the swatch over the old one.
  const area = peace.getBoundingClientRect();
  const from = event.target.getBoundingClientRect();
  const at = `${from.left + from.width / 2 - area.left}px ${from.top + from.height / 2 - area.top}px`;
  peace.style.backgroundColor = previous;
  peaceFlood.style.backgroundColor = peaceColour.flood;
  const flood = peaceFlood.animate(
    [{ clipPath: `circle(0 at ${at})` }, { clipPath: `circle(${Math.hypot(area.width, area.height)}px at ${at})` }],
    { duration: 750, easing: "cubic-bezier(0.3, 0, 0.2, 1)" }
  );
  flood.onfinish = () => {
    peace.style.backgroundColor = "";
    peaceFlood.style.backgroundColor = "";
  };
  peacePhoto.animate([{ clipPath: "inset(100% 0 0 0)" }, { clipPath: "inset(0)" }], {
    duration: 650,
    easing: "cubic-bezier(0.2, 0.7, 0.1, 1)",
  });
  peaceWord.animate([{ transform: "translateY(60%)" }, { transform: "none" }], {
    duration: 700,
    easing: "cubic-bezier(0.2, 0.7, 0.1, 1)",
  });
});

/* ============================================================
   CREW ORDER — one list for a group: tap people in the photograph,
   give each a name and size, then send it or bag what is ready.
============================================================ */
const crewPhoto = $("[data-crew-photo]");
const crewRows = $("[data-crew-rows]");
const crewStatus = $("[data-crew-status]");
const CREW_MAX = 20;
let crew = [];

function setCrewStatus(message, type = "") {
  crewStatus.textContent = message;
  crewStatus.className = `form-status${type ? ` form-status--${type}` : ""}`;
}

function buildCrew() {
  CREW_SPOTS.forEach((spot, index) => {
    const colour = MEMBERS_ONLY.find((item) => item.key === spot.colour);
    if (!colour || !crewPhoto) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "crew__spot";
    button.dataset.spot = String(index);
    button.textContent = "+";
    button.style.left = `${spot.x}%`;
    button.style.top = `${spot.y}%`;
    button.setAttribute("aria-label", `Add the ${colour.name.toLowerCase()} tee to the crew list`);
    button.hidden = true;
    crewPhoto.appendChild(button);
  });
}

function addCrewMember(slug, spot = null) {
  if (crew.length >= CREW_MAX) {
    setCrewStatus(`That's ${CREW_MAX} people. Send this list first, or message us about a bigger order.`, "error");
    return;
  }
  crew.push({ slug, size: "", name: "", spot });
  setCrewStatus("");
  renderCrew();
}

function renderCrew() {
  if (!crewRows) return;
  const products = store.getProducts().filter((product) => availability(product).state !== "out");
  crew = crew.filter((member) => products.some((product) => product.slug === member.slug));

  $$("[data-spot]", crewPhoto).forEach((button) => {
    const colour = MEMBERS_ONLY.find((item) => item.key === CREW_SPOTS[Number(button.dataset.spot)].colour);
    button.hidden = !products.some((product) => product.slug === colour.slug);
    const added = crew.some((member) => member.spot === Number(button.dataset.spot));
    button.classList.toggle("is-added", added);
    button.textContent = added ? "✓" : "+";
  });

  crewRows.innerHTML = crew
    .map((member, index) => {
      const product = store.getProduct(member.slug);
      return `
        <li class="crew__row" data-member="${index}">
          <img src="${esc(product.image)}" alt="" />
          <input class="crew__name" type="text" maxlength="40" placeholder="Name" aria-label="Name of person ${index + 1}" value="${esc(member.name)}" data-crew-field="name" />
          <button type="button" class="icon-btn" data-crew-remove aria-label="Remove person ${index + 1}">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
          </button>
          <select class="crew__product" aria-label="Piece for person ${index + 1}" data-crew-field="slug">${products
            .map((item) => `<option value="${esc(item.slug)}"${item.slug === member.slug ? " selected" : ""}>${esc(item.name)}</option>`)
            .join("")}</select>
          <select aria-label="Size for person ${index + 1}" data-crew-field="size">${
            product.sizes.length > 1 ? `<option value="">Size</option>` : ""
          }${product.sizes
            .map((size) => `<option${size === member.size ? " selected" : ""}>${esc(size)}</option>`)
            .join("")}</select>
        </li>`;
    })
    .join("");

  const total = crew.reduce((sum, member) => sum + store.getProduct(member.slug).price, 0);
  $("[data-crew-count]").textContent = crew.length ? `${crew.length} ${crew.length === 1 ? "person" : "people"}` : "Nobody yet";
  $("[data-crew-total]").textContent = money(total);
  $("[data-crew-send]").disabled = !crew.length;
  $("[data-crew-bag]").disabled = !crew.some((member) => store.getProduct(member.slug).allowDirectCheckout);
}

crewPhoto?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-spot]");
  if (!button) return;
  const spot = Number(button.dataset.spot);
  if (crew.some((member) => member.spot === spot)) {
    crew = crew.filter((member) => member.spot !== spot);
    renderCrew();
  } else {
    addCrewMember(MEMBERS_ONLY.find((item) => item.key === CREW_SPOTS[spot].colour).slug, spot);
  }
});

$("[data-crew-add]")?.addEventListener("click", () => {
  const first = store.getProducts().find((product) => availability(product).state !== "out");
  if (!first) return;
  addCrewMember(first.slug);
  $("[data-member]:last-child [data-crew-field=name]", crewRows)?.focus();
});

crewRows?.addEventListener("input", (event) => {
  const field = event.target.dataset.crewField;
  const member = crew[Number(event.target.closest("[data-member]")?.dataset.member)];
  if (!field || !member) return;
  member[field] = event.target.value;
  if (field === "slug") {
    const index = crew.indexOf(member);
    member.spot = null;
    member.size = "";
    renderCrew();
    $(`[data-member="${index}"] [data-crew-field=slug]`, crewRows)?.focus();
  }
});

crewRows?.addEventListener("click", (event) => {
  if (!event.target.closest("[data-crew-remove]")) return;
  crew.splice(Number(event.target.closest("[data-member]").dataset.member), 1);
  renderCrew();
  $("[data-crew-add]").focus();
});

function crewSize(member) {
  const { sizes } = store.getProduct(member.slug);
  return sizes.length > 1 ? member.size : sizes[0];
}

$("[data-crew-send]")?.addEventListener("click", () => {
  const missing = crew.findIndex((member) => !crewSize(member));
  if (missing >= 0) {
    setCrewStatus(`Choose a size for person ${missing + 1}.`, "error");
    $(`[data-member="${missing}"] [data-crew-field=size]`, crewRows)?.focus();
    return;
  }

  const lines = crew.map((member, index) => {
    const product = store.getProduct(member.slug);
    return `${index + 1}. ${member.name.trim() || `Person ${index + 1}`}: ${product.name}, size ${crewSize(member)}`;
  });
  const message = `Hi PeaceMagents, here's our crew order:\n${lines.join("\n")}\nTotal: ${$("[data-crew-total]").textContent}. Is everything available?`;

  store.recordEnquiry({ productName: "Crew order", channel: "whatsapp", message });
  window.open(`https://wa.me/${SELLER.whatsappNumber}?text=${encodeURIComponent(message)}`, "_blank", "noopener");
  setCrewStatus("WhatsApp is open with your list. Press send there to finish.", "success");
});

$("[data-crew-bag]")?.addEventListener("click", () => {
  const ready = crew.filter((member) => store.getProduct(member.slug).allowDirectCheckout);
  const missing = ready.find((member) => !crewSize(member));
  if (missing) {
    const index = crew.indexOf(missing);
    setCrewStatus(`Choose a size for person ${index + 1}.`, "error");
    $(`[data-member="${index}"] [data-crew-field=size]`, crewRows)?.focus();
    return;
  }

  const added = ready.filter((member) => store.addToCart(member.slug, crewSize(member), 1).ok);
  crew = crew.filter((member) => !added.includes(member));
  updateBagCount(true);
  renderCrew();
  setCrewStatus(
    crew.length
      ? `${added.length} added to your bag. The rest are sold by enquiry or out of stock: send them on WhatsApp.`
      : `${added.length} added to your bag.`,
    "success"
  );
});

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
buildPeace();
buildCrew();
window.addEventListener("resize", fitText);

fitText();
document.fonts?.ready.then(fitText);

const yearEl = $("[data-year]");
if (yearEl) yearEl.textContent = String(new Date().getFullYear());

updateBagCount();
initShop().then(() => {
  openAddress();
  openSharedItem();
  handlePaymentReturn();
});

// Stock moves while a tab sits open: refresh when the shopper comes back to it.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !$("dialog[open]") && !bag?.classList.contains("is-open")) {
    refreshProducts();
  }
});
