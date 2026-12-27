-- Sales per product (gift type) per day, for the money dashboard's "By product" table, so products without ads
-- show their organic sales too. Read by GET /api/admin/daily (docs/DASHBOARD.md). Needs migration 0010.
-- Safe to run at any time.

-- One row per day (India time) and product with sales, newest first, for the last `days` days:
--   product    the gift's occasion ('birthday', 'apology', 'iloveyou', ...), or 'deleted' if the gift is gone
--   sales      paid orders
--   ad_sales   of those, the ones whose buyer arrived from a Meta ad click (as in daily_report)
--   revenue    what was paid (rupees)
create or replace function public.product_report(days integer default 120)
returns table (day date, product text, sales bigint, ad_sales bigint, revenue numeric)
language sql stable security definer set search_path = public as $$
  with b as (
    select greatest(1, least(coalesce(days, 120), 400)) as n, (now() at time zone 'Asia/Kolkata')::date as today
  ),
  since as (
    select ((b.today - (b.n - 1))::timestamp at time zone 'Asia/Kolkata') as t from b
  )
  select (p.paid_at at time zone 'Asia/Kolkata')::date as day,
    case when g.id is null then 'deleted' else coalesce(g.gift ->> 'occasion', 'birthday') end as product,
    count(*) as sales,
    count(*) filter (where p.attribution ? 'fbc' or lower(coalesce(p.attribution ->> 'utm_source', '')) in ('meta', 'facebook', 'fb', 'instagram', 'ig')) as ad_sales,
    round(sum(p.amount) / 100.0, 2) as revenue
  from public.payments p
  left join public.gifts g on g.id = p.gift_id, since
  where p.status = 'paid' and p.paid_at >= since.t
  group by 1, 2
  order by 1 desc, 3 desc;
$$;

-- Server only: the service-role key calls it; the public (anon) key must not.
revoke all on function public.product_report(integer) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on function public.product_report(integer) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on function public.product_report(integer) from authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.product_report(integer) to service_role; end if;
end $$;
