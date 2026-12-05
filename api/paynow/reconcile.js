import crypto from "node:crypto";
import { supabaseAdmin } from "../../lib/supabase.js";
import { pollPaynowTransaction } from "../../lib/paynow.js";
import { settleOrderFromPaynow } from "../../lib/paynow-settle.js";
import { json, methodNotAllowed } from "../../lib/http.js";

function authorized(req) {
  const secret = process.env.CRON_SECRET;

  if (!secret) {
    return false;
  }

  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(String(req.headers.authorization || ""));

  return (
    expected.length === received.length &&
    crypto.timingSafeEqual(expected, received)
  );
}

/*
 * How long an unpaid, never-completed Paynow transaction keeps its
 * stock reserved after the order expires (default 2 hours; set
 * RESERVATION_GRACE_HOURS to change it). A payment that still arrives
 * after that is flagged for manual review, never dropped.
 */
const STALE_HOURS = Math.max(Number(process.env.RESERVATION_GRACE_HOURS) || 2, 0.5);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return methodNotAllowed(res, ["POST"]);
  }

  if (!authorized(req)) {
    return json(res, 401, {
      ok: false,
      error: "Unauthorized.",
    });
  }

  const requestedLimit = Number(req.query?.limit || 50);

  const limit = Math.min(
    Math.max(
      Number.isInteger(requestedLimit) ? requestedLimit : 50,
      1
    ),
    200
  );

  const { data: orders, error } = await supabaseAdmin.rpc(
    "get_expired_pending_orders",
    {
      p_limit: limit,
    }
  );

  if (error) {
    console.error("reconcile_lookup_failed", error);

    return json(res, 500, {
      ok: false,
      error: "Unable to load expired orders.",
    });
  }

  const results = [];

  for (const order of orders || []) {
    const result = {
      orderId: order.id,
      orderNumber: order.order_number,
      outcome: "skipped",
    };

    try {
      const hoursExpired =
        (Date.now() - new Date(order.expires_at).getTime()) / 36e5;

      if (!order.payment_poll_url) {
        /*
         * No PollUrl was ever saved. Normally that means Paynow
         * initiation failed and the reservation was released at
         * once; if it is still here a day later, nothing can be
         * polled, so flag it for a person rather than guess.
         */
        result.outcome =
          hoursExpired >= STALE_HOURS ? "manual_review" : "missing_poll_url";
        results.push(result);
        continue;
      }

      const paynow = await pollPaynowTransaction(order.payment_poll_url);

      const { data: currentOrder, error: orderError } = await supabaseAdmin
        .from("orders")
        .select("id, order_number, total_cents, status")
        .eq("id", order.id)
        .single();

      if (orderError) {
        throw new Error(`Unable to reload order: ${orderError.message}`);
      }

      const settled = await settleOrderFromPaynow(
        supabaseAdmin,
        currentOrder,
        paynow
      );

      result.paynowStatus = settled.paynowStatus;

      if (settled.outcome === "rejected") {
        throw new Error(settled.error);
      }

      if (settled.outcome === "cancelled" || settled.outcome === "failed") {
        result.outcome = `released_${settled.outcome}`;
      } else if (settled.outcome === "not_pending") {
        result.outcome = "order_no_longer_pending";
      } else if (settled.outcome === "pending") {
        /*
         * Created / Sent: Paynow says nobody has paid. Keep the
         * reservation while the payment could still plausibly be
         * completed, then give the stock back to the shop.
         */
        if (hoursExpired >= STALE_HOURS) {
          const { error: releaseError } = await supabaseAdmin.rpc(
            "release_order_reservation",
            { p_order_id: order.id, p_reason: "payment-abandoned" }
          );

          if (releaseError) {
            throw new Error(
              `Failed to release reservation: ${releaseError.message}`
            );
          }

          result.outcome = "released_abandoned";
        } else {
          result.outcome = "still_pending";
        }
      } else {
        result.outcome = settled.outcome;
      }

      results.push(result);
    } catch (error) {
      console.error("reconcile_order_failed", order.order_number, error);
      result.outcome = "error";
      result.error = error.message;
      results.push(result);
    }
  }

  return json(res, 200, {
    ok: true,
    processed: results.length,
    results,
  });
}
