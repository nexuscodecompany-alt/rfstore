-- 04/12/2026 — "Último ingreso de CDR sin modificar" (listado admin de productos).
--
-- products no tenía ninguna señal de "un admin tocó este producto": no hay
-- updated_at, seen_at sólo dice que se marcó como visto, y la categoría la pone
-- sola el mapeo automático de CDR (cdr_category_map), así que "tiene categoría"
-- tampoco distingue. Agregamos admin_edited_at y lo completa un TRIGGER (no el
-- front): así cuenta cualquier edición del admin (form, activar/inactivar,
-- candados, márgenes) y nunca la sincronización, que corre como service_role.
--
-- Regla: se marca sólo si el que actualiza es admin (is_admin(), auth.uid()) Y
-- cambió de verdad alguna columna que el admin edita. mark_products_seen (que
-- también corre como admin) sólo toca seen_at, así que NO cuenta como edición.

alter table public.products
  add column if not exists admin_edited_at timestamptz;

comment on column public.products.admin_edited_at is
  'Última vez que un ADMIN cambió datos del producto (trigger products_track_admin_edit). NULL = tal cual llegó de CDR / nunca editado.';

create or replace function public.trg_products_track_admin_edit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not public.is_admin() then
    return new;
  end if;

  -- brand_id y fulfillment NO cuentan: los cambian en masa trigger_brand_claim_cdr_products,
  -- receive_purchase y set_owned_stock dentro de la sesión del admin.
  if (new.name, new.slug, new.features, new.description, new.images,
      new.category_id, new.subcategory_id, new.active,
      new.price_usd, new.markup_percent, new.content_locked, new.stock_locked,
      new.price_locked, new.margin_override_percent,
      new.ml_margin_override_percent, new.online_payment, new.pvp_floor,
      new.web_price_floor_usd, new.ml_price_floor_usd, new.ml_skip,
      new.stock_alert_enabled, new.stock_alert_threshold)
     is distinct from
     (old.name, old.slug, old.features, old.description, old.images,
      old.category_id, old.subcategory_id, old.active,
      old.price_usd, old.markup_percent, old.content_locked, old.stock_locked,
      old.price_locked, old.margin_override_percent,
      old.ml_margin_override_percent, old.online_payment, old.pvp_floor,
      old.web_price_floor_usd, old.ml_price_floor_usd, old.ml_skip,
      old.stock_alert_enabled, old.stock_alert_threshold)
  then
    new.admin_edited_at := now();
  end if;

  return new;
end;
$$;

revoke all on function public.trg_products_track_admin_edit() from public, anon, authenticated;

drop trigger if exists products_track_admin_edit on public.products;
create trigger products_track_admin_edit
  before update on public.products
  for each row execute function public.trg_products_track_admin_edit();

-- Backfill aproximado: no hay historial de ediciones, así que marcamos como
-- "modificados" los CDR que tienen rastros inequívocos de trabajo manual
-- (candados de sync, márgenes manuales o pisos de precio). El resto arranca NULL.
update public.products
   set admin_edited_at = now()
 where source = 'cdr'
   and admin_edited_at is null
   and (content_locked or price_locked or stock_locked
        or margin_override_percent is not null
        or ml_margin_override_percent is not null
        or web_price_floor_usd is not null
        or ml_price_floor_usd is not null);

-- El listado filtra source='cdr' + admin_edited_at is null, ordenado por alta.
create index if not exists products_cdr_unedited_created_idx
  on public.products (created_at desc)
  where source = 'cdr' and admin_edited_at is null;
