-- Panel de clientes: se agrega la cédula (customers.document_ci) al listado.
-- Cambia el tipo de retorno, así que hay que borrar y recrear la función.
drop function if exists public.admin_customers_overview();

create function public.admin_customers_overview()
 returns table(customer_id uuid, full_name text, email text, phone text, registered_at timestamp with time zone, orders_paid integer, total_spent_usd numeric, avg_ticket_usd numeric, first_purchase_at timestamp with time zone, last_purchase_at timestamp with time zone, abandoned_count integer, abandoned_value_usd numeric, last_abandoned_at timestamp with time zone, coupons_used integer, channels text, last_zone text, document_ci text)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'solo admin';
  end if;

  return query
  with pagas as (
    select o.customer_id,
           count(*)::int as n,
           coalesce(sum(o.total_amount), 0) as total,
           min(o.created_at) as primera,
           max(o.created_at) as ultima,
           count(*) filter (where o.coupon_id is not null)::int as cupones,
           string_agg(distinct coalesce(o.channel, 'web'), ', ') as canales
      from orders o
     where o.payment_status = 'paid'
     group by o.customer_id
  ),
  abandonos as (
    select o.customer_id,
           count(*)::int as n,
           coalesce(sum(o.total_amount), 0) as valor,
           max(o.created_at) as ultimo
      from orders o
     where o.payment_method = 'mercadopago'
       and o.payment_status is distinct from 'paid'
       and not exists (
         select 1 from orders p
          where p.customer_id = o.customer_id
            and p.payment_status = 'paid'
            and p.created_at >= o.created_at
            and p.created_at <= o.created_at + interval '24 hours'
       )
     group by o.customer_id
  ),
  ultima_zona as (
    select distinct on (o.customer_id) o.customer_id, o.shipping_zone
      from orders o
     where o.shipping_zone is not null
     order by o.customer_id, o.created_at desc
  )
  select c.id, c.full_name, c.email, c.phone, c.created_at,
         coalesce(p.n, 0),
         coalesce(p.total, 0),
         case when coalesce(p.n, 0) > 0 then round(p.total / p.n, 2) else 0 end,
         p.primera, p.ultima,
         coalesce(a.n, 0), coalesce(a.valor, 0), a.ultimo,
         coalesce(p.cupones, 0), coalesce(p.canales, ''), z.shipping_zone,
         nullif(c.document_ci, '')
    from customers c
    left join pagas p on p.customer_id = c.id
    left join abandonos a on a.customer_id = c.id
    left join ultima_zona z on z.customer_id = c.id
   where not c.internal
   order by coalesce(p.total, 0) desc, c.created_at desc;
end;
$function$;

-- Sólo la llama el panel (admin logueado); adentro igual se verifica is_admin().
revoke all on function public.admin_customers_overview() from public, anon;
grant execute on function public.admin_customers_overview() to authenticated, service_role;
