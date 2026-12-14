import { supabaseAdmin } from "../../lib/supabase.js";
import { clean, periodStart, requireSeller } from "../../lib/staff.js";
import { json, methodNotAllowed } from "../../lib/http.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SALE_COLUMNS =
  "id, sale_number, sold_by, payment_method, total_cents, voided_at, created_at, store_sale_items ( product_name, size, quantity, unit_price_cents )";

export const saleView = (sale) => ({
  id: sale.id,
  number: sale.sale_number,
  soldBy: sale.sold_by,
  method: sale.payment_method,
  totalCents: sale.total_cents,
  cancelled: Boolean(sale.voided_at),
  createdAt: sale.created_at,
  items: (sale.store_sale_items || []).map((item) => ({
    name: item.product_name, size: item.size, quantity: item.quantity, unitPriceCents: item.unit_price_cents,
  })),
});

/* The till: who am I and what have I sold today, look up a barcode, record a sale. */
export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) return methodNotAllowed(res, ["GET", "POST"]);

  try {
    const seller = await requireSeller(req);
    if (!seller.ok) return json(res, seller.status, { ok: false, error: seller.error });

    if (req.method === "GET" && req.query?.barcode !== undefined) {
      const { data, error } = await supabaseAdmin
        .from("product_barcodes").select("size, products ( slug )").eq("barcode", clean(req.query.barcode, 64)).maybeSingle();
      if (error) throw error;
      return json(res, 200, { ok: true, slug: data?.products?.slug || null, size: data?.size || null });
    }

    if (req.method === "GET") {
      // Always the signed-in person's own sales: nothing in the request can name anyone else.
      const from = periodStart(clean(req.query?.period, 10) || "today");
      let mine = supabaseAdmin.from("store_sales").select(SALE_COLUMNS).eq("sold_by", seller.id);
      if (from) mine = mine.gte("created_at", from);
      const [list, totals] = await Promise.all([
        mine.order("created_at", { ascending: false }).limit(200),
        supabaseAdmin.rpc("seller_totals", { p_sold_by: seller.id, p_from: from }),
      ]);
      if (list.error) throw list.error;
      if (totals.error) throw totals.error;
      return json(res, 200, {
        ok: true,
        me: { name: seller.name, username: seller.username, role: seller.role },
        total: { sales: Number(totals.data?.[0]?.sales || 0), cents: Number(totals.data?.[0]?.cents || 0) },
        sales: list.data.map(saleView),
      });
    }

    const body = req.body || {};
    if (!UUID.test(body.requestId || "")) return json(res, 400, { ok: false, error: "Reload the page and try again." });
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 51).map((item) => ({
      slug: clean(item?.slug, 160), size: clean(item?.size, 40) || null, quantity: Number.isInteger(item?.quantity) ? item.quantity : null,
    }));

    const { data, error } = await supabaseAdmin.rpc("record_store_sale", {
      p_sold_by: seller.id, p_items: items, p_payment_method: clean(body.method, 20), p_request_id: body.requestId,
    });
    if (error) {
      // P0001 is a message written for the till; anything else stays in the logs.
      console.error("Store sale refused:", error);
      return json(res, 400, { ok: false, error: error.code === "P0001" ? error.message : "Couldn't record the sale. Try again." });
    }
    return json(res, 201, { ok: true, number: data.sale_number, totalCents: data.total_cents });
  } catch (error) {
    console.error("Staff sales error:", error);
    return json(res, 500, { ok: false, error: "Something went wrong. Try again." });
  }
}
