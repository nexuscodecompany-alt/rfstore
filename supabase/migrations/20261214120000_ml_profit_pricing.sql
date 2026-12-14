-- Precio ML por GANANCIA NETA (14/12/2026).
-- En vez de un recargo sobre el costo, se fija la ganancia que tiene que quedar despues de
-- los costos de ML (comision + cargo fijo + envio). Formula en _shared/ml-pricing.ts.
-- Se activa con ml_pricing_config.mode = 'profit'; hasta entonces nada cambia de precio.

-- Costos REALES de ML por publicacion (los trae la edge ml-fees-refresh desde la API).
alter table public.ml_item_mapping
  add column if not exists fee_commission_pct numeric,   -- % de comision (listing_prices, por categoria y tipo)
  add column if not exists fee_shipping_uyu numeric,     -- lo que paga el vendedor de envio cuando le toca
  add column if not exists fees_checked_at timestamptz,
  add column if not exists fees_error text;

comment on column public.ml_item_mapping.fee_commission_pct is 'Comision real de ML (%) segun API listing_prices; null = usar respaldo de ml_pricing_config.profit';
comment on column public.ml_item_mapping.fee_shipping_uyu is 'Costo de envio que paga el vendedor (UYU) segun API shipping_options/free; null = usar respaldo';

-- Excepcion de ganancia por producto (modo profit). Independiente del recargo manual
-- (ml_margin_override_percent, modo markup).
alter table public.products
  add column if not exists ml_profit_override_percent numeric;

comment on column public.products.ml_profit_override_percent is 'Ganancia neta % en ML para este producto (pisa tramo/categoria). Solo modo profit.';

-- Cambiar la excepcion de ganancia / recargo manual tambien reprecia.
create or replace function public.trg_products_ml_reprice_on_cost()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.price_usd is not distinct from old.price_usd
     and new.category_id is not distinct from old.category_id
     and new.subcategory_id is not distinct from old.subcategory_id
     and new.ml_price_floor_usd is not distinct from old.ml_price_floor_usd
     and new.ml_profit_override_percent is not distinct from old.ml_profit_override_percent
     and new.ml_margin_override_percent is not distinct from old.ml_margin_override_percent then
    return null;
  end if;
  if coalesce(new.price_usd, 0) <= 0 then
    return null;
  end if;
  if not exists (select 1 from public.ml_item_mapping m
                  where m.product_id = new.id and m.status in ('active','paused')) then
    return null;
  end if;

  insert into public.ml_reprice_pending (product_id, old_cost, new_cost)
  values (new.id, old.price_usd, new.price_usd)
  on conflict (product_id) do update
    set new_cost = excluded.new_cost, queued_at = now(), dispatched_at = null;
  return null;
end;
$function$;

drop trigger if exists products_ml_reprice_on_cost on public.products;
create trigger products_ml_reprice_on_cost
  after update of price_usd, category_id, subcategory_id, pvp_floor, cdr_pvp_usd, cdr_pvpml_usd,
                  ml_profit_override_percent, ml_margin_override_percent
  on public.products
  for each row execute function public.trg_products_ml_reprice_on_cost();

-- Si cambian los costos reales de ML de una publicacion y el modo es 'profit', reprecia.
create or replace function public.trg_ml_mapping_fees_reprice()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.fee_commission_pct is not distinct from old.fee_commission_pct
     and new.fee_shipping_uyu is not distinct from old.fee_shipping_uyu then
    return null;
  end if;
  if new.status not in ('active','paused') then
    return null;
  end if;
  if coalesce((select value->>'mode' from public.app_settings where key = 'ml_pricing_config'), 'markup') <> 'profit' then
    return null;
  end if;
  insert into public.ml_reprice_pending (product_id, old_cost, new_cost)
  select new.product_id, p.price_usd, p.price_usd from public.products p
   where p.id = new.product_id and coalesce(p.price_usd, 0) > 0
  on conflict (product_id) do update
    set queued_at = now(), dispatched_at = null;
  return null;
end;
$function$;

drop trigger if exists ml_mapping_fees_reprice on public.ml_item_mapping;
create trigger ml_mapping_fees_reprice
  after update of fee_commission_pct, fee_shipping_uyu on public.ml_item_mapping
  for each row execute function public.trg_ml_mapping_fees_reprice();

revoke all on function public.trg_ml_mapping_fees_reprice() from public, anon, authenticated;

-- Cron: refresca los costos de ML de las publicaciones vivas (las nunca revisadas primero,
-- despues las de mas de 7 dias). Solo despierta la edge si hay algo para revisar.
create or replace function public.ml_fees_refresh_tick()
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'vault', 'net'
as $function$
declare
  v_token text;
begin
  if not exists (
    select 1 from public.ml_item_mapping
     where status in ('active','paused')
       and (fees_checked_at is null or fees_checked_at < now() - interval '7 days')
  ) then
    return;
  end if;
  select decrypted_secret into v_token from vault.decrypted_secrets where name = 'cdr_sync_jwt' limit 1;
  if v_token is null or v_token = '' then
    raise notice 'cdr_sync_jwt no esta en Vault - ml-fees-refresh no se invoca';
    return;
  end if;
  perform net.http_post(
    url := 'https://bwjptocnkqedakdibosu.supabase.co/functions/v1/ml-fees-refresh',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || v_token),
    body := jsonb_build_object('limit', 150, 'source', 'cron'),
    timeout_milliseconds := 140000
  );
end;
$function$;

revoke all on function public.ml_fees_refresh_tick() from public, anon, authenticated;
grant execute on function public.ml_fees_refresh_tick() to service_role;

-- jobid 40: cada 10 min, 150 publicaciones por corrida (~50 s).
select cron.schedule('ml-fees-refresh', '*/10 * * * *', 'select public.ml_fees_refresh_tick();');
