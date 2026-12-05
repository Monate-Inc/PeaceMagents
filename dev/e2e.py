"""
End-to-end browser checks against the local preview server.

    npm run preview            # in one terminal
    python3 dev/e2e.py         # in another (needs: pip install playwright pillow python-barcode)

Drives the real storefront and admin pages in Chrome: shopping journey,
checkout paid / cancelled / abandoned, both themes, reduced motion,
six screen widths, and the admin barcode flow using a generated photo
of an EAN-13 barcode. Prints one line per check and exits non-zero on
any failure.
"""

import os
import sys
import tempfile

import barcode
from barcode.writer import ImageWriter
from PIL import Image, ImageFilter
from playwright.sync_api import sync_playwright

BASE = os.environ.get("PREVIEW_URL", "http://localhost:4173")
CHROME = os.environ.get("CHROME_PATH", "/usr/bin/google-chrome")
results = []


def check(name, condition, detail=""):
    results.append(bool(condition))
    print(f"{'PASS' if condition else 'FAIL'}  {name}{'  [' + str(detail) + ']' if detail and not condition else ''}")


def full_code(first12):
    return barcode.get("ean13", first12).get_fullcode()


def barcode_photo(code, folder):
    """A barcode label photographed slightly rotated and soft, on a larger background."""
    raw = os.path.join(folder, f"raw_{code}")
    barcode.get("ean13", code[:12], writer=ImageWriter()).save(raw, {"module_width": 0.5, "module_height": 22, "quiet_zone": 8})
    label = Image.open(raw + ".png").convert("RGB")
    photo = Image.new("RGB", (1600, 1200), (196, 188, 176))
    label = label.rotate(4, expand=True, fillcolor=(196, 188, 176))
    photo.paste(label, ((1600 - label.width) // 2, (1200 - label.height) // 2))
    photo = photo.filter(ImageFilter.GaussianBlur(0.8))
    path = os.path.join(folder, f"photo_{code}.jpg")
    photo.save(path, quality=80)
    return path


def new_page(browser, width=1280, height=860, theme="light", reduced=False):
    context = browser.new_context(
        viewport={"width": width, "height": height},
        color_scheme=theme,
        reduced_motion="reduce" if reduced else "no-preference",
    )
    page = context.new_page()
    page.errors = []
    page.on("console", lambda m: page.errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: page.errors.append(f"pageerror: {e}"))
    return page


def overflow(page):
    return page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")


def card(page, name):
    return page.locator("[data-shop-grid] .card", has=page.get_by_role("heading", name=name, exact=True))


def storefront(browser):
    page = new_page(browser)
    page.goto(BASE, wait_until="networkidle")
    page.locator("#shop").scroll_into_view_if_needed()

    check("shop renders all 14 seeded products", page.locator("[data-shop-grid] .card").count() == 14)
    check("status line reports the count", "14 pieces" in page.locator("[data-shop-status]").inner_text())

    jersey = card(page, "Worldwide No.10 Jersey")
    jersey.get_by_role("button", name="Add to bag").click()
    check("adding without a size shows 'Choose a size'", jersey.get_by_text("Choose a size").is_visible())
    check("bag stays empty when no size is chosen", page.locator("[data-bag-count]").inner_text() == "0")

    jersey.locator("label.size", has_text="M").first.click()
    jersey.get_by_role("button", name="Add to bag").click()
    check("adding with size M puts 1 in the bag", page.locator("[data-bag-count]").inner_text() == "1")
    check("toast confirms the add with its size", "Added Worldwide No.10 Jersey, size M" in page.locator("[data-toast]").text_content())

    check("sold-out product has a disabled 'Sold out' button", card(page, "Camo Sleeve Raglan").get_by_role("button", name="Sold out").is_disabled())
    claw = card(page, "Chrome Claw Tee")
    check("enquiry-only product has no Add to bag", claw.get_by_role("button", name="Add to bag").count() == 0 and claw.get_by_role("button", name="Enquire to buy").count() == 1)

    # Stock limit: Orbit Logo Tee — Black has 2 in stock.
    card(page, "Orbit Logo Tee — Black").locator("[data-open-product]").click()
    dialog = page.locator("[data-product-dialog]")
    dialog.locator("label.size", has_text="L").first.click()
    for _ in range(4):
        dialog.get_by_role("button", name="One more").click()
    check("quantity stepper stops at available stock (2)", dialog.locator("[data-qty-value]").inner_text() == "2")
    dialog.get_by_role("button", name="Add to bag").click()
    check("bag holds 3 units after adding 2 more", page.locator("[data-bag-count]").inner_text() == "3")
    card(page, "Orbit Logo Tee — Black").locator("label.size", has_text="S").first.click()
    card(page, "Orbit Logo Tee — Black").get_by_role("button", name="Add to bag").click()
    check("cannot add beyond stock across sizes", page.locator("[data-bag-count]").inner_text() == "3" and "already in your bag" in page.locator("[data-toast]").text_content())

    # Search and filter
    page.locator("[data-search]").fill("cap")
    check("search 'cap' finds the 2 caps", page.locator("[data-shop-grid] .card").count() == 2)
    page.locator("[data-search]").fill("zzzz")
    check("search with no match shows an empty state", page.get_by_text("Nothing matches that.").is_visible())
    page.get_by_role("button", name="Show everything").click()
    page.locator("[data-filter=caps]").click()
    check("Caps filter shows 2 products", page.locator("[data-shop-grid] .card").count() == 2)
    page.locator("[data-filter=all]").click()

    # Enquire
    card(page, "Sage Wash Graphic Tee").locator("label.size", has_text="XL").first.click()
    card(page, "Sage Wash Graphic Tee").get_by_role("button", name="Enquire").click()
    href = page.locator("[data-enquire-dialog] [data-channel=whatsapp]").get_attribute("href")
    check("WhatsApp link uses digits-only number, product and size", href.startswith("https://wa.me/263783057337?text=") and "Sage%20Wash%20Graphic%20Tee%2C%20size%20XL" in href, href)
    page.locator("[data-enquire-dialog] [data-dialog-close]").click()

    # Bag
    page.locator("[data-bag-open]").click()
    check("bag lists 2 lines", page.locator("[data-bag-lines] .line").count() == 2)
    check("subtotal is $45", page.locator("[data-bag-subtotal]").text_content() == "$45")
    check("page behind the bag is inert", page.evaluate("document.querySelector('#main').inert"))

    page.get_by_role("button", name="Pay with Paynow").click()
    check("empty checkout shows field errors", page.get_by_text("Enter your full name.").is_visible() and page.get_by_text("Enter an email like name@example.com.").is_visible())
    page.locator("#co-name").fill("Tari Moyo")
    page.locator("#co-email").fill("tari@example")
    page.get_by_role("button", name="Pay with Paynow").click()
    check("invalid email is rejected", page.get_by_text("Enter an email like name@example.com.").is_visible())
    page.locator("#co-email").fill("tari@example.com")

    # Abandon: return without paying -> must not show as paid
    page.get_by_role("button", name="Pay with Paynow").click()
    page.wait_for_url("**/dev-paynow**")
    page.locator("#leave").click()
    page.wait_for_selector("[data-order-dialog][open]")
    text = page.locator("[data-order-dialog]").inner_text()
    check("returning without paying shows 'confirming', never 'paid'", "We're confirming payment" in text and "Payment received" not in text)
    check("bag is kept while payment is unconfirmed", page.locator("[data-bag-count]").inner_text() == "3")
    page.locator("[data-order-dialog] [data-dialog-close]").click()

    # Cancel
    page.goto(BASE, wait_until="networkidle")
    page.locator("[data-bag-open]").click()
    page.locator("#co-name").fill("Tari Moyo")
    page.locator("#co-email").fill("tari@example.com")
    page.get_by_role("button", name="Pay with Paynow").click()
    page.locator("[data-checkout-status]", has_text="Insufficient available stock").wait_for()
    check("stock held by the abandoned order blocks a second checkout", True)
    check("bag is trimmed to what is still available", page.locator("[data-bag-count]").inner_text() == "1")
    page.get_by_role("button", name="Pay with Paynow").click()
    page.wait_for_url("**/dev-paynow**")
    page.locator("#cancel").click()
    page.wait_for_selector("[data-order-dialog][open]")
    check("cancelled payment says nothing was charged", "was not paid, so nothing was charged" in page.locator("[data-order-dialog]").inner_text())
    check("bag is kept after a cancelled payment", page.locator("[data-bag-count]").inner_text() == "1")
    check("return URL is cleaned from the address bar", "payment=return" not in page.url)
    page.get_by_role("button", name="Back to my bag").click()

    # Pay
    page.locator("#co-name").fill("Tari Moyo")
    page.locator("#co-email").fill("tari@example.com")
    page.locator("#co-phone").fill("+263 77 123 4567")
    page.get_by_role("button", name="Pay with Paynow").click()
    page.wait_for_url("**/dev-paynow**")
    page.locator("#pay").click()
    page.wait_for_selector("[data-order-dialog][open]")
    text = page.locator("[data-order-dialog]").inner_text()
    check("paid order shows confirmation with order number and total", "Payment received" in text and "PM-" in text and "$15" in text, text)
    check("bag is cleared only after payment is confirmed", page.locator("[data-bag-count]").inner_text() == "0")
    page.locator("[data-order-dialog] [data-dialog-close]").first.click()

    # Enquiry form
    page.locator("#contact").scroll_into_view_if_needed()
    page.get_by_role("button", name="Send enquiry").click()
    check("empty enquiry form shows errors", page.get_by_text("Enter your name.").is_visible())
    page.locator("#enq-name").fill("Rudo")
    page.locator("#enq-contact").fill("rudo@example.com")
    page.locator("#enq-message").fill("Do you do bulk orders for a dance crew?")
    page.get_by_role("button", name="Send enquiry").click()
    page.get_by_text("Enquiry sent.").wait_for()
    check("enquiry form sends and confirms", True)

    # Theme
    page.locator("[data-theme-toggle]").click()
    check("theme toggle switches to dark", page.evaluate("document.documentElement.dataset.theme") == "dark")
    page.reload(wait_until="domcontentloaded")
    check("theme choice persists across reloads", page.evaluate("document.documentElement.dataset.theme") == "dark")
    unexpected = [e for e in page.errors if "400" not in e]  # the refused checkout above is a deliberate 400
    check("storefront: no unexpected console errors", not unexpected, unexpected[:3])
    page.context.close()

    # First visit follows the operating system, set before first paint
    page = new_page(browser, theme="dark")
    page.add_init_script("window.__themeAtFirstScript = null; new MutationObserver(() => {}).observe(document, {childList:true});")
    page.goto(BASE, wait_until="domcontentloaded")
    check("first visit follows OS dark preference", page.evaluate("document.documentElement.dataset.theme") == "dark")
    page.context.close()

    # Reduced motion
    page = new_page(browser, reduced=True)
    page.goto(BASE, wait_until="networkidle")
    check("reduced motion: opening sequence is not pinned", page.evaluate("!document.querySelector('[data-stage]').classList.contains('stage--live')"))
    check("reduced motion: all three feature cards are visible", page.locator(".stage-card:visible").count() == 3)
    check("reduced motion: no sideways scroll", overflow(page) == 0)
    page.context.close()

    # Widths x themes
    for width, height in [(360, 740), (390, 844), (768, 1024), (1024, 768), (1280, 800), (1920, 1080)]:
        for theme in ("light", "dark"):
            page = new_page(browser, width, height, theme)
            page.goto(BASE, wait_until="networkidle")
            worst = 0
            total = page.evaluate("document.documentElement.scrollHeight")
            for step in range(0, 21):
                page.evaluate(f"window.scrollTo(0, {total * step / 20})")
                page.wait_for_timeout(60)
                worst = max(worst, overflow(page))
            check(f"no sideways scroll at {width}px, {theme}", worst == 0 and not page.errors, f"overflow {worst}, {page.errors[:2]}")
            page.context.close()


def admin(browser, folder):
    page = new_page(browser, 1280, 900)
    page.goto(BASE + "/admin", wait_until="networkidle")
    check("admin: signed-out visitor sees only the sign-in form", page.locator("[data-admin-gate]").is_visible() and not page.locator("[data-admin-dashboard]").is_visible())

    status = page.request.get(BASE + "/api/admin/products").status
    check("admin API rejects requests without a session (401)", status == 401, status)

    page.locator("#admin-email").fill("admin@peacemagents.test")
    page.locator("#admin-password").fill("wrong")
    page.get_by_role("button", name="Sign in").click()
    page.get_by_text("Invalid login credentials").wait_for()
    check("admin: wrong password is refused", not page.locator("[data-admin-dashboard]").is_visible())

    page.locator("#admin-password").fill("preview")
    page.get_by_role("button", name="Sign in").click()
    page.locator("[data-admin-dashboard]").wait_for()
    page.wait_for_function("document.querySelector('[data-stat=onhand]').textContent !== '–'")
    on_hand_start = int(page.locator("[data-stat=onhand]").inner_text())
    check("admin: dashboard shows units in stock", on_hand_start > 0, on_hand_start)
    check("admin: 'gone out' counts the online sale", int(page.locator("[data-stat=out]").inner_text()) >= 1)

    # Scan a photo of an unknown barcode -> new product
    code = full_code("600123456789")
    page.locator("[data-scan-photo]").set_input_files(barcode_photo(code, folder))
    page.get_by_role("heading", name="New barcode").wait_for(timeout=15000)
    check("photo of a barcode is decoded to its number", code in page.locator("[data-scan-result]").inner_text())
    page.get_by_role("button", name="Add as a new product").click()
    check("new-product form is prefilled with the scanned barcode", page.locator("#p-barcode").input_value() == code)
    page.locator("#p-name").fill("Test Drop Hoodie")
    page.locator("#p-price").fill("35")
    page.locator("#p-stock").fill("5")
    page.locator("#p-category").select_option("hoodies")
    page.locator("#p-sizes").fill("M, L")
    page.locator("#p-barcode-size").fill("M")
    page.get_by_role("button", name="Add product", exact=True).click()
    page.get_by_text("Added Test Drop Hoodie with 5 in stock and linked its barcode.").wait_for()
    check("product is created from a scan with starting stock", int(page.locator("[data-stat=onhand]").inner_text()) == on_hand_start + 5)

    # Scan again -> stock in 3
    page.locator("#tab-scan").click()
    page.locator("[data-scan-photo]").set_input_files(barcode_photo(code, folder))
    page.get_by_role("heading", name="Test Drop Hoodie").wait_for(timeout=15000)
    check("re-scanning finds the product, its size and stock", "Size M" in page.locator("[data-scan-result]").inner_text() and "5 in stock" in page.locator("[data-scan-result]").inner_text())
    page.locator("#scan-qty").fill("3")
    page.get_by_role("button", name="Add to stock").click()
    page.get_by_text("Added 3 × Test Drop Hoodie. Now 8 in stock.").first.wait_for()
    check("scan in: +3 gives 8 in stock", True)

    # Stock out by typed number
    page.locator("[data-scan-mode=out]").click()
    page.locator("#scan-code").fill(code)
    page.get_by_role("button", name="Look up").click()
    page.get_by_role("button", name="Take out of stock").wait_for()
    page.locator("#scan-qty").fill("2")
    page.locator("#scan-reason").select_option("sold-in-store")
    page.get_by_role("button", name="Take out of stock").click()
    page.get_by_text("Took out 2 × Test Drop Hoodie. Now 6 in stock.").first.wait_for()
    check("scan out: −2 (sold in store) gives 6 in stock", True)

    page.locator("#scan-code").fill(code)
    page.get_by_role("button", name="Look up").click()
    page.get_by_role("button", name="Take out of stock").wait_for()
    page.evaluate("document.querySelector('#scan-qty').max = 999")
    page.locator("#scan-qty").fill("50")
    page.get_by_role("button", name="Take out of stock").click()
    page.get_by_text("Only 6 in stock").wait_for()
    check("cannot take out more than is in stock", True)
    page.get_by_role("button", name="Scan something else").click()

    # Link a second barcode to an existing product
    second = full_code("590123412345")
    page.locator("#scan-code").fill(second)
    page.get_by_role("button", name="Look up").click()
    page.get_by_role("heading", name="New barcode").wait_for()
    page.locator("#link-product").select_option(label="PM Camo Snapback")
    page.get_by_role("button", name="Link barcode").click()
    page.get_by_role("heading", name="PM Camo Snapback").wait_for()
    check("an unknown barcode can be linked to an existing product", True)

    # Ledger and stock table
    page.locator("#tab-ledger").click()
    ledger = page.locator("[data-ledger-body]").inner_text()
    check("ledger records scan in, scan out and the online sale", "New delivery (scanned)" in ledger and "Sold in store" in ledger and "Sold online (Paynow)" in ledger)
    page.locator("[data-ledger-filter=out]").click()
    check("ledger 'Out' filter hides stock that came in", "New delivery" not in page.locator("[data-ledger-body]").inner_text())

    page.locator("#tab-inventory").click()
    page.locator("[data-inventory-search]").fill("hoodie")
    row = page.locator("[data-inventory-body] tr")
    cells = row.locator("td").all_inner_texts()
    check("stock table shows in stock 6, came in 8, went out 2", cells[2].strip() == "6" and cells[4].strip() == "8" and cells[5].strip() == "2", cells)
    row.get_by_role("button", name="Add one Test Drop Hoodie to stock").click()
    page.get_by_text("Test Drop Hoodie: added 1.").wait_for()
    page.locator("[data-inventory-body] tr").get_by_role("button", name="Hide").click()
    page.get_by_text("Test Drop Hoodie is now hidden from the shop.").wait_for()
    check("quick +1 and hide-from-shop work", True)

    # Orders and enquiries
    page.locator("#tab-orders").click()
    orders = page.locator("[data-orders-body]").inner_text()
    check("orders tab lists the paid order with items and customer", "Worldwide No.10 Jersey (M) × 1" in orders and "tari@example.com" in orders and "Paid" in orders, orders)
    page.locator("[data-order-filter=all]").click()
    check("'All' also shows the cancelled and unpaid orders", "Cancelled" in page.locator("[data-orders-body]").inner_text() and "Awaiting payment" in page.locator("[data-orders-body]").inner_text())
    page.locator("#tab-enquiries").click()
    enquiries = page.locator("[data-enquiries-body]").inner_text()
    check("enquiries tab shows the contact-form enquiry", "General enquiry" in enquiries and "rudo@example.com" in enquiries)
    page.locator("[data-enquiries-body] select").first.select_option("contacted")
    page.get_by_text("Enquiry marked contacted.").wait_for()
    check("enquiry status can be updated", True)

    check("admin: no console errors", not [e for e in page.errors if "400" not in e and "401" not in e], page.errors[:3])

    # Sign out
    page.get_by_role("button", name="Sign out").click()
    check("sign out returns to the gate", page.locator("[data-admin-gate]").is_visible())
    page.context.close()

    # Storefront reflects admin changes
    page = new_page(browser)
    page.goto(BASE, wait_until="networkidle")
    check("hidden product does not appear in the shop", page.get_by_role("heading", name="Test Drop Hoodie").count() == 0)
    page.context.close()

    # Admin on a phone, both themes
    for theme in ("light", "dark"):
        page = new_page(browser, 390, 844, theme)
        page.goto(BASE + "/admin", wait_until="networkidle")
        page.locator("#admin-email").fill("admin@peacemagents.test")
        page.locator("#admin-password").fill("preview")
        page.get_by_role("button", name="Sign in").click()
        page.locator("[data-admin-dashboard]").wait_for()
        worst = overflow(page)
        for tab in ("inventory", "product", "ledger", "orders", "enquiries", "scan"):
            page.locator(f"#tab-{tab}").click()
            page.wait_for_timeout(120)
            worst = max(worst, overflow(page))
        check(f"admin fits a 390px phone on every tab, {theme}", worst == 0, worst)
        page.context.close()


with sync_playwright() as p, tempfile.TemporaryDirectory() as folder:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    storefront(browser)
    admin(browser, folder)
    browser.close()

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
