-- ============================================================
-- PEACEMAGENTS PRODUCTION DATABASE
-- Migration 010: Fix payment confirmation
--
-- confirm_order_paid (migration 003) locked the order's products
-- with a bare FOR UPDATE on a query that joins a SELECT DISTINCT
-- subquery. Postgres rejects that at run time with
--   "FOR UPDATE is not allowed with DISTINCT clause"
-- so every attempt to mark an order paid failed and the Paynow
-- callback answered 500 — the customer paid, but the order stayed
-- "pending" and stock was never deducted.
--
-- The only change below is `for update of p`: lock the product
-- rows, which is what was intended. Signature and privileges are
-- unchanged (create or replace keeps the grants from 004).
-- ============================================================

create or replace function public.confirm_order_paid(
  p_order_id uuid,
  p_paynow_reference text,
  p_paynow_amount_cents integer,
  p_raw_response jsonb default '{}'::jsonb
)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
  v_item record;
  v_product public.products%rowtype;
begin
  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order not found.';
  end if;

  -- Already paid: idempotent success.
  if v_order.status = 'paid'
     and v_order.payment_status = 'paid' then
    return v_order;
  end if;

  if v_order.status <> 'pending_payment' then
    raise exception
      'Order cannot be paid from status "%".',
      v_order.status;
  end if;

  if p_paynow_amount_cents is null
     or p_paynow_amount_cents <> v_order.total_cents then
    raise exception
      'Paynow amount does not match order total.';
  end if;

  if p_paynow_reference is null
     or length(trim(p_paynow_reference)) = 0 then
    raise exception 'Paynow reference is required.';
  end if;

  if exists (
    select 1
    from public.orders
    where payment_reference = trim(p_paynow_reference)
      and id <> v_order.id
  ) then
    raise exception 'Paynow reference is already attached to another order.';
  end if;

  -- ----------------------------------------------------------
  -- Lock affected products before converting reservation.
  -- ----------------------------------------------------------

  for v_product in
    select p.*
    from public.products p
    join (
      select distinct product_id
      from public.order_items
      where order_id = v_order.id
    ) oi
      on oi.product_id = p.id
    order by p.id
    for update of p
  loop
    null;
  end loop;

  -- ----------------------------------------------------------
  -- Convert reservation into physical stock movement.
  -- ----------------------------------------------------------

  for v_item in
    select
      oi.product_id,
      sum(oi.quantity)::integer as quantity
    from public.order_items oi
    where oi.order_id = v_order.id
    group by oi.product_id
    order by oi.product_id
  loop

    select *
    into v_product
    from public.products
    where id = v_item.product_id
    for update;

    if v_product.reserved_stock < v_item.quantity then
      raise exception
        'Reservation inconsistency for product %.',
        v_product.name;
    end if;

    if v_product.stock < v_item.quantity then
      raise exception
        'Physical stock inconsistency for product %.',
        v_product.name;
    end if;

    insert into public.stock_movements (
      product_id,
      quantity_delta,
      stock_before,
      stock_after,
      reason,
      order_id
    )
    values (
      v_product.id,
      -v_item.quantity,
      v_product.stock,
      v_product.stock - v_item.quantity,
      'sale-paynow',
      v_order.id
    );

    update public.products
    set
      stock = stock - v_item.quantity,
      reserved_stock = reserved_stock - v_item.quantity
    where id = v_product.id;

  end loop;

  -- ----------------------------------------------------------
  -- Mark order paid.
  -- ----------------------------------------------------------

  update public.orders
  set
    status = 'paid',
    payment_status = 'paid',
    payment_provider = 'paynow',
    payment_reference = trim(p_paynow_reference),
    payment_raw_response = coalesce(p_raw_response, '{}'::jsonb)
  where id = v_order.id
  returning *
  into v_order;

  return v_order;
end;
$$;
