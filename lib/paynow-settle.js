/**
 * One place that decides what a Paynow status means for an order.
 * Used by the Paynow callback, the reconciliation job and the
 * shopper-facing order status check, so all three always agree.
 *
 * An order is only ever marked paid when:
 *   - the Paynow message passed hash validation (done by the caller),
 *   - its reference is this order's number,
 *   - its amount equals the order total, to the cent,
 *   - it carries a Paynow reference, and
 *   - Paynow reports a paid status.
 */

import { getPaynowStatus } from "./paynow.js";

const PAID_STATUSES = new Set(["paid", "awaiting delivery", "delivered"]);
const CANCELLED_STATUSES = new Set(["cancelled"]);
const FAILED_STATUSES = new Set(["failed"]);
const REVIEW_STATUSES = new Set(["disputed", "refunded"]);

export function amountToCents(value) {
  const normalized = String(value ?? "").trim().replace(",", ".");

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }

  return Math.round(Number(normalized) * 100);
}

/**
 * @param db      Supabase service-role client
 * @param order   { id, order_number, total_cents, status }
 * @param paynow  hash-verified Paynow values (lower-cased keys)
 * @returns { outcome, paynowStatus, error? }
 *   outcome: paid | already_paid | cancelled | failed | pending |
 *            manual_review | not_pending | rejected
 */
export async function settleOrderFromPaynow(db, order, paynow) {
  const paynowStatus = getPaynowStatus(paynow);
  const result = { outcome: "pending", paynowStatus };

  const reference = String(paynow?.reference || "").trim();

  if (!reference || reference !== String(order.order_number).trim()) {
    return {
      ...result,
      outcome: "rejected",
      error: "Paynow transaction reference does not match this order.",
    };
  }

  const amountCents = amountToCents(paynow.amount);

  if (amountCents === null) {
    return {
      ...result,
      outcome: "rejected",
      error: "Paynow did not return a valid amount.",
    };
  }

  if (amountCents !== order.total_cents) {
    return {
      ...result,
      outcome: "rejected",
      error: `Payment amount mismatch: Paynow ${amountCents}, order ${order.total_cents}.`,
    };
  }

  if (order.status === "paid") {
    return { ...result, outcome: "already_paid" };
  }

  if (order.status !== "pending_payment") {
    /*
     * Money arrived for an order whose stock was already released
     * (cancelled, failed or abandoned). Never silently drop that:
     * flag the order so the admin dashboard shows it for a refund
     * or manual fulfilment.
     */
    if (PAID_STATUSES.has(paynowStatus)) {
      const { error } = await db
        .from("orders")
        .update({
          payment_raw_response: { ...paynow, review: "paid-after-release" },
        })
        .eq("id", order.id);

      if (error) {
        throw new Error(`Failed to flag order for review: ${error.message}`);
      }

      return { ...result, outcome: "manual_review" };
    }

    return { ...result, outcome: "not_pending" };
  }

  if (PAID_STATUSES.has(paynowStatus)) {
    const paynowReference = String(paynow.paynowreference || "").trim();

    if (!paynowReference) {
      return {
        ...result,
        outcome: "rejected",
        error: "Paid Paynow transaction has no Paynow reference.",
      };
    }

    const { error } = await db.rpc("confirm_order_paid", {
      p_order_id: order.id,
      p_paynow_reference: paynowReference,
      p_paynow_amount_cents: amountCents,
      p_raw_response: paynow,
    });

    if (error) {
      throw new Error(`Failed to confirm payment: ${error.message}`);
    }

    return { ...result, outcome: "paid" };
  }

  if (CANCELLED_STATUSES.has(paynowStatus) || FAILED_STATUSES.has(paynowStatus)) {
    const failed = FAILED_STATUSES.has(paynowStatus);

    const { error } = await db.rpc("release_order_reservation", {
      p_order_id: order.id,
      p_reason: failed ? "payment-failed" : "paynow-cancelled",
    });

    if (error) {
      throw new Error(`Failed to release reservation: ${error.message}`);
    }

    return { ...result, outcome: failed ? "failed" : "cancelled" };
  }

  if (REVIEW_STATUSES.has(paynowStatus)) {
    return { ...result, outcome: "manual_review" };
  }

  // Created / Sent / anything unknown: still payable, keep the reservation.
  return result;
}
