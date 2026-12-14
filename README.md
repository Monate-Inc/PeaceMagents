# PeaceMagents

Streetwear storefront, admin dashboard and payment API for PeaceMagents — *Calm rebels. Everywhere.*

- **Storefront** (`index.html`): search-first shop with category tabs, colour filters, sorting, saved pieces, shareable product links, bag and Paynow checkout, plus Enquire by WhatsApp, email or call. Three things of its own: **Pick your peace** (choose a Members Only colour and the shop takes it on), **Crew order** (tap people in the group photo to build one list for a group) and the lookbook. Light and dark themes.
- **Admin** (`admin.html`, at `/admin`): scan barcodes with the phone camera to add stock, take stock out, or create a product; see what is in stock, what is held, what came in and what went out; manage products, orders and enquiries.
- **Staff** (`staff.html`, at `/staff`): staff sign in with a username, email or phone number and record in-person sales. The owner creates, resets and switches off their logins under Admin → Staff, and sees who sold what.
- **API** (`api/`): 17 serverless functions over Supabase (database, auth, storage) and Paynow.

Plain HTML, CSS and JavaScript. The only build step copies the public files into `dist/`.

## Try it without any accounts

```bash
npm install
npm run preview        # http://localhost:4173
```

Admin sign-in for the preview: `admin@peacemagents.test` / `preview`. The preview keeps data in memory and replaces Paynow with a pretend payment page, so nothing real is touched.

## Tests

```bash
npm test               # 64 tests: SQL migrations on a real Postgres (PGlite) + API handlers
npm run test:e2e       # 177 browser checks; needs `npm run preview` running, plus
                       # pip install playwright pillow python-barcode
```

## Go live

1. **Supabase** — in the SQL Editor run every file in `supabase/migrations/` in order, `001` to `014`. If the database already exists, run only the ones not yet applied (`009` to `014` are new). Create a public storage bucket named `product-images`. Create the owner's user under Authentication, then make them an admin:
   ```sql
   update public.profiles set role = 'admin' where id = '<that user''s id>';
   ```
2. **Environment variables** — copy `.env.example` and set the same names in your host: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `PAYNOW_INTEGRATION_ID`, `PAYNOW_INTEGRATION_KEY`, `APP_URL`, `CRON_SECRET`.
3. **Deploy to Cloudflare Workers (free plan)** — `npx wrangler login` once, then `npm run deploy`. Only the files listed in `cloudflare/build.mjs` are published. Set the keys as secrets with `npx wrangler secret bulk <file>`: `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, and later `PAYNOW_INTEGRATION_ID` and `PAYNOW_INTEGRATION_KEY`. Until both Paynow keys exist, the bag is sent as a WhatsApp order. (`vercel.json` still works if you prefer Vercel, which needs a paid plan for a shop.)
   Live address: https://peacemagents.peacemagents-production.workers.dev
4. **Missed payments** — `wrangler.jsonc` runs the reconciliation every 15 minutes, so the GitHub workflow is only needed on Vercel.
5. **Paynow** — while the integration is in test mode, pay with the merchant's own login email and Paynow's test numbers; ask Paynow to set it live when the test payments confirm.

## Day to day

- **New stock arrives:** Admin → Scan → *Stock coming in* → scan each label → enter how many → *Add to stock*.
- **A new item:** scan its barcode; when it says *New barcode*, choose *Add as a new product*.
- **Sold in the shop:** Scan → *Stock going out* → scan → *Sold in store*.
- **What do I have?** The four numbers at the top, the Stock tab per product, and *In & out* for every movement.

Seller contact details live in `js/config.js`. The Members Only colours, the people in the crew photo and the shop's colour filters are set in the same file (`MEMBERS_ONLY`, `CREW_SPOTS`, `SHOP_COLOURS`).

- **Selling the December drop online:** migration `011` adds 13 tees as enquiry-only with no counted stock. For each one, add its stock, then edit it and switch on direct checkout.

## Layout

```
index.html, admin.html     pages
css/                       styles.css (shared), shop.css (storefront layout), admin.css
js/                        main.js, store.js, admin.js, admin-auth.js, scanner.js, config.js
js/vendor/                 ZXing barcode decoder (used only where the browser has none built in)
api/, lib/                 serverless functions and shared server code
supabase/migrations/       database schema, in order
dev/                       local preview server and browser checks (never deployed)
tests/                     database and API tests
```
