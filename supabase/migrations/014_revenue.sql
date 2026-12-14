-- ============================================================
-- Migration 014: revenue, online and in store
--
-- Online = orders Paynow confirmed as paid. In store = sales staff
-- recorded, minus cancelled ones. Days follow Zimbabwe time.
-- Server only. Safe to re-run.
-- ============================================================

create or replace function public.revenue_report(p_from timestamptz, p_bucket text)
returns jsonb
language sql stable security definer set search_path = public
as $$
  with money as (
    select created_at, total_cents, 'online' as source, null::uuid as seller
    from public.orders where status::text in ('paid', 'fulfilled') and (p_from is null or created_at >= p_from)
    union all
    select created_at, total_cents, 'store', sold_by
    from public.store_sales where voided_at is null and (p_from is null or created_at >= p_from)
  ),
  unit as (select case when p_bucket = 'month' then 'month' else 'day' end as u),
  span as (
    select date_trunc(u, coalesce(p_from, (select min(created_at) from money), now()) at time zone 'Africa/Harare') as first,
           date_trunc(u, now() at time zone 'Africa/Harare') as last, u
    from unit
  ),
  buckets as (
    select generate_series(first, last, case when u = 'month' then interval '1 month' else interval '1 day' end) as b from span
  ),
  items as (
    select i.product_name as name, i.quantity, i.line_total_cents as cents
    from public.order_items i join public.orders o on o.id = i.order_id
    where o.status::text in ('paid', 'fulfilled') and (p_from is null or o.created_at >= p_from)
    union all
    select i.product_name, i.quantity, i.quantity * i.unit_price_cents
    from public.store_sale_items i join public.store_sales s on s.id = i.sale_id
    where s.voided_at is null and (p_from is null or s.created_at >= p_from)
  )
  select jsonb_build_object(
    'onlineCents', coalesce((select sum(total_cents) from money where source = 'online'), 0),
    'onlineSales', (select count(*) from money where source = 'online'),
    'storeCents', coalesce((select sum(total_cents) from money where source = 'store'), 0),
    'storeSales', (select count(*) from money where source = 'store'),
    'buckets', (
      select coalesce(jsonb_agg(jsonb_build_object('date', to_char(b, 'YYYY-MM-DD'), 'onlineCents', online, 'storeCents', store) order by b), '[]')
      from (
        select b,
          coalesce(sum(total_cents) filter (where source = 'online'), 0) as online,
          coalesce(sum(total_cents) filter (where source = 'store'), 0) as store
        from buckets cross join unit
        left join money on date_trunc(u, money.created_at at time zone 'Africa/Harare') = b
        group by b
      ) d
    ),
    'sellers', (
      select coalesce(jsonb_agg(jsonb_build_object('id', seller, 'sales', n, 'cents', cents) order by cents desc), '[]')
      from (select seller, count(*) as n, sum(total_cents) as cents from money where source = 'store' group by seller) s
    ),
    'top', (
      select coalesce(jsonb_agg(jsonb_build_object('name', name, 'units', units, 'cents', cents) order by units desc, name), '[]')
      from (select name, sum(quantity) as units, sum(cents) as cents from items group by name order by units desc, name limit 5) t
    )
  );
$$;

-- One person's own total, however many sales the page lists.
create or replace function public.seller_totals(p_sold_by uuid, p_from timestamptz)
returns table (sales bigint, cents bigint)
language sql stable security definer set search_path = public
as $$
  select count(*), coalesce(sum(total_cents), 0) from public.store_sales
  where sold_by = p_sold_by and voided_at is null and (p_from is null or created_at >= p_from);
$$;

revoke all on function public.revenue_report(timestamptz, text), public.seller_totals(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.revenue_report(timestamptz, text), public.seller_totals(uuid, timestamptz) to service_role;
