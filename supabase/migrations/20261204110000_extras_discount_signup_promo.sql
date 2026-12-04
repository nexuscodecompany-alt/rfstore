-- =====================================================================
-- 1) Descuento en los EXTRAS del checkout (configurable desde el panel)
-- 2) Cupón de BIENVENIDA (10% en la primera compra al registrarse)
-- 3) Texto de cuotas para la tarjeta por Getnet
-- ---------------------------------------------------------------------
-- La plata la decide SIEMPRE el servidor: el navegador sólo marca qué ítem
-- entró como extra (is_extra). El descuento se aplica únicamente si ese
-- producto ES de verdad un extra de algo que el cliente lleva (misma regla de
-- herencia que get_checkout_extras). Una sola función (rf_cart_lines) arma las
-- líneas con precio para place_cdr_order (transferencia/depósito/Getnet/
-- combinado), mp-create-preference (MercadoPago) y el carrito.
-- =====================================================================

-- ---------- 1. Descuento de extras ----------------------------------

alter table public.checkout_extras
  add column if not exists discount_percent numeric
  check (discount_percent is null or (discount_percent >= 0 and discount_percent <= 90));

comment on column public.checkout_extras.discount_percent is
  'Descuento propio de este extra (%). NULL = usa el general de app_settings.checkout_extras_config.';

insert into public.app_settings(key, value)
values ('checkout_extras_config', '{"discount_percent": 0}'::jsonb)
on conflict (key) do nothing;

-- Cambia el tipo de retorno: hay que borrar y recrear.
drop function if exists public.get_checkout_extras(uuid[], integer);

create function public.get_checkout_extras(p_variant_ids uuid[], p_limit integer default 4)
 returns table(extra_variant_id uuid, product_id uuid, name text, slug text, image text,
               price_usd numeric, stock integer, note text, origin text,
               discount_percent numeric, final_price_usd numeric)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
#variable_conflict use_column
declare
  v_global numeric := 0;
begin
  select coalesce((s.value->>'discount_percent')::numeric, 0)
    into v_global
    from app_settings s where s.key = 'checkout_extras_config';
  v_global := least(90, greatest(0, coalesce(v_global, 0)));

  return query
  with cart as (
    -- Productos que ya están en el carrito (para no ofrecer lo que ya llevan).
    select distinct v.product_id as cart_product_id, p.category_id as cart_category_id
      from variants v
      join products p on p.id = v.product_id
     where v.id = any(p_variant_ids)
  ),
  cart_products as (
    select distinct c.cart_product_id from cart c
  ),
  -- ¿Qué productos del carrito tienen extras propios? Esos ignoran su categoría.
  con_propios as (
    select distinct ce.owner_product_id as owner_id
      from checkout_extras ce
     where ce.owner_type = 'product'
       and ce.active
       and ce.owner_product_id in (select cp.cart_product_id from cart_products cp)
  ),
  reglas as (
    -- Extras por producto: aplican siempre que existan.
    select ce.extra_product_id as rule_product_id,
           ce.extra_variant_id as rule_variant_id,
           ce.note             as rule_note,
           ce.position         as rule_position,
           'product'::text     as rule_origin,
           ce.discount_percent as rule_discount
      from checkout_extras ce
     where ce.owner_type = 'product'
       and ce.active
       and ce.owner_product_id in (select cp.cart_product_id from cart_products cp)
    union all
    -- Extras por categoría: SÓLO para los productos del carrito sin extras propios.
    select ce.extra_product_id, ce.extra_variant_id, ce.note, ce.position,
           'category'::text, ce.discount_percent
      from checkout_extras ce
     where ce.owner_type = 'category'
       and ce.active
       and ce.owner_category_id in (
             select c.cart_category_id from cart c
              where c.cart_product_id not in (select cpr.owner_id from con_propios cpr)
           )
  ),
  -- Variante a ofrecer: la elegida a mano, o la de más stock del producto.
  resueltas as (
    select r.rule_product_id,
           coalesce(
             r.rule_variant_id,
             (select v2.id from variants v2
               where v2.product_id = r.rule_product_id and v2.stock > 0
               order by v2.stock desc, v2.id
               limit 1)
           ) as res_variant_id,
           r.rule_note,
           r.rule_position,
           r.rule_origin,
           r.rule_discount
      from reglas r
  ),
  filtradas as (
    select res.res_variant_id,
           pr.id   as f_product_id,
           pr.name as f_name,
           pr.slug as f_slug,
           coalesce(pr.images[1], '') as f_image,
           public.rf_sale_price(
             case when pr.source = 'cdr' then coalesce(pr.price_usd, 0)
                  else coalesce(v.price, 0) end,
             pr.margin_override_percent, pr.web_price_floor_usd
           ) as f_price,
           v.stock as f_stock,
           res.rule_note     as f_note,
           res.rule_origin   as f_origin,
           res.rule_position as f_position,
           least(90, greatest(0, coalesce(res.rule_discount, v_global))) as f_discount,
           -- Los extras cargados en el producto ganan al ordenar.
           case when res.rule_origin = 'product' then 0 else 1 end as f_prioridad
      from resueltas res
      join variants v  on v.id = res.res_variant_id
      join products pr on pr.id = v.product_id
     where res.res_variant_id is not null
       and coalesce(pr.active, true)
       and v.stock > 0
       -- Sólo lo que se puede pagar online: un extra "por consulta" rompería el
       -- checkout con pasarela (mismo criterio que canBuyOnline y place_cdr_order).
       and (pr.source = 'cdr' or coalesce(pr.online_payment, false))
       -- Nada que el cliente ya tenga en el carrito.
       and pr.id not in (select cp.cart_product_id from cart_products cp)
  ),
  -- Un mismo accesorio puede llegar por varias reglas: gana la de mayor prioridad.
  deduplicadas as (
    select distinct on (f.f_product_id) f.*
      from filtradas f
     order by f.f_product_id, f.f_prioridad, f.f_position, f.f_name
  )
  select d.res_variant_id, d.f_product_id, d.f_name, d.f_slug, d.f_image,
         d.f_price, d.f_stock, d.f_note, d.f_origin,
         d.f_discount,
         case when d.f_discount > 0 then round(d.f_price * (1 - d.f_discount / 100), 2)
              else d.f_price end
    from deduplicadas d
   order by d.f_prioridad, d.f_position, d.f_price
   limit greatest(0, coalesce(p_limit, 4));
end;
$function$;

-- La tienda la llama sin sesión (igual que antes).
grant execute on function public.get_checkout_extras(uuid[], integer) to anon, authenticated, service_role;

-- Líneas del carrito con el precio que se COBRA. Devuelve también el costo, así
-- que NO la llama el navegador: sólo funciones del servidor.
create or replace function public.rf_cart_lines(p_items jsonb)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_main uuid[];
  v_main_units int := 0;
  v_out jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then return null; end if;

  -- Lo que el cliente eligió (no entró como extra): de eso dependen los extras.
  select coalesce(array_agg(distinct (e->>'variant_id')::uuid), '{}')
    into v_main
    from jsonb_array_elements(p_items) e
   where not coalesce((e->>'is_extra')::boolean, false);

  -- Unidades de lo principal: tope de unidades de extra con descuento (no se
  -- puede llevar 50 mouses con descuento por comprar 1 notebook).
  select coalesce(sum(greatest(0, (e->>'quantity')::int)), 0)
    into v_main_units
    from jsonb_array_elements(p_items) e
   where not coalesce((e->>'is_extra')::boolean, false);

  with elig as (
    -- Por VARIANTE: el descuento es para la variante que se ofreció.
    select x.extra_variant_id as e_variant_id, x.discount_percent as e_pct
      from public.get_checkout_extras(v_main, 1000) x
     where cardinality(v_main) > 0
  ),
  base as (
    select e.ord,
           v.id as vid,
           (e.val->>'quantity')::int as qty,
           p.id as pid,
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
  )
  select jsonb_agg(jsonb_build_object(
           'variant_id',   b.vid,
           'quantity',     b.qty,
           -- Si lleva más unidades del extra que de lo principal, las de más
           -- van a precio de lista (precio unitario promedio de la línea).
           'price',        case when b.is_extra and coalesce(el.e_pct, 0) > 0 and b.qty > 0
                                then round((b.list_price * (1 - el.e_pct / 100) * least(b.qty, v_main_units)
                                            + b.list_price * greatest(0, b.qty - v_main_units)) / b.qty, 2)
                                else b.list_price end,
           'list_price',   b.list_price,
           'extra_discount_percent', case when b.is_extra then coalesce(el.e_pct, 0) else 0 end,
           'cost',         b.cost,
           'is_extra',     b.is_extra,
           'extra_source', case when b.is_extra then b.extra_source else null end)
         order by b.ord)
    into v_out
    from base b
    left join elig el on el.e_variant_id = b.vid;

  return v_out;
end;
$function$;

revoke all on function public.rf_cart_lines(jsonb) from public, anon, authenticated;
grant execute on function public.rf_cart_lines(jsonb) to service_role;

-- Precios del carrito para la web (sin costo). Reemplaza a get_cart_prices,
-- que queda por compatibilidad con la versión publicada.
create or replace function public.get_cart_prices_v2(p_items jsonb)
 returns table(variant_id uuid, price numeric, list_price numeric, discount_percent numeric, stock integer)
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select (l->>'variant_id')::uuid,
         (l->>'price')::numeric,
         (l->>'list_price')::numeric,
         coalesce((l->>'extra_discount_percent')::numeric, 0),
         v.stock
    from jsonb_array_elements(coalesce(public.rf_cart_lines(
           (select jsonb_agg(x.e) from (
              select e from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e limit 100) x)
         ), '[]'::jsonb)) l
    join variants v on v.id = (l->>'variant_id')::uuid;
$function$;

grant execute on function public.get_cart_prices_v2(jsonb) to anon, authenticated, service_role;

-- place_cdr_order: idéntica a la anterior salvo que las líneas salen de
-- rf_cart_lines (precio de extra con descuento si corresponde).
create or replace function public.place_cdr_order(p_items jsonb, p_total numeric, p_address jsonb, p_payment_method text, p_shipping_zone text, p_shipping_barrio text, p_shipping_department text, p_shipping_cost_usd numeric, p_coupon_code text default null::text, p_invoice jsonb default null::jsonb, p_payment_split jsonb default null::jsonb)
 returns bigint
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_customer_id uuid;
  v_address_id uuid;
  v_order_id bigint;
  it jsonb;
  v_stock int;
  v_external_code text;
  v_name text;
  v_buyable boolean;
  v_lineas jsonb;
  v_subtotal numeric;
  v_shipping numeric;
  v_zone text;
  v_dept text;
  v_quote jsonb;
  v_discount numeric := 0;
  v_free boolean := false;
  v_coupon_id uuid := null;
  v_total numeric;
  v_cres jsonb;
  v_fx numeric := null;
  v_fx_source text := null;
  v_total_uyu numeric := null;
  v_consumed uuid;
  v_status text;
  v_inv boolean := false;
  v_rut text := null;
  v_mp numeric := 0;
  v_tr numeric := 0;
begin
  if v_uid is null then raise exception 'No autenticado'; end if;
  select id into v_customer_id from customers where user_id = v_uid limit 1;
  if v_customer_id is null then raise exception 'Cliente no encontrado'; end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then raise exception 'El carrito está vacío'; end if;
  if p_payment_method not in ('mercadopago', 'transfer', 'deposit', 'hybrid', 'placetopay') then
    raise exception 'Método de pago inválido'; end if;
  -- Tarjeta por Placetopay: sólo si el interruptor lo permite (y con 'admins',
  -- sólo para administradores). Lo mismo se vuelve a chequear al crear la sesión.
  if p_payment_method = 'placetopay' then
    if coalesce((select value #>> '{}' from app_settings where key = 'placetopay_mode'), 'off') = 'all' then
      null;
    elsif coalesce((select value #>> '{}' from app_settings where key = 'placetopay_mode'), 'off') = 'admins'
          and public.is_admin() then
      null;
    else
      raise exception 'El pago con tarjeta no está disponible por el momento';
    end if;
  end if;

  -- Cantidades enteras 1..99 y una línea por variante. Antes una cantidad
  -- negativa restaba del subtotal y pasaba el chequeo de stock.
  if exists (select 1 from jsonb_array_elements(p_items) e
              where coalesce(e->>'quantity', '') !~ '^[0-9]+$'
                 or (e->>'quantity')::int < 1 or (e->>'quantity')::int > 99) then
    raise exception 'Cantidades inválidas en el carrito';
  end if;
  if (select count(*) from jsonb_array_elements(p_items))
     <> (select count(distinct e->>'variant_id') from jsonb_array_elements(p_items) e) then
    raise exception 'El carrito tiene productos repetidos';
  end if;

  for it in select * from jsonb_array_elements(p_items)
  loop
    select v.stock, p.external_code, p.name, (p.source = 'cdr' or coalesce(p.online_payment, false))
      into v_stock, v_external_code, v_name, v_buyable
      from variants v join products p on p.id = v.product_id
      where v.id = (it->>'variant_id')::uuid;
    if v_stock is null then raise exception 'Variante no encontrada'; end if;
    if not v_buyable then raise exception 'El producto % es solo por consulta', coalesce(v_name, v_external_code, 'seleccionado'); end if;
    if v_stock < (it->>'quantity')::int then raise exception 'Sin stock para %', coalesce(v_external_code, v_name, 'producto'); end if;
  end loop;

  -- Precio del servidor (rf_sale_price) + descuento de extra sólo si el
  -- producto es de verdad un extra de lo que lleva el carrito.
  v_lineas := public.rf_cart_lines(p_items);

  if v_lineas is null then raise exception 'No se pudieron resolver los productos del carrito'; end if;

  select coalesce(sum((l->>'price')::numeric * (l->>'quantity')::int), 0)
    into v_subtotal from jsonb_array_elements(v_lineas) l;

  -- El envío sale SIEMPRE del departamento (rf_shipping_quote). p_shipping_zone
  -- y p_shipping_cost_usd se ignoran: quedan en la firma por compatibilidad.
  v_quote := public.rf_shipping_quote(
               coalesce(nullif(trim(p_shipping_department), ''), p_address->>'state'),
               v_subtotal);
  v_zone := v_quote->>'zone';
  v_dept := v_quote->>'department';
  v_shipping := (v_quote->>'shipping_usd')::numeric;
  if v_zone in ('montevideo', 'canelones') and coalesce(trim(p_shipping_barrio), '') = '' then
    raise exception 'Ingresá tu barrio';
  end if;

  if p_coupon_code is not null and length(trim(p_coupon_code)) > 0 then
    v_cres := public.apply_coupon(p_coupon_code, v_lineas, v_subtotal, v_shipping, p_payment_method);
    if (v_cres->>'valid')::boolean then
      v_discount := coalesce((v_cres->>'discount_usd')::numeric, 0);
      v_free := coalesce((v_cres->>'free_shipping')::boolean, false);
      v_coupon_id := (v_cres->>'coupon_id')::uuid;
    else
      raise exception '%', coalesce(v_cres->>'reason', 'Cupón inválido');
    end if;
  end if;
  if v_free then v_shipping := 0; end if;
  v_total := greatest(0, v_subtotal - v_discount + v_shipping);

  if p_payment_method = 'hybrid' then
    if p_payment_split is null then raise exception 'Falta el desglose del pago combinado'; end if;
    v_mp := round(coalesce((p_payment_split->>'mercadopago')::numeric, 0), 2);
    v_tr := round(coalesce((p_payment_split->>'transfer')::numeric, 0), 2);
    if v_mp <= 0 or v_tr <= 0 then
      raise exception 'En el pago combinado los dos montos tienen que ser mayores a cero';
    end if;
    if abs((v_mp + v_tr) - v_total) > 0.01 then
      raise exception 'Los montos del pago combinado suman USD % y el total del pedido es USD %. Revisá el desglose.',
        to_char(v_mp + v_tr, 'FM999999990.00'), to_char(v_total, 'FM999999990.00');
    end if;
  end if;

  if p_invoice is not null and coalesce((p_invoice->>'requested')::boolean, false) then
    v_inv := true;
    v_rut := nullif(regexp_replace(coalesce(p_invoice->>'rut',''), '[^0-9]', '', 'g'), '');
    if v_rut is null or length(v_rut) <> 12 then
      raise exception 'El RUT tiene que tener 12 dígitos'; end if;
    if coalesce(trim(p_invoice->>'business_name'), '') = '' then
      raise exception 'Ingresá la razón social para la factura'; end if;
    if coalesce(trim(p_invoice->>'address'), '') = '' then
      raise exception 'Ingresá el domicilio fiscal para la factura'; end if;
  end if;

  select (value->>'rate')::numeric, value->>'source'
    into v_fx, v_fx_source
    from app_settings where key = 'usd_uyu_rate_cache';
  if v_fx is not null and v_fx > 0 then
    v_total_uyu := round(v_total * v_fx);
  else
    v_fx := null; v_fx_source := null;
  end if;

  insert into addresses(address_line1, address_line2, city, state, postal_code, country, customer_id)
  values (coalesce(p_address->>'address_line1', ''), p_address->>'address_line2',
          coalesce(p_address->>'city', ''), coalesce(p_address->>'state', ''),
          p_address->>'postal_code', coalesce(nullif(p_address->>'country', ''), 'Uruguay'), v_customer_id)
  returning id into v_address_id;

  v_status := case when p_payment_method = 'hybrid' then 'Pendiente' else 'pago_pendiente' end;

  insert into orders(customer_id, address_id, total_amount, status, payment_method, payment_status,
                     shipping_zone, shipping_barrio, shipping_department, shipping_cost_usd,
                     coupon_id, coupon_code, discount_usd, fx_rate, fx_source, total_original,
                     payment_split,
                     invoice_requested, invoice_rut, invoice_business_name, invoice_trade_name,
                     invoice_address, invoice_city, invoice_state, invoice_email)
  values (v_customer_id, v_address_id, v_total, v_status, p_payment_method, 'pending',
          v_zone, nullif(trim(p_shipping_barrio), ''), v_dept, v_shipping,
          v_coupon_id, case when v_coupon_id is not null then upper(trim(p_coupon_code)) else null end, v_discount,
          v_fx, v_fx_source, v_total_uyu,
          case when p_payment_method = 'hybrid'
               then jsonb_build_object('mercadopago', v_mp, 'transfer', v_tr) else null end,
          v_inv, v_rut,
          case when v_inv then trim(p_invoice->>'business_name') end,
          case when v_inv then nullif(trim(p_invoice->>'trade_name'), '') end,
          case when v_inv then trim(p_invoice->>'address') end,
          case when v_inv then nullif(trim(p_invoice->>'city'), '') end,
          case when v_inv then nullif(trim(p_invoice->>'state'), '') end,
          case when v_inv then nullif(trim(p_invoice->>'email'), '') end)
  returning id into v_order_id;

  insert into order_items(order_id, variant_id, price, quantity, cost_usd, is_extra, extra_source)
  select v_order_id, (l->>'variant_id')::uuid, (l->>'price')::numeric, (l->>'quantity')::int,
         (l->>'cost')::numeric, (l->>'is_extra')::boolean, l->>'extra_source'
    from jsonb_array_elements(v_lineas) l;

  if v_coupon_id is not null then
    update coupons
       set used_count = used_count + 1
     where id = v_coupon_id
       and (max_uses is null or used_count < max_uses)
    returning id into v_consumed;
    if v_consumed is null then
      raise exception 'El cupón se agotó mientras confirmábamos tu pedido';
    end if;
  end if;

  return v_order_id;
end;
$function$;

-- ---------- 2. Cupón de bienvenida ----------------------------------

alter table public.coupons add column if not exists kind text not null default 'manual';

-- La tarjeta por Getnet también puede ser un medio válido del cupón.
alter table public.coupons drop constraint if exists coupons_payment_methods_validos;
alter table public.coupons add constraint coupons_payment_methods_validos
  check (array_length(payment_methods, 1) >= 1
         and payment_methods <@ array['mercadopago','transfer','deposit','placetopay']::text[]);

-- Un solo cupón de bienvenida por cliente (aunque lleguen dos pedidos a la vez).
create unique index if not exists coupons_one_welcome_per_customer
  on public.coupons(customer_id) where kind = 'welcome';
comment on column public.coupons.kind is
  'manual | abandoned | welcome. welcome = cupón por registrarse, sólo vale en la PRIMERA compra.';

insert into public.app_settings(key, value)
values ('signup_promo', jsonb_build_object(
  'enabled', false,
  'percent', 10,
  'delay_seconds', 10,
  'valid_days', 30,
  'payment_methods', jsonb_build_array('transfer'),
  'start_from', null,
  'title', '10% OFF en tu primera compra',
  'text', 'Creá tu cuenta gratis y te regalamos un cupón de descuento para tu primera compra.'
))
on conflict (key) do nothing;

-- apply_coupon: igual que antes + regla de "sólo primera compra" para welcome.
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
begin
  select * into c from public.coupons where upper(code) = upper(trim(p_code)) limit 1;
  if not found then return jsonb_build_object('valid',false,'reason','Código inválido'); end if;
  if not c.active then return jsonb_build_object('valid',false,'reason','Cupón inactivo'); end if;
  if c.expires_at is not null and c.expires_at < now() then
    return jsonb_build_object('valid',false,'reason','Cupón vencido'); end if;
  if c.max_uses is not null and c.used_count >= c.max_uses then
    return jsonb_build_object('valid',false,'reason','Cupón agotado'); end if;
  if c.min_order_usd is not null and coalesce(p_subtotal,0) < c.min_order_usd then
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
  if c.kind = 'welcome' then
    if exists (select 1 from orders o
                where o.customer_id = c.customer_id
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
    v_elig := coalesce(p_subtotal,0);
  else
    select coalesce(sum((e->>'price')::numeric*(e->>'quantity')::int),0) into v_elig
    from jsonb_array_elements(p_items) e
    join variants v on v.id = (e->>'variant_id')::uuid
    join products p on p.id = v.product_id
    where (c.scope='category' and p.category_id = c.category_id)
       or (c.scope='product'  and p.id = c.product_id);
  end if;

  if c.type = 'free_shipping' then v_free := true;
  elsif c.type = 'percent' then v_disc := round(v_elig * c.value / 100, 2);
  elsif c.type = 'fixed' then
    select (value->>'rate')::numeric into v_fx from app_settings where key = 'usd_uyu_rate_cache';
    if v_fx is null or v_fx <= 0 then
      return jsonb_build_object('valid',false,'reason','Sin cotización para convertir'); end if;
    v_disc := round(c.value / v_fx, 2);
    if v_disc > v_elig then v_disc := v_elig; end if;
  end if;

  if c.scope <> 'all' and v_elig <= 0 and not v_free then
    return jsonb_build_object('valid',false,'reason','No aplica a los productos del carrito'); end if;

  return jsonb_build_object('valid',true,'coupon_id',c.id,'code',c.code,'type',c.type,
    'discount_usd',v_disc,'free_shipping',v_free,
    'payment_methods', to_jsonb(v_metodos));
end $function$;

-- Emite (o devuelve el ya emitido) cupón de bienvenida del usuario logueado.
-- La llama el navegador justo después de registrarse: valida todo adentro.
create or replace function public.claim_signup_coupon()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_cfg jsonb;
  v_cust uuid;
  v_internal boolean;
  v_user_created timestamptz;
  v_start timestamptz;
  c public.coupons;
  v_pct numeric;
  v_days int;
  v_methods text[];
  v_code text;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'no_session'); end if;
  if coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'anonymous'); end if;

  select value into v_cfg from app_settings where key = 'signup_promo';
  if v_cfg is null or not coalesce((v_cfg->>'enabled')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'disabled'); end if;

  select id, coalesce(internal, false) into v_cust, v_internal
    from customers where user_id = v_uid limit 1;
  if v_cust is null then return jsonb_build_object('ok', false, 'reason', 'no_customer'); end if;
  if v_internal then return jsonb_build_object('ok', false, 'reason', 'internal'); end if;

  -- Ya tiene uno: se devuelve el mismo (nunca dos por cuenta).
  select * into c from coupons
   where customer_id = v_cust and kind = 'welcome'
   order by created_at desc limit 1;
  if found then
    return jsonb_build_object('ok', true, 'code', c.code, 'percent', c.value,
      'expires_at', c.expires_at, 'payment_methods', to_jsonb(c.payment_methods),
      'used', c.used_count > 0, 'existing', true);
  end if;

  -- Sólo cuentas creadas desde que se prendió la promo (las viejas no).
  select created_at into v_user_created from auth.users where id = v_uid;
  v_start := nullif(v_cfg->>'start_from', '')::timestamptz;
  if v_start is not null and v_user_created < v_start then
    return jsonb_build_object('ok', false, 'reason', 'old_account'); end if;

  if exists (select 1 from orders o where o.customer_id = v_cust and o.payment_status = 'paid') then
    return jsonb_build_object('ok', false, 'reason', 'already_bought'); end if;

  v_pct := least(90, greatest(1, coalesce((v_cfg->>'percent')::numeric, 10)));
  v_days := greatest(1, coalesce((v_cfg->>'valid_days')::int, 30));
  select coalesce(array_agg(x), null) into v_methods
    from jsonb_array_elements_text(coalesce(v_cfg->'payment_methods', '[]'::jsonb)) x;
  if v_methods is not null and cardinality(v_methods) = 0 then v_methods := null; end if;

  v_code := 'BIENVENIDA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  insert into coupons(code, type, value, scope, max_uses, used_count, expires_at, active,
                      payment_methods, customer_id, kind)
  values (v_code, 'percent', v_pct, 'all', 1, 0, now() + make_interval(days => v_days), true,
          v_methods, v_cust, 'welcome')
  on conflict do nothing
  returning * into c;

  -- Otra llamada simultánea lo creó primero: se devuelve ése.
  if c.id is null then
    select * into c from coupons where customer_id = v_cust and kind = 'welcome' limit 1;
  end if;

  return jsonb_build_object('ok', true, 'code', c.code, 'percent', c.value,
    'expires_at', c.expires_at, 'payment_methods', to_jsonb(c.payment_methods),
    'used', false, 'existing', false);
end;
$function$;

revoke all on function public.claim_signup_coupon() from public, anon;
grant execute on function public.claim_signup_coupon() to authenticated, service_role;

-- Cupón de bienvenida vigente del usuario logueado (para sugerirlo en el checkout).
create or replace function public.get_my_welcome_coupon()
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_cust uuid;
  c public.coupons;
begin
  if v_uid is null then return null; end if;
  select id into v_cust from customers where user_id = v_uid limit 1;
  if v_cust is null then return null; end if;
  select * into c from coupons
   where customer_id = v_cust and kind = 'welcome' and active
     and used_count < coalesce(max_uses, 1)
     and (expires_at is null or expires_at > now())
   order by created_at desc limit 1;
  if not found then return null; end if;
  if exists (select 1 from orders o where o.customer_id = v_cust and o.payment_status = 'paid') then
    return null; end if;
  return jsonb_build_object('code', c.code, 'percent', c.value, 'expires_at', c.expires_at,
    'payment_methods', to_jsonb(c.payment_methods));
end;
$function$;

revoke all on function public.get_my_welcome_coupon() from public, anon;
grant execute on function public.get_my_welcome_coupon() to authenticated, service_role;

-- ---------- 3. Cuotas con la tarjeta por Getnet ---------------------
-- Las cuotas las habilita Getnet/Placetopay en el sitio (no van en la sesión).
-- Acá sólo el texto que la tienda muestra junto al método.
insert into public.app_settings(key, value)
values ('placetopay_installments_note', to_jsonb(''::text))
on conflict (key) do nothing;
