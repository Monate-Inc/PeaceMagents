import { supabaseAdmin } from "../../lib/supabase.js";
import {
  parsePaynowMessage,
  verifyPaynowHash,
  pollPaynowTransaction,
} from "../../lib/paynow.js";
import { settleOrderFromPaynow } from "../../lib/paynow-settle.js";
import { json, methodNotAllowed } from "../../lib/http.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return methodNotAllowed(res, ["POST"]);
  }

  try {
    const body =
      typeof req.body === "string"
        ? req.body
        : new URLSearchParams(req.body || {}).toString();

    const incoming = parsePaynowMessage(body);

    if (!verifyPaynowHash(incoming)) {
      return json(res, 400, {
        ok: false,
        error: "Invalid Paynow response hash.",
      });
    }

    const reference = String(incoming.reference || "").trim();

    if (!reference) {
      return json(res, 400, {
        ok: false,
        error: "Missing Paynow transaction reference.",
      });
    }

    const { data: order, error: orderError } = await supabaseAdmin
      .from("orders")
      .select("id, order_number, total_cents, status")
      .eq("order_number", reference)
      .maybeSingle();

    if (orderError) {
      console.error("Order lookup failed:", orderError);
      return json(res, 500, {
        ok: false,
        error: "Unable to look up the order.",
      });
    }

    if (!order) {
      return json(res, 404, { ok: false, error: "Order not found." });
    }

    let confirmed = incoming;

    /*
     * Paynow recommends polling the PollUrl to independently
     * confirm important transaction state changes. The poll
     * response is hash-verified inside pollPaynowTransaction.
     */
    if (incoming.pollurl) {
      try {
        confirmed = await pollPaynowTransaction(incoming.pollurl);
      } catch (pollError) {
        console.error("Paynow confirmation poll failed:", pollError);
        return json(res, 202, {
          ok: false,
          error: "Payment received but confirmation is pending.",
        });
      }
    }

    const result = await settleOrderFromPaynow(supabaseAdmin, order, confirmed);

    if (result.outcome === "rejected") {
      console.error("Paynow callback rejected:", order.order_number, result.error);
      return json(res, 400, { ok: false, error: result.error });
    }

    return json(res, 200, {
      ok: true,
      status: result.outcome,
      paynowStatus: result.paynowStatus,
      orderNumber: order.order_number,
    });
  } catch (error) {
    console.error("Paynow callback error:", error);
    return json(res, 500, {
      ok: false,
      error: "Unable to process Paynow callback.",
    });
  }
}
