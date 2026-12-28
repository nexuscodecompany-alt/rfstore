-- Totales "cerrados": cada venta en dólares se pasa a pesos con el dólar BROU del día
-- de la venta, no con el de hoy (pedido 28/12/2026: el total del mes se movía solo).
--
-- Va en una columna aparte: fx_rate vale 1 en las ventas manuales en USD y otros
-- cálculos (costos, Excel, triggers) dependen de eso.

alter table public.orders add column if not exists fx_rate_closed numeric;
comment on column public.orders.fx_rate_closed is
  'Pesos por dólar del día de la venta, fijo. Sólo para reportes (dashboard_overview).';

-- Cotización guardada en la venta más cercana en el tiempo (ML y web la traen casi a diario).
create or replace function public.fx_rate_cercano(p_at timestamptz)
returns numeric
language sql stable security definer set search_path to 'public'
as $$
  select h.fx_rate from orders h
   where h.fx_rate > 1
     and h.created_at between p_at - interval '30 days' and p_at + interval '30 days'
   order by abs(extract(epoch from h.created_at - p_at)), h.id
   limit 1
$$;
revoke all on function public.fx_rate_cercano(timestamptz) from public, anon, authenticated;

create or replace function public.trg_orders_fx_closed()
returns trigger
language plpgsql security definer set search_path to 'public'
as $$
declare
  v_dia date := (new.created_at at time zone 'America/Montevideo')::date;
  v_hoy date := (now() at time zone 'America/Montevideo')::date;
begin
  -- La venta trae su propia cotización: manda esa.
  if new.fx_rate > 1 then
    new.fx_rate_closed := new.fx_rate;
    return new;
  end if;
  -- Editar una venta sin cambiarle el día no mueve la cotización.
  if tg_op = 'UPDATE' and old.fx_rate_closed is not null and coalesce(old.fx_rate, 1) <= 1
     and (old.created_at at time zone 'America/Montevideo')::date = v_dia then
    new.fx_rate_closed := old.fx_rate_closed;
    return new;
  end if;
  new.fx_rate_closed := null;
  if v_dia < v_hoy then
    new.fx_rate_closed := fx_rate_cercano(new.created_at);
  end if;
  if new.fx_rate_closed is null then
    select nullif((value->>'rate')::numeric, 0) into new.fx_rate_closed
      from app_settings where key = 'usd_uyu_rate_cache';
  end if;
  return new;
end;
$$;
revoke all on function public.trg_orders_fx_closed() from public, anon, authenticated;

-- "orders_z...": corre después de orders_fill_fx (los triggers van por orden alfabético).
drop trigger if exists orders_z_fx_closed on public.orders;
create trigger orders_z_fx_closed
  before insert or update of fx_rate, created_at on public.orders
  for each row execute function public.trg_orders_fx_closed();

update public.orders o
   set fx_rate_closed = case when o.fx_rate > 1 then o.fx_rate else public.fx_rate_cercano(o.created_at) end
 where o.fx_rate_closed is null;

-- dashboard_overview: suma las ventas en USD ya pasadas a pesos, orden por orden, con
-- las mismas cuentas que usd_revenue / usd_cost / usd_commission / usd_shipping / usd_other.
do $do$
declare
  v_def text := pg_get_functiondef('public.dashboard_overview(timestamptz,timestamptz)'::regprocedure);
  v_new text;
begin
  if position('usd_revenue_uyu' in v_def) > 0 then return; end if;
  v_new := regexp_replace(v_def, '\n  \) into result;', $r$
  ) || (
    select jsonb_build_object(
      'usd_revenue_uyu', coalesce(sum(x.venta * x.fx), 0),
      'usd_net_uyu', coalesce(sum((x.venta - x.costo - x.gastos) * x.fx), 0),
      'usd_sin_cotizacion', count(*) filter (where x.fx is null))
    from (
      select coalesce(o.total_amount, 0) as venta,
             o.fx_rate_closed as fx,
             coalesce(o.ml_commission_usd,0) + coalesce(o.ml_shipping_cost_usd,0) + coalesce(o.shipping_cost_usd,0) + coalesce(o.ml_other_costs_usd,0) as gastos,
             case when o.channel = 'manual' then coalesce(o.manual_cost_usd, 0)
                  else coalesce((select sum(coalesce(oi.cost_usd, pr.price_usd, 0) * 1.22 * oi.quantity)
                                   from order_items oi
                                   left join variants v on v.id = oi.variant_id
                                   left join products pr on pr.id = v.product_id
                                  where oi.order_id = o.id), 0) end as costo
        from orders o
       where o.payment_status='paid' and coalesce(o.ml_currency,'USD')='USD'
         and lower(coalesce(o.status,'')) not in ('cancelado','rechazado','expirado','cancelled')
         and o.created_at>=p_from and o.created_at<=p_to
    ) x
  ) into result;$r$);
  if v_new = v_def then raise exception 'dashboard_overview cambió: no se encontró dónde agregar'; end if;
  execute v_new;
end
$do$;
