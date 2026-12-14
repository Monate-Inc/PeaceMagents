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
import re
import sys
import tempfile

import barcode
from barcode.writer import ImageWriter
from PIL import Image, ImageFilter
from playwright.sync_api import sync_playwright

BASE = os.environ.get("PREVIEW_URL", "http://localhost:4173")
CHROME = os.environ.get("CHROME_PATH", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" if sys.platform == "darwin" else "/usr/bin/google-chrome")
with open(os.path.join(os.path.dirname(__file__), "../js/config.js")) as config:
    WHATSAPP = re.search(r'whatsappNumber: "(\d+)"', config.read()).group(1)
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


def open_item(page, name):
    card(page, name).locator("[data-open-product]").first.click()
    return page.locator("[data-product-dialog]")


def close_item(page):
    page.locator("[data-product-dialog] [data-dialog-close]").click()


def storefront(browser):
    page = new_page(browser)
    page.goto(BASE, wait_until="networkidle")
    page.locator("#shop").scroll_into_view_if_needed()

    check("shop opens on the first 20 pieces", page.locator("[data-shop-grid] .card").count() == 20)
    page.locator("[data-show-all]").click()
    check("'Show all' reveals all 27", page.locator("[data-shop-grid] .card").count() == 27)
    check("status line reports the count", "27 pieces" in page.locator("[data-shop-status]").inner_text())
    check("every tee is $15", page.evaluate("fetch('/rest/v1/products').then(r => r.json()).then(all => all.filter(p => p.category === 'tees').every(p => p.price_cents === 1500))"))

    dialog = open_item(page, "Worldwide No.10 Jersey")
    dialog.get_by_role("button", name="Add to bag").click()
    check("adding without a size shows 'Choose a size'", dialog.get_by_text("Choose a size").is_visible())
    check("bag stays empty when no size is chosen", page.locator(".bag-btn [data-bag-count]").inner_text() == "0")

    dialog.locator("label.size", has_text="M").first.click()
    dialog.get_by_role("button", name="Add to bag").click()
    check("adding with size M puts 1 in the bag", page.locator(".bag-btn [data-bag-count]").inner_text() == "1")
    check("toast confirms the add with its size", "Added Worldwide No.10 Jersey, size M" in page.locator("[data-toast]").text_content())

    dialog = open_item(page, "Camo Sleeve Raglan")
    check("sold-out product has a disabled 'Sold out' button", dialog.get_by_role("button", name="Sold out").is_disabled())
    close_item(page)
    for name in ("Chrome Claw Tee", "Members Only Tee — Pink"):
        dialog = open_item(page, name)
        check(f"enquiry-only {name} has no Add to bag", dialog.get_by_role("button", name="Add to bag").count() == 0 and dialog.get_by_role("button", name="Enquire to buy").count() == 1)
        close_item(page)

    # Stock limit: Orbit Logo Tee — Black has 2 in stock.
    dialog = open_item(page, "Orbit Logo Tee — Black")
    dialog.locator("label.size", has_text="L").first.click()
    for _ in range(4):
        dialog.get_by_role("button", name="One more").click()
    check("quantity stepper stops at available stock (2)", dialog.locator("[data-qty-value]").inner_text() == "2")
    dialog.get_by_role("button", name="Add to bag").click()
    check("bag holds 3 units after adding 2 more", page.locator(".bag-btn [data-bag-count]").inner_text() == "3")
    dialog = open_item(page, "Orbit Logo Tee — Black")
    dialog.locator("label.size", has_text="S").first.click()
    dialog.get_by_role("button", name="Add to bag").click()
    check("cannot add beyond stock across sizes", page.locator(".bag-btn [data-bag-count]").inner_text() == "3" and "already in your bag" in page.locator("[data-toast]").text_content())
    close_item(page)

    # Search and filter
    page.locator("[data-search]").fill("cap wing")
    check("search matches every word, in any order", page.locator("[data-shop-grid] .card").count() == 2)
    page.locator("[data-search]").fill("zzzz")
    check("search with no match shows an empty state", page.get_by_text("Nothing matches that.").is_visible())
    page.get_by_role("button", name="Show everything").click()
    page.locator(".tabs [data-go-filter=caps]").click()
    check("Caps filter shows 2 products", page.locator("[data-shop-grid] .card").count() == 2)
    page.locator(".tabs [data-go-filter=members]").click()
    check("Members Only tab shows the 8 colours", page.locator("[data-shop-grid] .card").count() == 8)
    page.locator(".tabs [data-go-filter=all]").click()
    page.locator("[data-colour=purple]").click()
    check("colour filter narrows the shop", page.locator("[data-shop-grid] h3").all_inner_texts() == ["Members Only Tee — Purple"])
    page.locator("[data-colour=purple]").click()
    page.locator("[data-ready-only]").check()
    check("'Ready to buy now' hides sold-out and enquiry pieces", page.locator("[data-shop-grid] .card").count() == 12)
    page.locator("[data-sort]").select_option("low")
    check("sorting by price puts the $5 caps first", page.locator("[data-shop-grid] .price").first.inner_text() == "$5")
    page.locator("[data-sort]").select_option("featured")

    # Saved
    page.locator(".tabs [data-go-filter=all]").click()
    card(page, "Sage Wash Graphic Tee").locator("[data-save]").click()
    page.reload(wait_until="networkidle")
    page.locator(".shop-header [data-go-filter=saved]").click()
    check("saved pieces survive a reload", page.locator("[data-shop-grid] h3").all_inner_texts() == ["Sage Wash Graphic Tee"])
    page.locator(".tabs [data-go-filter=all]").click()

    # Pick your peace
    page.locator("[data-peace-colours] input[value=brown]").click()
    check("picking a colour changes the piece and tints the shop", "Brown" in page.locator("[data-peace-buy]").inner_text() and page.evaluate("document.documentElement.style.getPropertyValue('--peace')") == "#674c2c")

    # Crew order
    page.locator("[data-spot='5']").click()
    page.locator("[data-spot='6']").click()
    check("tapping two people lists two tees at $30", page.locator("[data-member]").count() == 2 and page.locator("[data-crew-total]").inner_text() == "$30")
    page.locator("[data-crew-send]").click()
    check("crew list asks for missing sizes", "Choose a size for person 1." in page.locator("[data-crew-status]").inner_text())
    for row, name in ((0, "Tari <b>"), (1, "Rudo")):
        page.locator(f"[data-member='{row}'] [data-crew-field=name]").fill(name)
        page.locator(f"[data-member='{row}'] [data-crew-field=size]").select_option("L")
    page.evaluate("window.open = (url) => { window.__opened = url; }")
    page.locator("[data-crew-send]").click()
    opened = page.evaluate("decodeURIComponent(window.__opened || '')")
    check("crew list reaches WhatsApp with names, sizes and total", "Tari <b>: Members Only Tee — Pink, size L" in opened and "Total: $30" in opened, opened)
    page.locator("[data-crew-add]").click()
    check("names are shown as text, not markup", page.locator("[data-member='0'] [data-crew-field=name]").input_value() == "Tari <b>")
    page.locator("[data-member='2'] [data-crew-field=slug]").select_option("wanted-mugshot-tee")
    page.locator("[data-member='2'] [data-crew-field=size]").select_option("M")
    page.locator("[data-crew-bag]").click()
    check("'Add ready pieces' bags only what can be bought now", page.locator(".bag-btn [data-bag-count]").inner_text() == "4" and page.locator("[data-member]").count() == 2)
    page.locator("[data-bag-open]").first.click()
    page.locator("[data-line][data-slug=wanted-mugshot-tee] [data-line-remove]").click()
    page.locator("[data-bag-close]").click()

    # Enquire
    dialog = open_item(page, "Sage Wash Graphic Tee")
    dialog.locator("label.size", has_text="XL").first.click()
    dialog.get_by_role("button", name="Enquire").click()
    href = page.locator("[data-enquire-dialog] [data-channel=whatsapp]").get_attribute("href")
    check("WhatsApp link uses digits-only number, product and size", href.startswith(f"https://wa.me/{WHATSAPP}?text=") and "Sage%20Wash%20Graphic%20Tee%2C%20size%20XL" in href, href)
    page.locator("[data-enquire-dialog] [data-dialog-close]").click()

    # Bag
    page.locator(".bag-btn").click()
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
    check("bag is kept while payment is unconfirmed", page.locator(".bag-btn [data-bag-count]").inner_text() == "3")
    page.locator("[data-order-dialog] [data-dialog-close]").click()

    # Cancel
    page.goto(BASE, wait_until="networkidle")
    page.locator(".bag-btn").click()
    page.locator("#co-name").fill("Tari Moyo")
    page.locator("#co-email").fill("tari@example.com")
    page.get_by_role("button", name="Pay with Paynow").click()
    page.locator("[data-checkout-status]", has_text="Insufficient available stock").wait_for()
    check("stock held by the abandoned order blocks a second checkout", True)
    check("bag is trimmed to what is still available", page.locator(".bag-btn [data-bag-count]").inner_text() == "1")
    page.get_by_role("button", name="Pay with Paynow").click()
    page.wait_for_url("**/dev-paynow**")
    page.locator("#cancel").click()
    page.wait_for_selector("[data-order-dialog][open]")
    check("cancelled payment says nothing was charged", "was not paid, so nothing was charged" in page.locator("[data-order-dialog]").inner_text())
    check("bag is kept after a cancelled payment", page.locator(".bag-btn [data-bag-count]").inner_text() == "1")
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
    check("bag is cleared only after payment is confirmed", page.locator(".bag-btn [data-bag-count]").inner_text() == "0")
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
    page.locator("[data-peace-colours] input[value=blue]").click()
    check("reduced motion: colour changes without animation", page.evaluate("document.getAnimations().length") == 0)
    check("reduced motion: no sideways scroll", overflow(page) == 0)
    page.context.close()

    page = new_page(browser)
    page.goto(BASE, wait_until="networkidle")
    copy = page.content()
    page.evaluate("window.scrollTo(0, document.body.scrollHeight / 2)")
    page.wait_for_timeout(900)
    box = page.locator(".promo").bounding_box()
    check("the Gweru line stays on screen while scrolling", "Pick up in Gweru" in page.locator(".promo").inner_text() and box and box["y"] >= 0)
    for path in ("/staff", "/admin"):
        check(f"the Gweru line is on {path}", "Pick up in Gweru" in page.request.get(BASE + path).text())
    check("the shop says Gweru, never Harare", "Born and raised in Gweru" in copy and "Harare" not in copy)
    page.context.close()

    # Every tab, link and address ends up where it says
    places = [("New", "#new", "New in"), ("Tees", "#tees", "Tees"), ("Caps", "#caps", "Caps"), ("Members Only", "#members", "Members Only"),
              ("Pick your peace", "#peace", None), ("Crew order", "#crew", None), ("Lookbook", "#world", None), ("Contact", "#contact", None), ("All", "#shop", "All pieces")]
    where = """(hash) => {
      const filter = ['#new', '#tees', '#caps', '#members', '#shop', '#saved'].includes(hash);
      const gap = document.querySelector(filter ? '#shop' : hash).getBoundingClientRect().top - document.querySelector('[data-header]').getBoundingClientRect().bottom;
      const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
      return {hash: location.hash, landed: Math.abs(gap) < 45 || atEnd, gap, title: document.querySelector('[data-shop-title]').textContent,
              lit: [...document.querySelectorAll('.tabs [aria-current]')].map(t => t.textContent), names: [...document.querySelectorAll('[data-shop-grid] h3')].map(n => n.textContent)};
    }"""
    for width, height in [(1280, 700), (390, 844)]:
        page = new_page(browser, width, height)
        page.goto(BASE, wait_until="networkidle")
        category = page.evaluate("fetch('/rest/v1/products').then(r => r.json()).then(all => Object.fromEntries(all.map(p => [p.name, p.category])))")

        def right(label, hash_, title, how):
            page.wait_for_timeout(1500)
            at = page.evaluate(where, hash_)
            pure = hash_ not in ("#tees", "#caps") or (at["names"] and all(category[n] == hash_[1:] for n in at["names"]))
            good = at["hash"] == hash_ and at["landed"] and at["lit"] == [label] and (title is None or at["title"] == title) and pure
            check(f"{label} {how} opens {label} at {width}px", good, {k: v for k, v in at.items() if k != "names"})

        for label, hash_, title in places:  # one after another, as a shopper would
            page.locator(".tabs").get_by_text(label, exact=True).click()
            right(label, hash_, title, "tab")
        page.locator(".tabs").get_by_text("Tees", exact=True).click()
        page.wait_for_timeout(800)
        page.locator(".tabs").get_by_text("Caps", exact=True).click()
        page.wait_for_timeout(800)
        page.go_back()
        right("Tees", "#tees", "Tees", "via Back")
        page.reload(wait_until="networkidle")
        right("Tees", "#tees", "Tees", "after refresh")
        page.locator(".tabs").get_by_text("Crew order", exact=True).click()
        page.wait_for_timeout(800)
        page.locator(".tabs").get_by_text("Contact", exact=True).click()
        page.wait_for_timeout(800)
        page.go_back()
        right("Crew order", "#crew", None, "via Back")
        for label, hash_, title in places:
            page.goto("about:blank")
            page.goto(f"{BASE}/{hash_}", wait_until="networkidle")
            right(label, hash_, title, "address")
        check(f"no errors while moving around at {width}px", not page.errors, page.errors[:2])
        page.context.close()

    # Shared link
    page = new_page(browser)
    page.goto(BASE + "/?item=halo-tee", wait_until="networkidle")
    check("a shared link opens that piece", page.locator("[data-product-dialog]").get_by_role("heading", name="Halo Tee", exact=True).is_visible())
    page.context.close()

    page = new_page(browser, 390, 844)
    page.goto(BASE + "/?item=halo-tee", wait_until="networkidle")
    check("product sheet fits a phone without sideways scroll", page.evaluate("(d => d.scrollWidth - d.clientWidth)(document.querySelector('[data-product-dialog]'))") == 0)
    page.context.close()

    # No Paynow keys yet: the bag becomes a WhatsApp order
    page = new_page(browser, 390, 844)
    page.route("**/api/config", lambda route: route.fulfill(json={"ok": True, "supabaseUrl": BASE, "supabaseAnonKey": "preview-anon-key", "payments": False}))
    page.goto(BASE + "/?item=wanted-mugshot-tee", wait_until="networkidle")
    dialog = page.locator("[data-product-dialog]")
    dialog.locator("label.size", has_text="L").first.click()
    dialog.get_by_role("button", name="Add to bag").click()
    page.locator(".tabbar [data-bag-open]").click()
    check("without Paynow the bag hides card checkout", not page.get_by_role("button", name="Pay with Paynow").is_visible() and not page.locator("#co-email").is_visible())
    page.evaluate("window.open = (url) => { window.__opened = url; }")
    page.locator("[data-bag-whatsapp]").click()
    opened = page.evaluate("decodeURIComponent(window.__opened || '')")
    check("without Paynow the bag is sent as a WhatsApp order", "1 x Wanted Mugshot Tee, L: $15" in opened and "Total: $15" in opened, opened)
    page.screenshot(path=os.environ["SHOT"]) if os.environ.get("SHOT") else None
    page.context.close()

    # The giant colour word must never run behind the buy button, even in a short window
    for width, height in [(920, 600), (1024, 600), (1280, 620), (1440, 700), (1920, 800)]:
        page = new_page(browser, width, height)
        page.goto(BASE, wait_until="networkidle")
        gaps = []
        for colour in ("purple", "sage", "brown"):
            page.locator(f"[data-peace-colours] input[value={colour}]").click()
            page.wait_for_timeout(900)
            gaps.append(page.evaluate("""() => {
              const word = document.querySelector('[data-peace-word]');
              const size = parseFloat(getComputedStyle(word).fontSize);
              const letters = word.getBoundingClientRect().bottom - size * 0.95;
              return Math.round(letters - document.querySelector('[data-peace-buy]').getBoundingClientRect().bottom);
            }"""))
        check(f"colour word stays clear of the buy button at {width}x{height}", min(gaps) >= 0, gaps)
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


def rows(page, count):
    """Waits until the sales list shows this many rows."""
    for _ in range(50):
        if page.locator("[data-sales-body] tr").count() == count:
            return
        page.wait_for_timeout(100)


def staff(browser):
    owner = new_page(browser, 1280, 900)
    owner.goto(BASE + "/admin", wait_until="networkidle")
    owner.locator("#admin-email").fill("admin@peacemagents.test")
    owner.locator("#admin-password").fill("preview")
    owner.get_by_role("button", name="Sign in").click()
    owner.locator("#tab-staff").click()
    owner.locator("#s-name").fill("Rudo <i>Moyo")
    owner.locator("#s-username").fill("rudo")
    owner.locator("#s-password").fill("first-pass-1")
    owner.get_by_role("button", name="Create their login").click()
    owner.get_by_text("Enter an email or a phone number.").wait_for()
    check("hiring asks for an email or phone", True)
    owner.locator("#s-phone").fill("077 123 4567")
    owner.get_by_role("button", name="Create their login").click()
    owner.get_by_text("can now sign in at").wait_for()
    check("owner hires staff; names are shown as text", "Rudo <i>Moyo" in owner.locator("[data-staff-body]").inner_text())

    page = new_page(browser, 390, 844)
    page.goto(BASE + "/staff", wait_until="networkidle")
    check("staff page shows only the sign-in form", page.locator("[data-gate]").is_visible() and not page.locator("[data-till]").is_visible())
    page.locator("#login").fill("0771234567")
    page.locator("#password").fill("wrong-pass")
    page.get_by_role("button", name="Sign in").click()
    page.get_by_text("don't match").wait_for()
    page.locator("#password").fill("first-pass-1")
    page.get_by_role("button", name="Sign in").click()
    page.locator("[data-till]").wait_for()
    check("staff sign in with a phone number", "rudo" in page.locator("[data-user]").inner_text())
    check("till fits a phone", overflow(page) == 0)

    page.locator("[data-find]").fill("mascot")
    item = page.locator("[data-slug=worldwide-mascot-tee]")
    before = int(item.locator("small").inner_text().split()[-2])
    item.click()
    page.locator("[data-size=M]").click()
    page.get_by_role("button", name="One more").click()
    check("two tees total $30", page.locator("[data-total]").inner_text() == "$30.00")
    page.get_by_role("button", name="Complete sale").click()
    check("a sale needs a payment method", "Choose how the customer paid." in page.locator("[data-sale-status]").inner_text())
    page.locator(".pay input[value=ecocash]").check()
    page.get_by_role("button", name="Complete sale").click()
    page.get_by_text("Sold. S-").wait_for()
    after = int(page.locator("[data-slug=worldwide-mascot-tee] small").inner_text().split()[-2])
    check("the sale lowers stock by 2", after == before - 2, (before, after))
    check("the sale is in 'My sales'", page.locator("[data-my-cents]").inner_text() == "$30.00" and "1 sale today" in page.locator("[data-my-count]").inner_text())
    page.locator("[data-my-period=all]").click()
    page.get_by_text("1 sale since you started").wait_for()
    check("staff can look back over all their own sales", page.locator("[data-today] tr").count() == 1)
    check("staff cannot open the admin's data", page.evaluate("fetch('/api/admin/staff', {headers: {Authorization: 'Bearer ' + JSON.parse(localStorage.pm_staff_session).accessToken}}).then(r => r.status)") == 401)

    page.get_by_role("button", name="Change password").click()
    page.locator("#pw-current").fill("first-pass-1")
    page.locator("#pw-next").fill("my-own-pass-2")
    page.get_by_role("button", name="Save password").click()
    page.get_by_text("Password changed").wait_for()
    page.reload(wait_until="networkidle")
    check("staff stay signed in after a reload", page.locator("[data-till]").is_visible())

    owner.locator("#tab-scan").click()
    owner.locator("#tab-staff").click()
    owner.locator("#s-name").fill("Tari Two")
    owner.locator("#s-username").fill("tari")
    owner.locator("#s-email").fill("tari@example.com")
    owner.locator("#s-password").fill("second-pass-1")
    owner.evaluate("document.querySelector('[data-staff-form]').requestSubmit()")
    owner.get_by_text("Tari Two can now").wait_for(state="attached")
    second = new_page(browser, 1280, 900)
    second.goto(BASE + "/staff", wait_until="networkidle")
    second.locator("#login").fill("tari@example.com")
    second.locator("#password").fill("second-pass-1")
    second.get_by_role("button", name="Sign in").click()
    second.locator("[data-slug=camo-snapback]").click()
    second.locator(".pay input[value=cash]").check()
    second.get_by_role("button", name="Complete sale").click()
    second.get_by_text("Sold. S-").wait_for()
    second.locator("[data-my-period=all]").click()
    second.get_by_text("1 sale since you started").wait_for()
    page.reload(wait_until="networkidle")
    page.locator("[data-my-period=all]").click()
    page.get_by_text("1 sale since you started").wait_for()
    tables = page.locator("[data-today]").inner_text(), second.locator("[data-today]").inner_text()
    check("two staff never see each other's sales", "Mascot" in tables[0] and "Snapback" not in tables[0] and "Snapback" in tables[1] and "Mascot" not in tables[1], tables)
    sneaky = second.evaluate("""async () => { const h = {headers: {Authorization: 'Bearer ' + JSON.parse(localStorage.pm_staff_session).accessToken}};
      return [(await fetch('/api/admin/revenue', h)).status, (await (await fetch('/api/staff/sales?period=all&seller=everyone', h)).json()).sales.length]; }""")
    check("staff are refused the revenue, and asking for others' sales gives only their own", sneaky[0] in (401, 403) and sneaky[1] == 1, sneaky)
    shown = second.locator("body").inner_text()
    check("staff see stock left, but no business totals", "left" in shown and not any(word in shown for word in ("Revenue", "Online", "Best sellers", "Held", "Rudo")))
    second.context.close()

    owner.locator("#tab-revenue").click()
    owner.locator("[data-sales-body]").get_by_text("$30.00").wait_for()
    online = owner.locator("[data-money=online]").inner_text()
    check("revenue adds online and in person", owner.locator("[data-money=store]").inner_text() == "$35.00" and online == "$15.00" and owner.locator("[data-money=total]").inner_text() == "$50.00", online)
    check("the daily chart draws both kinds", owner.locator(".bar").count() == 7 and owner.locator(".bar__online").count() == 1 and owner.locator(".bar__store").count() == 1)
    if os.environ.get("SHOTS"): owner.screenshot(path=os.environ["SHOTS"] + "/rev.png", full_page=True)
    owner.get_by_role("button", name="See Tari Two's sales").click()
    rows(owner, 1)
    check("owner can open one person's sales", "Snapback" in owner.locator("[data-sales-body]").inner_text())
    owner.locator("[data-seller-filter]").select_option(label="Everyone")
    rows(owner, 2)
    check("owner sees who sold what", "Rudo" in owner.locator("[data-sales-body]").inner_text() and "EcoCash" in owner.locator("[data-sales-body]").inner_text())
    owner.locator("[data-sales-body] tr", has_text="Mascot").locator("[data-cancel-sale]").click()
    owner.get_by_role("button", name="Tap again to cancel").click()
    owner.get_by_text("The stock is back.").wait_for()
    page.reload(wait_until="networkidle")
    page.locator("[data-find]").fill("mascot")
    check("cancelling puts the stock back", int(page.locator("[data-slug=worldwide-mascot-tee] small").inner_text().split()[-2]) == before)

    check("a cancelled sale leaves the revenue", owner.locator("[data-money=store]").inner_text() == "$5.00")
    owner.locator("#tab-staff").click()
    owner.locator("[data-staff-body] tr", has_text="Rudo").get_by_role("button", name="Switch off").click()
    owner.get_by_text("login is switched off").wait_for()
    page.reload(wait_until="networkidle")
    check("switching off locks staff out at once", page.locator("[data-gate]").is_visible() and "switched off" in page.locator("[data-login-status]").inner_text())
    check("staff and owner pages: no unexpected console errors", not [e for e in page.errors + owner.errors if "40" not in e], (page.errors + owner.errors)[:3])
    page.context.close()
    owner.context.close()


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

    for tab, panel in [("scan", "Scanned this session"), ("revenue", "Who sold it"), ("inventory", "Stock by product"), ("product", "Add a product"), ("ledger", "Everything that came in and went out"), ("orders", "Online orders"), ("enquiries", "Enquiries"), ("staff", "Your staff")]:
        page.locator(f"#tab-{tab}").click()
        shown = page.locator("[data-admin-panel]:visible")
        check(f"admin tab {tab} opens only its own page", shown.count() == 1 and panel in shown.inner_text())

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

    staff(browser)

    # Admin on a phone, both themes
    for theme in ("light", "dark"):
        page = new_page(browser, 390, 844, theme)
        page.goto(BASE + "/admin", wait_until="networkidle")
        page.locator("#admin-email").fill("admin@peacemagents.test")
        page.locator("#admin-password").fill("preview")
        page.get_by_role("button", name="Sign in").click()
        page.locator("[data-admin-dashboard]").wait_for()
        worst = overflow(page)
        for tab in ("inventory", "product", "ledger", "orders", "enquiries", "staff", "revenue", "scan"):
            page.locator(f"#tab-{tab}").click()
            page.wait_for_timeout(120)
            worst = max(worst, overflow(page))
        check(f"admin fits a 390px phone on every tab, {theme}", worst == 0, worst)
        page.context.close()


with sync_playwright() as p, tempfile.TemporaryDirectory() as folder:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    if not os.environ.get("ONLY_ADMIN"):
        storefront(browser)
    admin(browser, folder)
    browser.close()

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
