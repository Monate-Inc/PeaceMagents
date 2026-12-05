-- ============================================================
-- PEACEMAGENTS PRODUCTION DATABASE
-- Migration 009: Barcode stock-in / stock-out and stock ledger
--
-- Adds:
--   product_barcodes        one product can carry many barcodes
--                           (e.g. one per size label)
--   admin_scan_adjust()     look a barcode up and move stock in
--                           or out in a single transaction
--   admin_link_barcode()    attach a barcode to a product
--   admin_stock_summary()   per product: on hand, reserved,
--                           total in, total out, sold online
--
-- Every stock change still writes a stock_movements row, so the
-- ledger stays the single record of what came in and went out.
-- Safe to run more than once.
-- ============================================================

-- ------------------------------------------------------------
-- Barcodes
-- ------------------------------------------------------------

create table if not exists public.product_barcodes (
  barcode text primary key
    check (barcode ~ '^[A-Za-z0-9._/+%$ -]{4,64}$'),

  product_id uuid not null
    references public.products(id)
    on delete cascade,

  size text,

  created_by uuid
    references auth.users(id)
    on delete set null,

  created_at timestamptz not null default now()
);

create index if not exists product_barcodes_product_idx
  on public.product_barcodes(product_id);

alter table public.product_barcodes enable row level security;

drop policy if exists "Admins can manage barcodes"
  on public.product_barcodes;

create policy "Admins can manage barcodes"
on public.product_barcodes
for all
to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

revoke all on table public.product_barcodes from anon;
revoke all on table public.product_barcodes from authenticated;
grant all on table public.product_barcodes to service_role;

-- ------------------------------------------------------------
-- Ledger detail: which barcode / size a movement came from
-- ------------------------------------------------------------

alter table public.stock_movements
  add column if not exists barcode text;

alter table public.stock_movements
  add column if not exists size text;

create index if not exists stock_movements_created_idx
  on public.stock_movements(created_at desc);

-- ------------------------------------------------------------
-- Link a barcode to a product
-- ------------------------------------------------------------

create or replace function public.admin_link_barcode(
  p_barcode text,
  p_product_id uuid,
  p_size text,
  p_created_by uuid
)
returns public.product_barcodes
language plpgsql
security definer
set search_path = public
as $$
declare
  v_barcode text := trim(coalesce(p_barcode, ''));
  v_row public.product_barcodes;
  v_product public.products;
  v_size text := nullif(trim(coalesce(p_size, '')), '');
begin
  if v_barcode = '' then
    raise exception 'Barcode is required.';
  end if;

  select * into v_product
  from public.products
  where id = p_product_id;

  if not found then
    raise exception 'Product not found.';
  end if;

  if v_size is not null and not (v_size = any(v_product.sizes)) then
    raise exception 'Size "%" is not one of this product''s sizes.', v_size;
  end if;

  select * into v_row
  from public.product_barcodes
  where barcode = v_barcode;

  if found and v_row.product_id <> p_product_id then
    raise exception 'This barcode is already linked to another product.';
  end if;

  insert into public.product_barcodes (barcode, product_id, size, created_by)
  values (v_barcode, p_product_id, v_size, p_created_by)
  on conflict (barcode) do update
    set size = excluded.size
  returning * into v_row;

  return v_row;
end;
$$;

-- ------------------------------------------------------------
-- Scan in / scan out
--
-- Positive delta = stock arriving. Negative delta = stock
-- leaving (sold in store, damaged, gifted...). Refuses to take
-- stock below what online shoppers have already reserved.
-- ------------------------------------------------------------

create or replace function public.admin_scan_adjust(
  p_barcode text,
  p_quantity_delta integer,
  p_reason text,
  p_created_by uuid
)
returns public.products
language plpgsql
security definer
set search_path = public
as $$
declare
  v_barcode text := trim(coalesce(p_barcode, ''));
  v_link public.product_barcodes;
  v_product public.products;
  v_new_stock integer;
begin
  if v_barcode = '' then
    raise exception 'Barcode is required.';
  end if;

  if p_quantity_delta is null or p_quantity_delta = 0 then
    raise exception 'Quantity cannot be zero.';
  end if;

  if abs(p_quantity_delta) > 10000 then
    raise exception 'Quantity is too large for a single scan.';
  end if;

  if p_reason is null or length(trim(p_reason)) = 0 then
    raise exception 'A reason is required.';
  end if;

  select * into v_link
  from public.product_barcodes
  where barcode = v_barcode;

  if not found then
    raise exception 'No product is linked to barcode %.', v_barcode;
  end if;

  select * into v_product
  from public.products
  where id = v_link.product_id
  for update;

  if not found then
    raise exception 'Product not found.';
  end if;

  v_new_stock := v_product.stock + p_quantity_delta;

  if v_new_stock < 0 then
    raise exception
      'Only % in stock for "%". Cannot take out %.',
      v_product.stock, v_product.name, abs(p_quantity_delta);
  end if;

  if v_new_stock < v_product.reserved_stock then
    raise exception
      '% of "%" are reserved by online orders that are still being paid for. Only % can be taken out right now.',
      v_product.reserved_stock, v_product.name,
      v_product.stock - v_product.reserved_stock;
  end if;

  update public.products
  set stock = v_new_stock,
      updated_at = now()
  where id = v_product.id
  returning * into v_product;

  insert into public.stock_movements (
    product_id, quantity_delta, stock_before, stock_after,
    reason, created_by, barcode, size
  )
  values (
    v_product.id, p_quantity_delta,
    v_new_stock - p_quantity_delta, v_new_stock,
    trim(p_reason), p_created_by, v_barcode, v_link.size
  );

  return v_product;
end;
$$;

-- ------------------------------------------------------------
-- Stock summary: how much is in, how much has gone out
-- ------------------------------------------------------------

create or replace function public.admin_stock_summary()
returns table (
  product_id uuid,
  units_in bigint,
  units_out bigint,
  units_sold_online bigint,
  last_movement_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    m.product_id,
    coalesce(sum(m.quantity_delta) filter (where m.quantity_delta > 0), 0) as units_in,
    coalesce(-sum(m.quantity_delta) filter (where m.quantity_delta < 0), 0) as units_out,
    coalesce(-sum(m.quantity_delta) filter (where m.order_id is not null and m.quantity_delta < 0), 0) as units_sold_online,
    max(m.created_at) as last_movement_at
  from public.stock_movements m
  group by m.product_id;
$$;

-- ------------------------------------------------------------
-- Function privileges: server (service role) only
-- ------------------------------------------------------------

revoke all on function public.admin_link_barcode(text, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.admin_link_barcode(text, uuid, text, uuid)
  to service_role;

revoke all on function public.admin_scan_adjust(text, integer, text, uuid)
  from public, anon, authenticated;
grant execute on function public.admin_scan_adjust(text, integer, text, uuid)
  to service_role;

revoke all on function public.admin_stock_summary()
  from public, anon, authenticated;
grant execute on function public.admin_stock_summary()
  to service_role;
