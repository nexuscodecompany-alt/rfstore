-- Corrección del dueño 05/12/2026: el descuento por sumar productos es SÓLO
-- para los productos que se agregan desde las recomendaciones ("Sumá a tu
-- compra"), no para cualquier cosa que haya en el carrito.
--
--   * Cada adicional recomendado lleva X% (checkout_extras_config.discount_percent,
--     0 = apagado), por unidad.
--   * El producto más caro del carrito nunca lleva descuento (aunque haya
--     entrado como adicional).
--   * Lo que se agrega desde la tienda (otra compu, otro producto cualquiera)
--     va a precio lleno.
--   * El adicional tiene que ser uno que el servidor ofrece para lo que hay en
--     el carrito (get_checkout_extras): marcar is_extra a mano no da descuento.
--   * Tope: unidades con descuento <= unidades de lo principal (no 50 mouses
--     con descuento por 1 notebook); las de más van a precio de lista.
--
-- Sigue sin acumularse con cupones (apply_coupon / place_cdr_order /
-- mp-create-preference no cambian: leen price vs list_price de esta función).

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

  with elig as (
    select distinct x.extra_variant_id as e_vid
      from public.get_checkout_extras(v_main, 1000) x
     where v_pct > 0 and cardinality(v_main) > 0
  ),
  base as (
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
           (b.is_extra and exists (select 1 from elig where elig.e_vid = b.vid)) as recomendado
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

-- apply_coupon: ahora le pasa a rf_cart_lines qué entró desde las recomendaciones
-- (antes las mandaba sin is_extra y el descuento por sumar le daba 0).
create or replace function public.apply_coupon(p_code text, p_items jsonb, p_subtotal numeric, p_shipping numeric default 0, p_payment_method text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  c public.coupons;
  v_elig numeric := 0;
  v_disc numeric := 0;
  v_free boolean := false;
  v_fx numeric;
  v_uid uuid := auth.uid();
  v_customer_id uuid;
  v_metodos text[];
  v_label text;
  v_lineas jsonb;
  v_list_sub numeric;
  v_bundle numeric := 0;
  v_valor numeric;
begin
  -- Precios del SERVIDOR (no los que manda el navegador): subtotal a precio de
  -- lista y cuánto da el descuento por sumar productos. Si el cupón gana, la
  -- compra va a precio de lista + cupón; si no, el cupón no se aplica.
  if p_items is not null and jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 0
     and not exists (select 1 from jsonb_array_elements(p_items) e
                      where coalesce(e->>'quantity', '') !~ '^[0-9]+$'
                         or (e->>'quantity')::int < 1 or (e->>'quantity')::int > 99
                         or coalesce(e->>'variant_id', '') = '') then
    v_lineas := public.rf_cart_lines(
                  (select jsonb_agg(jsonb_build_object('variant_id', e->>'variant_id',
                                                       'quantity', (e->>'quantity')::int,
                                                       -- lo recomendado es lo único con descuento por sumar
                                                       'is_extra', coalesce((e->>'is_extra')::boolean, false),
                                                       'extra_source', e->>'extra_source'))
                     from jsonb_array_elements(p_items) e));
  end if;
  if v_lineas is not null then
    select coalesce(sum((l->>'list_price')::numeric * (l->>'quantity')::int), 0),
           coalesce(sum(((l->>'list_price')::numeric - (l->>'price')::numeric) * (l->>'quantity')::int), 0)
      into v_list_sub, v_bundle
      from jsonb_array_elements(v_lineas) l;
  else
    v_list_sub := coalesce(p_subtotal, 0);
  end if;

  select * into c from public.coupons where upper(code) = upper(trim(p_code)) limit 1;
  if not found then return jsonb_build_object('valid',false,'reason','Código inválido'); end if;
  if not c.active then return jsonb_build_object('valid',false,'reason','Cupón inactivo'); end if;
  if c.expires_at is not null and c.expires_at < now() then
    return jsonb_build_object('valid',false,'reason','Cupón vencido'); end if;
  if c.max_uses is not null and c.used_count >= c.max_uses then
    return jsonb_build_object('valid',false,'reason','Cupón agotado'); end if;
  if c.min_order_usd is not null and v_list_sub < c.min_order_usd then
    return jsonb_build_object('valid',false,'reason','Mínimo de compra USD '||c.min_order_usd); end if;

  -- Cupón personal: sólo el cliente al que se le emitió.
  if c.customer_id is not null then
    if v_uid is null then
      return jsonb_build_object('valid',false,'reason','Iniciá sesión para usar este cupón'); end if;
    select id into v_customer_id from customers where user_id = v_uid limit 1;
    if v_customer_id is null or v_customer_id <> c.customer_id then
      return jsonb_build_object('valid',false,'reason','Este cupón es personal y no corresponde a tu cuenta'); end if;
  end if;

  -- Bienvenida: sólo si el cliente todavía no tiene ninguna compra cobrada.
  -- Se mira la cuenta que COMPRA (el cupón pedido por mail no tiene customer_id).
  if c.kind = 'welcome' then
    if v_uid is null then
      return jsonb_build_object('valid',false,'reason','Iniciá sesión para usar este cupón'); end if;
    if v_customer_id is null then
      select id into v_customer_id from customers where user_id = v_uid limit 1;
    end if;
    if exists (select 1 from orders o
                where o.customer_id in (v_customer_id, c.customer_id)
                  and o.payment_status = 'paid') then
      return jsonb_build_object('valid',false,'reason','El cupón de bienvenida es sólo para tu primera compra');
    end if;
  end if;

  -- Método de pago habilitado.
  v_metodos := coalesce(c.payment_methods, array['mercadopago','transfer','deposit']::text[]);
  if not (v_metodos @> array['mercadopago','transfer','deposit']::text[]) then
    if p_payment_method is null then
      return jsonb_build_object('valid',false,'reason','Elegí el método de pago para aplicar este cupón');
    end if;
    if not (p_payment_method = any(v_metodos)) then
      -- Mensaje en el idioma del cliente, no en el de la base.
      select string_agg(case m when 'transfer' then 'transferencia bancaria'
                               when 'deposit'  then 'depósito en redes'
                               when 'placetopay' then 'tarjeta'
                               else 'MercadoPago' end, ' o ')
        into v_label from unnest(v_metodos) m;
      return jsonb_build_object('valid',false,
        'reason','Este cupón sólo aplica pagando por '||v_label,
        'allowed_methods', to_jsonb(v_metodos));
    end if;
  end if;

  if c.scope = 'all' then
    v_elig := v_list_sub;
  else
    select coalesce(sum((e->>'list_price')::numeric*(e->>'quantity')::int),0) into v_elig
    from jsonb_array_elements(coalesce(v_lineas, '[]'::jsonb)) e
    join variants v on v.id = (e->>'variant_id')::uuid
    join products p on p.id = v.product_id
    where (c.scope='category' and p.category_id = c.category_id)
       or (c.scope='product'  and p.id = c.product_id);
  end if;

  if c.type = 'free_shipping' then v_free := true;
  elsif c.type = 'percent' then
    v_disc := round(v_elig * c.value / 100, 2);
    -- Tope en dólares (ej. bienvenida: 5% hasta USD 30).
    if c.max_discount_usd is not null and c.max_discount_usd > 0 then
      v_disc := least(v_disc, c.max_discount_usd);
    end if;
  elsif c.type = 'fixed' then
    select (value->>'rate')::numeric into v_fx from app_settings where key = 'usd_uyu_rate_cache';
    if v_fx is null or v_fx <= 0 then
      return jsonb_build_object('valid',false,'reason','Sin cotización para convertir'); end if;
    v_disc := round(c.value / v_fx, 2);
    if v_disc > v_elig then v_disc := v_elig; end if;
  end if;

  if c.scope <> 'all' and v_elig <= 0 and not v_free then
    return jsonb_build_object('valid',false,'reason','No aplica a los productos del carrito'); end if;

  -- No se acumulan: gana el mayor. Empate = descuento por sumar productos (no
  -- gasta el cupón).
  v_valor := v_disc + case when v_free then coalesce(p_shipping, 0) else 0 end;
  if v_bundle > 0 and v_valor <= v_bundle then
    return jsonb_build_object('valid',false,'reason_code','bundle_better',
      'reason','Tu compra ya tiene un descuento mayor por sumar productos. Los descuentos no se acumulan.',
      'bundle_discount_usd', round(v_bundle, 2), 'coupon_discount_usd', round(v_valor, 2));
  end if;

  return jsonb_build_object('valid',true,'coupon_id',c.id,'code',c.code,'type',c.type,
    'discount_usd',v_disc,'free_shipping',v_free,
    'payment_methods', to_jsonb(v_metodos),
    -- Con el cupón, los productos van a precio de lista.
    'list_subtotal_usd', round(v_list_sub, 2),
    'bundle_discount_usd', round(v_bundle, 2));
end $function$;

commit;
