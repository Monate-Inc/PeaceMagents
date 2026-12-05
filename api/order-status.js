import { supabaseAdmin } from "../lib/supabase.js";
import { pollPaynowTransaction } from "../lib/paynow.js";
import { settleOrderFromPaynow } from "../lib/paynow-settle.js";
import { json, methodNotAllowed } from "../lib/http.js";

/*
 * Shopper-facing order status, used by the page Paynow sends the
 * shopper back to. The order number is the lookup key: it carries
 * 32 random bits and this response holds no contact details, only
 * what was bought and whether it has been paid for.
 *
 * If the order is still pending we ask Paynow directly, so a
 * delayed or lost callback never leaves a paid order looking
 * unpaid — and an unpaid order is never shown as paid.
 */

const ORDER_NUMBER = /^PM-\d{8}-[0-9A-F]{8}$/;

async function loadOrder(orderNumber) {
  const { data, error } = await supabaseAdmin
    .from("orders")
    .select(
      "id, order_number, status, payment_status, total_cents, currency, payment_poll_url, created_at, order_items ( product_name, quantity, size, line_total_cents )"
    )
    .eq("order_number", orderNumber)
    .maybeSingle();

  if (error) throw error;
  return data;
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return methodNotAllowed(res, ["GET"]);
  }

  res.setHeader("Cache-Control", "no-store");

  try {
    const orderNumber = String(req.query?.order || "").trim().toUpperCase();

    if (!ORDER_NUMBER.test(orderNumber)) {
      return json(res, 400, { ok: false, error: "Invalid order number." });
    }

    let order = await loadOrder(orderNumber);

    if (!order) {
      return json(res, 404, { ok: false, error: "Order not found." });
    }

    if (order.status === "pending_payment" && order.payment_poll_url) {
      try {
        const paynow = await pollPaynowTransaction(order.payment_poll_url);
        const result = await settleOrderFromPaynow(supabaseAdmin, order, paynow);

        if (result.outcome === "rejected") {
          console.error("Order status check rejected:", orderNumber, result.error);
        } else if (result.outcome !== "pending") {
          order = await loadOrder(orderNumber);
        }
      } catch (pollError) {
        // Leave the order pending; the callback or reconciliation job will settle it.
        console.error("Order status poll failed:", orderNumber, pollError);
      }
    }

    return json(res, 200, {
      ok: true,
      orderNumber: order.order_number,
      status: order.status,
      paid: order.status === "paid" || order.status === "fulfilled",
      totalCents: order.total_cents,
      currency: order.currency,
      items: (order.order_items || []).map((item) => ({
        name: item.product_name,
        quantity: item.quantity,
        size: item.size,
        lineTotalCents: item.line_total_cents,
      })),
    });
  } catch (error) {
    console.error("Order status error:", error);
    return json(res, 500, { ok: false, error: "Unable to check the order." });
  }
}
