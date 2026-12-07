-- 07/12/2026 — revisión de cupones (pedido: "testeá todos los flujos").
--
-- 1) Cupón de carrito abandonado a VISITANTES (desde hoy les llega por el mail
--    del popup): se emitía sin customer_id = cualquiera con el código lo usaba.
--    Ahora abandoned-cart-recovery le pone coupons.email y apply_coupon exige que
--    la cuenta que compra tenga ese mail.
--
-- 2) MercadoPago contaba el uso del cupón al final, sumando sin tope (dos
--    compras simultáneas podían usar un cupón de 1 uso) y, si MP fallaba antes,
--    release_order_coupon le RESTABA un uso que nunca se había sumado.
--    consume_coupon() hace el consumo atómico (igual que place_cdr_order) y
--    mp-create-preference lo llama ANTES de pedir el link de pago.

begin;

create or replace function public.consume_coupon(p_coupon_id uuid)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_id uuid;
begin
  update coupons
     set used_count = used_count + 1
   where id = p_coupon_id
     and active
     and (max_uses is null or used_count < max_uses)
  returning id into v_id;
  return v_id is not null;
end;
$function$;

revoke all on function public.consume_coupon(uuid) from public, anon, authenticated;
grant execute on function public.consume_coupon(uuid) to service_role;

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

  -- Cupón atado a un MAIL (sin cuenta): p.ej. el de carrito abandonado que se le
  -- manda a un visitante que dejó el mail en el popup. Sólo lo usa la cuenta con
  -- ese mail. (La bienvenida queda afuera: se valida por "primera compra".)
  if c.customer_id is null and c.email is not null and c.kind is distinct from 'welcome' then
    if v_uid is null then
      return jsonb_build_object('valid',false,'reason','Iniciá sesión para usar este cupón'); end if;
    if not exists (select 1 from customers cu
                    where cu.user_id = v_uid and lower(trim(cu.email)) = lower(trim(c.email))) then
      return jsonb_build_object('valid',false,'reason','Este cupón es personal: usalo con la cuenta del mail al que te llegó'); end if;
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

-- 3) Al comprar se cierran también los carritos de VISITANTE con ese mail.
CREATE OR REPLACE FUNCTION public.trg_orders_close_checkout_lead()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid; v_email text;
begin
  if new.customer_id is null then return new; end if;
  select user_id, nullif(lower(trim(email)), '') into v_uid, v_email from customers where id = new.customer_id;
  update checkout_leads
     set status = 'converted', order_id = new.id, updated_at = now(),
         customer_id = coalesce(customer_id, new.customer_id)
   where status = 'started'
     and (customer_id = new.customer_id or (v_uid is not null and user_id = v_uid)
          -- carrito de visitante con el mail del popup: compró (quizá desde otro
          -- dispositivo), no hay que mandarle olvidaste tu carrito.
          or (v_email is not null and user_id is null and lower(trim(email)) = v_email));
  return new;
end;
$function$;

commit;
