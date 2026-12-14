-- ============================================================
-- Migration 013: staff logins and in-store sales
--
-- The owner hires staff; staff sign in with a username, email or
-- phone number plus a password, and can only sell. Every sale lowers
-- stock, writes the ledger and remembers who made it.
--
-- Browsers never touch these tables: only server code can.
-- Safe to re-run.
-- ============================================================

create table if not exists public.staff_members (
  id uuid primary key references auth.users(id) on delete restrict,
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9._-]{2,23}$'),
  email text unique,
  phone text unique,
  auth_email text not null unique,
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (email is not null or phone is not null)
);

create table if not exists public.store_sales (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  sale_number text not null unique,
  sold_by uuid not null references auth.users(id) on delete restrict,
  payment_method text not null check (payment_method in ('cash', 'ecocash', 'onemoney', 'card')),
  total_cents integer not null check (total_cents >= 0),
  voided_at timestamptz,
  voided_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists store_sales_seller_idx on public.store_sales (sold_by, created_at desc);
create index if not exists store_sales_created_idx on public.store_sales (created_at desc);

create table if not exists public.store_sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.store_sales(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  product_name text not null,
  size text,
  quantity integer not null check (quantity > 0),
  unit_price_cents integer not null check (unit_price_cents >= 0)
);

create index if not exists store_sale_items_sale_idx on public.store_sale_items (sale_id);

-- Wrong-password counter, so passwords cannot be guessed by brute force.
create table if not exists public.login_attempts (
  login_key text primary key,
  failures integer not null default 0,
  window_started_at timestamptz not null default now()
);

alter table public.staff_members enable row level security;
alter table public.store_sales enable row level security;
alter table public.store_sale_items enable row level security;
alter table public.login_attempts enable row level security;

revoke all on table public.staff_members, public.store_sales, public.store_sale_items, public.login_attempts from anon, authenticated;
grant all on table public.staff_members, public.store_sales, public.store_sale_items, public.login_attempts to service_role;

-- ------------------------------------------------------------
-- Login limit: 8 wrong passwords locks that login for 15 minutes
-- ------------------------------------------------------------

create or replace function public.login_allowed(p_key text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select not exists (
    select 1 from public.login_attempts
    where login_key = p_key and failures >= 8
      and window_started_at > now() - interval '15 minutes'
  );
$$;

create or replace function public.login_result(p_key text, p_success boolean)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_success then
    delete from public.login_attempts where login_key = p_key;
    return;
  end if;

  insert into public.login_attempts as a (login_key, failures) values (p_key, 1)
  on conflict (login_key) do update set
    failures = case when a.window_started_at < now() - interval '15 minutes' then 1 else a.failures + 1 end,
    window_started_at = case when a.window_started_at < now() - interval '15 minutes' then now() else a.window_started_at end;

  delete from public.login_attempts where window_started_at < now() - interval '1 day';
end;
$$;

-- ------------------------------------------------------------
-- Record a sale. Prices come from the database, never the till.
-- p_request_id makes a double tap or a retry count once.
-- ------------------------------------------------------------

create or replace function public.record_store_sale(
  p_sold_by uuid, p_items jsonb, p_payment_method text, p_request_id uuid
)
returns public.store_sales
language plpgsql security definer set search_path = public
as $$
declare
  v_sale public.store_sales;
  v_product public.products;
  v_need record;
  v_item record;
  v_total integer := 0;
  v_stock integer;
begin
  if not exists (select 1 from public.staff_members where id = p_sold_by and active)
     and not exists (select 1 from public.profiles where id = p_sold_by and role = 'admin') then
    raise exception 'This login cannot record sales.';
  end if;

  if p_request_id is null then raise exception 'A request id is required.'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_sale from public.store_sales where request_id = p_request_id;
  if found then
    if v_sale.sold_by <> p_sold_by then raise exception 'This sale was already recorded.'; end if;
    return v_sale;
  end if;

  if p_payment_method is null or p_payment_method not in ('cash', 'ecocash', 'onemoney', 'card') then
    raise exception 'Choose how the customer paid.';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 50 then
    raise exception 'Add at least one item to the sale.';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_items) as i(slug text, size text, quantity integer)
    where i.slug is null or i.quantity is null or i.quantity not between 1 and 100
  ) then
    raise exception 'Every item needs a quantity between 1 and 100.';
  end if;

  -- Lock in a fixed order so two tills can never deadlock.
  for v_need in
    select p.id, i.slug, sum(i.quantity)::integer as quantity
    from jsonb_to_recordset(p_items) as i(slug text, size text, quantity integer)
    left join public.products p on p.slug = i.slug
    group by p.id, i.slug order by p.id
  loop
    select * into v_product from public.products where id = v_need.id and active for update;
    if not found then raise exception 'One of these items is no longer for sale.'; end if;
    if v_product.stock - v_product.reserved_stock < v_need.quantity then
      raise exception 'Only % of "%" can be sold right now.',
        greatest(v_product.stock - v_product.reserved_stock, 0), v_product.name;
    end if;
    v_total := v_total + v_product.price_cents * v_need.quantity;
  end loop;

  insert into public.store_sales (request_id, sale_number, sold_by, payment_method, total_cents)
  values (
    p_request_id,
    'S-' || to_char(now() at time zone 'Africa/Harare', 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)),
    p_sold_by, p_payment_method, v_total
  )
  returning * into v_sale;

  for v_item in
    select * from jsonb_to_recordset(p_items) as i(slug text, size text, quantity integer)
  loop
    select * into v_product from public.products where slug = v_item.slug;

    if coalesce(array_length(v_product.sizes, 1), 0) > 1
       and (v_item.size is null or not (v_item.size = any (v_product.sizes))) then
      raise exception 'Choose a size for "%".', v_product.name;
    end if;

    update public.products set stock = stock - v_item.quantity, updated_at = now()
    where id = v_product.id returning stock into v_stock;

    insert into public.store_sale_items (sale_id, product_id, product_name, size, quantity, unit_price_cents)
    values (v_sale.id, v_product.id, v_product.name, v_item.size, v_item.quantity, v_product.price_cents);

    insert into public.stock_movements (product_id, quantity_delta, stock_before, stock_after, reason, created_by, size)
    values (v_product.id, -v_item.quantity, v_stock + v_item.quantity, v_stock, 'sold-in-store', p_sold_by, v_item.size);
  end loop;

  return v_sale;
end;
$$;

-- ------------------------------------------------------------
-- Cancel a sale made by mistake: the stock goes back. Owner only.
-- ------------------------------------------------------------

create or replace function public.void_store_sale(p_sale_id uuid, p_voided_by uuid)
returns public.store_sales
language plpgsql security definer set search_path = public
as $$
declare
  v_sale public.store_sales;
  v_item record;
  v_stock integer;
begin
  if not exists (select 1 from public.profiles where id = p_voided_by and role = 'admin') then
    raise exception 'Only the owner can cancel a sale.';
  end if;

  select * into v_sale from public.store_sales where id = p_sale_id for update;
  if not found then raise exception 'Sale not found.'; end if;
  if v_sale.voided_at is not null then raise exception 'This sale was already cancelled.'; end if;

  for v_item in select * from public.store_sale_items where sale_id = p_sale_id order by product_id loop
    update public.products set stock = stock + v_item.quantity, updated_at = now()
    where id = v_item.product_id returning stock into v_stock;
    insert into public.stock_movements (product_id, quantity_delta, stock_before, stock_after, reason, created_by, size)
    values (v_item.product_id, v_item.quantity, v_stock - v_item.quantity, v_stock, 'sale-cancelled', p_voided_by, v_item.size);
  end loop;

  update public.store_sales set voided_at = now(), voided_by = p_voided_by
  where id = p_sale_id returning * into v_sale;
  return v_sale;
end;
$$;

create or replace function public.staff_sales_totals()
returns table (sold_by uuid, sales_today bigint, cents_today bigint, sales_all bigint, cents_all bigint)
language sql stable security definer set search_path = public
as $$
  select s.sold_by,
    count(*) filter (where s.created_at >= d.start),
    coalesce(sum(s.total_cents) filter (where s.created_at >= d.start), 0),
    count(*), coalesce(sum(s.total_cents), 0)
  from public.store_sales s
  cross join (select date_trunc('day', now() at time zone 'Africa/Harare') at time zone 'Africa/Harare' as start) d
  where s.voided_at is null
  group by s.sold_by;
$$;

revoke all on function public.login_allowed(text), public.login_result(text, boolean),
  public.record_store_sale(uuid, jsonb, text, uuid), public.void_store_sale(uuid, uuid),
  public.staff_sales_totals() from public, anon, authenticated;
grant execute on function public.login_allowed(text), public.login_result(text, boolean),
  public.record_store_sale(uuid, jsonb, text, uuid), public.void_store_sale(uuid, uuid),
  public.staff_sales_totals() to service_role;
