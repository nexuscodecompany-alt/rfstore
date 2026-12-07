-- 07/12/2026 — bug reportado por el dueño (captura): notebook + auriculares +
-- memoria + cable, todos sumados desde "Sumá a tu compra", y en el checkout sólo
-- los auriculares quedaban con 5%.
--
-- Causa: el bloque de recomendaciones se recalcula con TODO lo que hay en el
-- carrito (al sumar los auriculares aparecen memoria y cable, que son
-- recomendaciones de los auriculares), pero rf_cart_lines sólo aceptaba como
-- recomendado lo que se recomienda para los productos PRINCIPALES.
--
-- Ahora: un adicional lleva el % si es recomendación de cualquier otro producto
-- del carrito. Sigue igual: 5% a cada adicional, nunca al más caro, y tiene que
-- haber al menos un producto principal (no adicional) en el carrito.

begin;

create or replace function public.rf_cart_lines(p_items jsonb)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_pct numeric := 0;
  v_main uuid[];
  v_main_units int := 0;
  v_out jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then return null; end if;

  select least(90, greatest(0, coalesce((s.value->>'discount_percent')::numeric, 0)))
    into v_pct
    from app_settings s where s.key = 'checkout_extras_config';
  v_pct := coalesce(v_pct, 0);

  -- Lo que el cliente eligió (no entró como adicional).
  select coalesce(array_agg(distinct (e->>'variant_id')::uuid), '{}'),
         coalesce(sum(greatest(0, (e->>'quantity')::int)), 0)
    into v_main, v_main_units
    from jsonb_array_elements(p_items) e
   where not coalesce((e->>'is_extra')::boolean, false);

  with base as (
    select e.ord,
           v.id as vid,
           greatest(0, (e.val->>'quantity')::int) as qty,
           public.rf_sale_price(
             case when p.source = 'cdr' then coalesce(p.price_usd, 0)
                  else coalesce(v.price, 0) end,
             p.margin_override_percent, p.web_price_floor_usd) as list_price,
           case when p.source = 'cdr' then nullif(p.price_usd, 0)
                else nullif(v.price, 0) end as cost,
           coalesce((e.val->>'is_extra')::boolean, false) as is_extra,
           nullif(e.val->>'extra_source', '') as extra_source
      from jsonb_array_elements(p_items) with ordinality as e(val, ord)
      join variants v on v.id = (e.val->>'variant_id')::uuid
      join products p on p.id = v.product_id
  ),
  marcado as (
    select b.*,
           row_number() over (order by b.list_price desc, b.ord) as rk_precio,
           -- Vale si es recomendación de CUALQUIER otro producto del carrito
           -- (también de otro adicional): es lo mismo que ofrece "Sumá a tu compra",
           -- que se recalcula con todo lo que ya hay en el carrito.
           (v_pct > 0 and cardinality(v_main) > 0 and b.is_extra and exists (
              select 1
                from public.get_checkout_extras(
                       (select array_agg(b2.vid) from base b2 where b2.ord <> b.ord), 1000) x
               where x.extra_variant_id = b.vid)) as recomendado
      from base b
  ),
  calc as (
    select m.*,
           (v_pct > 0 and m.recomendado and m.rk_precio > 1 and m.qty > 0) as con_desc
      from marcado m
  )
  select jsonb_agg(jsonb_build_object(
           'variant_id',   c.vid,
           'quantity',     c.qty,
           'price',        case when c.con_desc
                                then round((c.list_price * (1 - v_pct / 100) * least(c.qty, v_main_units)
                                            + c.list_price * greatest(0, c.qty - v_main_units)) / c.qty, 2)
                                else c.list_price end,
           'list_price',   c.list_price,
           'extra_discount_percent', case when c.con_desc then v_pct else 0 end,
           'cost',         c.cost,
           'is_extra',     c.is_extra,
           'extra_source', case when c.is_extra then c.extra_source else null end)
         order by c.ord)
    into v_out
    from calc c;

  return v_out;
end;
$function$;

revoke all on function public.rf_cart_lines(jsonb) from public, anon, authenticated;
grant execute on function public.rf_cart_lines(jsonb) to service_role;

commit;
