# PeaceMagents — delivery report

5 December 2026

## Status

Built and tested locally. **Not deployed**: this workspace has no Supabase, Vercel or Paynow credentials, and the push to GitHub was blocked. What is needed is listed under "Outstanding" at the end.

## 1. The original codebase

Static HTML/CSS/JS storefront and admin, 11 Vercel serverless functions, Supabase (Postgres, Auth, Storage) and Paynow, with 8 SQL migrations. The architecture is sound, so it was kept: no framework migration, no build step. The React/Supabase dashboard sample named in the brief was not among the uploaded files, so nothing was taken from it.

## 2. Design

- **Opening sequence.** The brief's jewellery reference scrubs a 481-frame film that does not exist for PeaceMagents, so the same idea is built from the brand's own photographs: one scroll moves from the campaign portrait through three in-store photographs, and each time it lands on one, the piece worn in that photograph slides in as a card with sizes, Add to bag and Enquire. On phones the card rises from the bottom. With reduced motion (or JavaScript off) it is a plain column.
- **Hybrid tone.** Each section declares itself dark or light. Hero, World and footer are black in both themes; Shop, Philosophy and Contact are paper in the light theme and charcoal in the dark theme.
- **Type.** One family, Archivo, at three widths; the expanded italic wordmark follows the campaign poster. Self-hosted.
- **Header.** Segmented bar after the light reference screenshot; it takes the tone of whatever is under it.

## 3. Light and dark themes

Follows the operating system on first visit, toggle in the header, choice saved, applied by a small script before first paint so there is no flash. Verified on storefront and admin at six widths in both themes.

## 4. New and improved functionality

- **Barcode stock control (new).** Admin → Scan reads a barcode from the live camera, from a photo, or typed. Known barcode: add stock or take it out with a reason. Unknown barcode: create a product from it or link it to an existing one. Several barcodes per product (one per size label).
- **In and out (new).** Totals at the top (in stock, held for payment, gone out, running low), per-product came in / went out, and a ledger of every movement.
- **Size selection** on every product, sent with the order (the old checkout always sent no size).
- **Product detail view, search, quantity selection** (new). Category filter kept.
- **Order confirmation** (new). After Paynow the shopper sees paid, still confirming, or not paid, checked server-side against Paynow.
- **Contact enquiry form** (new), saved to the existing enquiries table.
- **Admin**: all orders with items and customer (previously paid orders only, without items), four enquiry statuses, responsive tables, no `alert()` pop-ups.
- **Local preview** (`npm run preview`) that needs no accounts.
- **Newsletter**: not built. The backend has no subscriber table or email service configured.

## 5. Bugs found and fixed

| Severity | Bug | Fix |
|---|---|---|
| Critical | `confirm_order_paid` failed on every call (`FOR UPDATE is not allowed with DISTINCT clause`), so a customer could pay and the order would stay pending with stock never deducted | Migration `010` |
| High | WhatsApp links used `+263 783 057 337` with spaces, which wa.me rejects | Digits-only number in `js/config.js` |
| High | Returning from Paynow showed nothing; the bag was emptied before payment | Order status dialog; bag cleared only once paid |
| High | Unpaid, abandoned checkouts held their stock forever | Released 2 hours after expiry if Paynow confirms nobody paid |
| Medium | Callback treated only `Paid` as paid while the reconcile job also accepted `Awaiting Delivery` / `Delivered` | One shared rule for callback, reconcile and status check |
| Medium | A payment arriving after an order was cancelled was silently ignored | Flagged in admin for refund or manual fulfilment |
| Medium | Product text was inserted into pages unescaped | Everything escaped; image addresses validated |
| Medium | Quantity could exceed stock across sizes; stale bag after stock changed | Enforced in the bag; bag reconciled against live stock |
| Low | Admin sales table showed the order number under "Product"; garbled README; unused `products-data.js` | Corrected / rewritten / removed |

## 6. Backend and database

- `009_barcodes_and_stock_ledger.sql`: `product_barcodes` table, `admin_scan_adjust`, `admin_link_barcode`, `admin_stock_summary`, barcode and size columns on `stock_movements`.
- `010_fix_confirm_order_paid.sql`: the payment confirmation fix.
- New `GET /api/order-status`. Barcode lookup and the ledger were folded into existing admin endpoints to stay at Vercel's 12-function limit.
- Both migrations are additive and safe to re-run. Nothing is dropped.

## 7. Security

- No third-party scripts or fonts on any page. Admin sign-in talks to Supabase Auth directly instead of loading an SDK from a CDN.
- Security headers in `vercel.json`, including a Content-Security-Policy with no inline scripts or styles.
- Uploaded images are checked by file signature, not just the header the browser sends.
- Reconcile secret compared in constant time. Honeypot on the enquiry form.
- Verified: shoppers cannot execute any server-only database function or read orders, enquiries, profiles, movements or barcodes; row-level security is on for every table; no secret appears in browser code; `.env*` is git-ignored.
- Not added: rate limiting on public endpoints (needs a store such as Upstash, or Cloudflare in front).

## 8. Test results

- `npm test`: **40 of 40 pass.** All ten migrations applied twice to a real Postgres, then checkout, payment, cancellation, barcode and privilege checks; API handlers against a fake database and correctly signed Paynow messages, including that `Created`, `Sent`, wrong amount, wrong reference, forged hash and "callback says Paid but Paynow's poll says Created" never mark an order paid.
- `npm run test:e2e`: **76 of 76 pass** in Chrome under the production security headers: full shopping journey, paid / cancelled / abandoned checkout, both themes, reduced motion, no sideways scroll at 360, 390, 768, 1024, 1280 and 1920 px, and the admin barcode flow using a generated photo of an EAN-13 barcode.
- `npm audit`: 0 vulnerabilities.
- **Not tested:** anything against live Supabase or Paynow, the live camera on a real phone (photo and typed paths were tested; camera uses the same decoder), and real EcoCash/card payments.

## 9–11. Deployment

Platform, live URL, GitHub URL: none yet. See below.

## 12. Remaining issues

- **Vercel's free Hobby plan is for non-commercial use only**, which a shop is not. Options at $0: Cloudflare Pages (the API handlers would need porting to its function format), or accept Vercel Pro's cost. This is a decision for you.
- Stock is counted per product, not per size. Barcodes remember their size, but the shop cannot yet say "M is sold out, L is not".
- Several product photos are small (as low as 195 px wide) and will look soft on large screens.
- Order confirmation emails are not sent (Brevo not wired up).
- Prices in the catalogue were marked as placeholders in the old README; confirm them.

## 13. Outstanding — what is needed from you

1. Supabase project access, to run migrations `009` and `010` (and confirm `001`–`008` are applied).
2. A hosting decision (see 12), then that account's access and the seven environment variables in `.env.example`.
3. Paynow integration ID and key in test mode.
4. Permission to push to `Monate-Inc/PeaceMagents`; the attempt from this session was blocked.

Do not deploy the new code before running `009` and `010`: the admin page depends on them.
