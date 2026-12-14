import { requireAdmin } from "../../lib/admin-auth.js";
import { supabaseAdmin } from "../../lib/supabase.js";
import { clean, periodStart } from "../../lib/staff.js";
import { SALE_COLUMNS, saleView } from "../staff/sales.js";
import { json, methodNotAllowed } from "../../lib/http.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Owner only: what the business made, where, and who sold it. */
export default async function handler(req, res) {
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);

  try {
    const auth = await requireAdmin(req);
    if (!auth.ok) return json(res, auth.status, { ok: false, error: auth.error });

    const period = clean(req.query?.period, 10) || "7";
    const from = periodStart(period);
    const seller = clean(req.query?.seller, 40);

    let sales = supabaseAdmin.from("store_sales").select(SALE_COLUMNS);
    if (from) sales = sales.gte("created_at", from);
    if (UUID.test(seller)) sales = sales.eq("sold_by", seller);

    const [report, list, staff] = await Promise.all([
      supabaseAdmin.rpc("revenue_report", { p_from: from, p_bucket: from ? "day" : "month" }),
      sales.order("created_at", { ascending: false }).limit(200),
      supabaseAdmin.from("staff_members").select("id, full_name").order("full_name"),
    ]);
    for (const result of [report, list, staff]) if (result.error) throw result.error;

    const names = new Map(staff.data.map((row) => [row.id, row.full_name]));
    const nameOf = (id) => names.get(id) || "Owner"; // only staff and the owner can record a sale
    const sold = new Map(report.data.sellers.map((row) => [row.id, row]));
    const people = [...new Set([...sold.keys(), ...names.keys()])].map((id) => ({
      id, name: nameOf(id), sales: Number(sold.get(id)?.sales || 0), cents: Number(sold.get(id)?.cents || 0),
    }));

    return json(res, 200, { ok: true, ...report.data, sellers: people, sales: list.data.map((sale) => ({ ...saleView(sale), seller: nameOf(sale.sold_by) })) });
  } catch (error) {
    console.error("Revenue error:", error);
    return json(res, 500, { ok: false, error: "Couldn't load the revenue. Try again." });
  }
}
