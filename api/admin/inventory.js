import { requireAdmin } from "../../lib/admin-auth.js";
import { supabaseAdmin } from "../../lib/supabase.js";
import { json } from "../../lib/http.js";

/*
 * GET  — the stock ledger: recent movements plus totals in / out.
 * POST — move stock, either by product id (manual adjust) or by
 *        scanned barcode (scan in / scan out).
 */

const REASONS = new Set([
  "restock",
  "adjustment",
  "scan-in",
  "sold-in-store",
  "damaged",
  "gifted",
  "returned",
  "stocktake",
]);

function parseInteger(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) ? value : null;
  }

  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return Number(value);
  }

  return null;
}

async function ledger(req, res) {
  const requested = parseInteger(req.query?.limit ?? "200");
  const limit = Math.min(Math.max(requested || 200, 1), 500);

  const [movements, summary] = await Promise.all([
    supabaseAdmin
      .from("stock_movements")
      .select(
        "id, product_id, quantity_delta, stock_before, stock_after, reason, order_id, barcode, size, created_at, products ( name, slug )"
      )
      .order("created_at", { ascending: false })
      .limit(limit),
    supabaseAdmin.rpc("admin_stock_summary"),
  ]);

  if (movements.error) throw movements.error;
  if (summary.error) throw summary.error;

  return json(res, 200, {
    ok: true,
    movements: (movements.data || []).map((row) => ({
      id: row.id,
      productId: row.product_id,
      productName: row.products?.name || "Deleted product",
      delta: row.quantity_delta,
      stockBefore: row.stock_before,
      stockAfter: row.stock_after,
      reason: row.reason,
      online: Boolean(row.order_id),
      barcode: row.barcode,
      size: row.size,
      createdAt: row.created_at,
    })),
    summary: (summary.data || []).map((row) => ({
      productId: row.product_id,
      unitsIn: Number(row.units_in),
      unitsOut: Number(row.units_out),
      unitsSoldOnline: Number(row.units_sold_online),
      lastMovementAt: row.last_movement_at,
    })),
  });
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { ok: false, error: "Method not allowed." });
  }

  try {
    const auth = await requireAdmin(req);

    if (!auth.ok) {
      return json(res, auth.status, { ok: false, error: auth.error });
    }

    if (req.method === "GET") {
      return await ledger(req, res);
    }

    const body =
      typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};

    const productId =
      typeof body.productId === "string" ? body.productId.trim() : "";
    const barcode =
      typeof body.barcode === "string" ? body.barcode.trim() : "";
    const quantity = parseInteger(body.quantity);
    const reason =
      typeof body.reason === "string" ? body.reason.trim().toLowerCase() : "";

    if (!productId && !barcode) {
      return json(res, 400, {
        ok: false,
        error: "A product or a barcode is required.",
      });
    }

    if (!quantity || Math.abs(quantity) > 10000) {
      return json(res, 400, {
        ok: false,
        error: "Quantity must be a whole number other than zero.",
      });
    }

    if (!REASONS.has(reason)) {
      return json(res, 400, {
        ok: false,
        error: "Choose a reason for this stock change.",
      });
    }

    const { data, error } = barcode
      ? await supabaseAdmin.rpc("admin_scan_adjust", {
          p_barcode: barcode,
          p_quantity_delta: quantity,
          p_reason: reason,
          p_created_by: auth.user.id,
        })
      : await supabaseAdmin.rpc("admin_adjust_inventory", {
          p_product_id: productId,
          p_quantity_delta: quantity,
          p_reason: reason,
          p_created_by: auth.user.id,
        });

    if (error) {
      console.error("Inventory adjustment error:", error);
      return json(res, 400, {
        ok: false,
        error: error.message || "Unable to adjust inventory.",
      });
    }

    return json(res, 200, { ok: true, product: data });
  } catch (error) {
    console.error("Admin inventory error:", error);
    return json(res, 500, { ok: false, error: "Unable to adjust inventory." });
  }
}
