-- Pedidos del dueño 04/12/2026 (audios + pedido escrito):
--
-- 1) DESCUENTO POR SUMAR PRODUCTOS: con 2 o más productos distintos en el
--    carrito, cada producto lleva X% (checkout_extras_config.discount_percent,
--    0 = apagado) MENOS el de mayor precio. Por producto, no sobre el total.
--    Con cualquier medio de pago. Reemplaza al "descuento de extras" (que sólo
--    bajaba el precio de un adicional y se perdía al entrar al checkout).
--
-- 2) NO SE ACUMULAN: apply_coupon compara el cupón (a precio de lista) contra
--    el descuento por sumar productos y gana el mayor. Si gana el descuento, el
--    cupón no se aplica ("Tu compra ya tiene un descuento mayor..."). Si gana el
--    cupón, place_cdr_order y mp-create-preference cobran a precio de lista +
--    cupón (y el envío se recalcula con ese subtotal).
--
-- 3) CUPÓN DE BIENVENIDA SIN REGISTRO: el visitante deja el mail en el popup,
--    ve el código y le llega por mail (edge signup-promo-claim). Uno por mail,
--    queda como lead (coupons.email). Todos los medios de pago, no vence.
--    "Primera compra" se valida contra la cuenta que COMPRA.

begin;

-- ---------- 1. Descuento por sumar productos -------------------------

create or replace function public.rf_cart_lines(p_items jsonb)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_pct numeric := 0;
  v_out jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then return null; end if;

  -- % configurable en el panel (Extras → descuento). 0 = apagado.
  select least(90, greatest(0, coalesce((s.value->>'discount_percent')::numeric, 0)))
    into v_pct
    from app_settings s where s.key = 'checkout_extras_config';
  v_pct := coalesce(v_pct, 0);

  with base as (
    select e.ord,
           v.id as vid,
           p.id as pid,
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
  -- Con 2 o más productos DISTINTOS, todos llevan el descuento menos el de
  -- mayor precio (una sola línea, aunque haya empate).
  marcado as (
    select b.*,
           (select count(distinct b2.pid) from base b2 where b2.qty > 0) as distintos,
           row_number() over (order by b.list_price desc, b.ord) as rk_precio
      from base b
  )
  select jsonb_agg(jsonb_build_object(
           'variant_id',   m.vid,
           'quantity',     m.qty,
           'price',        case when v_pct > 0 and m.distintos >= 2 and m.rk_precio > 1
                                then round(m.list_price * (1 - v_pct / 100), 2)
                                else m.list_price end,
           'list_price',   m.list_price,
           -- (nombre viejo: lo leen la web y mp-create-preference)
           'extra_discount_percent',
                           case when v_pct > 0 and m.distintos >= 2 and m.rk_precio > 1
                                then v_pct else 0 end,
           'cost',         m.cost,
           'is_extra',     m.is_extra,
           'extra_source', case when m.is_extra then m.extra_source else null end)
         order by m.ord)
    into v_out
    from marcado m;

  return v_out;
end;
$function$;

revoke all on function public.rf_cart_lines(jsonb) from public, anon, authenticated;
grant execute on function public.rf_cart_lines(jsonb) to service_role;

-- Bloque de sugeridos: muestra el mismo % (único) de la tienda.
create or replace function public.get_checkout_extras(p_variant_ids uuid[], p_limit integer default 4)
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
           -- Un único % para toda la tienda (descuento por sumar productos).
           v_global as f_discount,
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


-- ---------- 2. Cupón de bienvenida por mail ------------------------------

alter table public.coupons add column if not exists email text;
comment on column public.coupons.email is
  'Bienvenida pedida desde el popup sin cuenta: el mail al que se emitió (uno por mail).';

create unique index if not exists coupons_one_welcome_per_email
  on public.coupons (lower(email)) where kind = 'welcome' and email is not null;

-- Freno anti-abuso del popup (cada pedido manda un mail).
create table if not exists public.welcome_claims (
  id bigint generated always as identity primary key,
  ip text,
  email text,
  created_at timestamptz not null default now()
);
create index if not exists welcome_claims_ip_idx on public.welcome_claims (ip, created_at);
alter table public.welcome_claims enable row level security;
revoke all on public.welcome_claims from anon, authenticated;

-- Pedido del dueño: con TODOS los medios de pago, sin "registrate"/"suscribite",
-- y sin el vencimiento de 7 días (valid_hours = 0 -> no vence).
update public.app_settings
   set value = value || jsonb_build_object(
         'valid_hours', 0,
         'payment_methods', '["mercadopago","transfer","deposit","placetopay"]'::jsonb,
         'text', 'Dejanos tu mail y te damos hasta USD 30 de descuento en tu primera compra.'),
       updated_at = now()
 where key = 'signup_promo';

-- Vencimiento del cupón: valid_hours > 0 -> ahora + horas; 0 -> no vence.
-- (Config vieja sin valid_hours: valid_days.)
create or replace function public.rf_welcome_expiry(p_cfg jsonb)
 returns timestamptz
 language sql
 stable
as $$
  select case
    when p_cfg ? 'valid_hours' then
      case when coalesce((p_cfg->>'valid_hours')::int, 0) > 0
           then now() + make_interval(hours => (p_cfg->>'valid_hours')::int) end
    when coalesce((p_cfg->>'valid_days')::int, 0) > 0
      then now() + make_interval(days => (p_cfg->>'valid_days')::int)
  end;
$$;

create or replace function public.claim_welcome_coupon_by_email(p_email text, p_ip text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_cfg jsonb;
  v_cust uuid;
  v_internal boolean;
  c public.coupons;
  v_methods text[];
  v_code text;
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' or length(v_email) > 200 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_email'); end if;

  select value into v_cfg from app_settings where key = 'signup_promo';
  if v_cfg is null or not coalesce((v_cfg->>'enabled')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'disabled'); end if;

  -- Ya pidió con este mail: el mismo cupón (nunca dos).
  select * into c from coupons
   where kind = 'welcome' and lower(email) = v_email
   order by created_at desc limit 1;

  -- O ya tiene cuenta con cupón de bienvenida (registro).
  if not found then
    select id, coalesce(internal, false) into v_cust, v_internal
      from customers where lower(email) = v_email limit 1;
    if v_internal then return jsonb_build_object('ok', false, 'reason', 'internal'); end if;
    if v_cust is not null then
      if exists (select 1 from orders o where o.customer_id = v_cust and o.payment_status = 'paid') then
        return jsonb_build_object('ok', false, 'reason', 'already_bought'); end if;
      select * into c from coupons
       where kind = 'welcome' and customer_id = v_cust
       order by created_at desc limit 1;
    end if;
  end if;

  if c.id is not null then
    if c.used_count >= coalesce(c.max_uses, 1) then
      return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    if c.expires_at is not null and c.expires_at < now() then
      return jsonb_build_object('ok', false, 'reason', 'expired'); end if;
    return jsonb_build_object('ok', true, 'existing', true, 'code', c.code, 'percent', c.value,
      'expires_at', c.expires_at, 'payment_methods', to_jsonb(c.payment_methods),
      'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd);
  end if;

  -- Freno: 5 cupones nuevos por IP por hora.
  if p_ip is not null and (select count(*) from welcome_claims w
                            where w.ip = p_ip and w.created_at > now() - interval '1 hour') >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited'); end if;

  select coalesce(array_agg(x), null) into v_methods
    from jsonb_array_elements_text(coalesce(v_cfg->'payment_methods', '[]'::jsonb)) x;
  -- Sin medios elegidos = todos (la columna no admite NULL).
  if v_methods is null or cardinality(v_methods) = 0 then
    v_methods := array['mercadopago','transfer','deposit','placetopay'];
  end if;

  v_code := 'BIENVENIDA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  insert into coupons(code, type, value, scope, max_uses, used_count, expires_at, active,
                      payment_methods, customer_id, kind, min_order_usd, max_discount_usd, email)
  values (v_code, 'percent',
          least(90, greatest(1, coalesce((v_cfg->>'percent')::numeric, 5))),
          'all', 1, 0,
          public.rf_welcome_expiry(v_cfg),
          true, v_methods, null, 'welcome',
          nullif(coalesce((v_cfg->>'min_order_usd')::numeric, 0), 0),
          nullif(coalesce((v_cfg->>'max_discount_usd')::numeric, 0), 0),
          v_email)
  on conflict do nothing
  returning * into c;

  if c.id is null then
    -- Dos pedidos simultáneos con el mismo mail: gana el primero.
    select * into c from coupons where kind = 'welcome' and lower(email) = v_email limit 1;
    return jsonb_build_object('ok', true, 'existing', true, 'code', c.code, 'percent', c.value,
      'expires_at', c.expires_at, 'payment_methods', to_jsonb(c.payment_methods),
      'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd);
  end if;

  insert into welcome_claims(ip, email) values (p_ip, v_email);

  return jsonb_build_object('ok', true, 'existing', false, 'code', c.code, 'percent', c.value,
    'expires_at', c.expires_at, 'payment_methods', to_jsonb(c.payment_methods),
    'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd);
end;
$function$;

revoke all on function public.claim_welcome_coupon_by_email(text, text) from public, anon, authenticated;
grant execute on function public.claim_welcome_coupon_by_email(text, text) to service_role;

-- claim_signup_coupon (al registrarse): si ya pidió con su mail desde el popup,
-- devuelve ése; validez en horas.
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
  v_email text;
  v_user_created timestamptz;
  v_start timestamptz;
  c public.coupons;
  v_methods text[];
  v_code text;
begin
  if v_uid is null then return jsonb_build_object('ok', false, 'reason', 'no_session'); end if;
  if coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'anonymous'); end if;

  select value into v_cfg from app_settings where key = 'signup_promo';
  if v_cfg is null or not coalesce((v_cfg->>'enabled')::boolean, false) then
    return jsonb_build_object('ok', false, 'reason', 'disabled'); end if;

  select id, coalesce(internal, false), lower(email) into v_cust, v_internal, v_email
    from customers where user_id = v_uid limit 1;
  if v_cust is null then return jsonb_build_object('ok', false, 'reason', 'no_customer'); end if;
  if v_internal then return jsonb_build_object('ok', false, 'reason', 'internal'); end if;

  select * into c from coupons
   where kind = 'welcome'
     and (customer_id = v_cust or (v_email is not null and lower(email) = v_email))
   order by created_at desc limit 1;
  if found then
    return jsonb_build_object('ok', true, 'code', c.code, 'percent', c.value,
      'expires_at', c.expires_at, 'payment_methods', to_jsonb(c.payment_methods),
      'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd,
      'used', c.used_count > 0, 'existing', true);
  end if;

  select created_at into v_user_created from auth.users where id = v_uid;
  v_start := nullif(v_cfg->>'start_from', '')::timestamptz;
  if v_start is not null and v_user_created < v_start then
    return jsonb_build_object('ok', false, 'reason', 'old_account'); end if;

  if exists (select 1 from orders o where o.customer_id = v_cust and o.payment_status = 'paid') then
    return jsonb_build_object('ok', false, 'reason', 'already_bought'); end if;

  select coalesce(array_agg(x), null) into v_methods
    from jsonb_array_elements_text(coalesce(v_cfg->'payment_methods', '[]'::jsonb)) x;
  -- Sin medios elegidos = todos (la columna no admite NULL).
  if v_methods is null or cardinality(v_methods) = 0 then
    v_methods := array['mercadopago','transfer','deposit','placetopay'];
  end if;

  v_code := 'BIENVENIDA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  insert into coupons(code, type, value, scope, max_uses, used_count, expires_at, active,
                      payment_methods, customer_id, kind, min_order_usd, max_discount_usd)
  values (v_code, 'percent',
          least(90, greatest(1, coalesce((v_cfg->>'percent')::numeric, 5))),
          'all', 1, 0,
          public.rf_welcome_expiry(v_cfg),
          true, v_methods, v_cust, 'welcome',
          nullif(coalesce((v_cfg->>'min_order_usd')::numeric, 0), 0),
          nullif(coalesce((v_cfg->>'max_discount_usd')::numeric, 0), 0))
  on conflict do nothing
  returning * into c;

  if c.id is null then
    select * into c from coupons where customer_id = v_cust and kind = 'welcome' limit 1;
  end if;

  return jsonb_build_object('ok', true, 'code', c.code, 'percent', c.value,
    'expires_at', c.expires_at, 'payment_methods', to_jsonb(c.payment_methods),
    'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd,
    'used', false, 'existing', false);
end;
$function$;

revoke all on function public.claim_signup_coupon() from public, anon;
grant execute on function public.claim_signup_coupon() to authenticated, service_role;

-- get_my_welcome_coupon: también el pedido por mail desde el popup.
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
  v_email text;
  c public.coupons;
begin
  if v_uid is null then return null; end if;
  select id, lower(email) into v_cust, v_email from customers where user_id = v_uid limit 1;
  if v_cust is null then return null; end if;
  select * into c from coupons
   where kind = 'welcome' and active
     and (customer_id = v_cust or (v_email is not null and lower(email) = v_email))
     and used_count < coalesce(max_uses, 1)
     and (expires_at is null or expires_at > now())
   order by created_at desc limit 1;
  if not found then return null; end if;
  if exists (select 1 from orders o where o.customer_id = v_cust and o.payment_status = 'paid') then
    return null; end if;
  return jsonb_build_object('code', c.code, 'percent', c.value, 'expires_at', c.expires_at,
    'payment_methods', to_jsonb(c.payment_methods),
    'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd);
end;
$function$;

revoke all on function public.get_my_welcome_coupon() from public, anon;
grant execute on function public.get_my_welcome_coupon() to authenticated, service_role;

-- ---------- 3. No se acumulan + primera compra ------------------------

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
                                                       'quantity', (e->>'quantity')::int))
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

-- ---------- 4. place_cdr_order: si gana el cupón, precio de lista --------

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

  -- Precio del servidor (rf_sale_price) + descuento por sumar productos.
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
      -- No se acumulan: ganó el cupón (apply_coupon ya comparó), así que los
      -- productos van a precio de lista, sin el descuento por sumar productos.
      select jsonb_agg(l || jsonb_build_object('price', (l->>'list_price')::numeric,
                                               'extra_discount_percent', 0)
                       order by o)
        into v_lineas
        from jsonb_array_elements(v_lineas) with ordinality as x(l, o);
      select coalesce(sum((l->>'price')::numeric * (l->>'quantity')::int), 0)
        into v_subtotal from jsonb_array_elements(v_lineas) l;
      v_quote := public.rf_shipping_quote(
                   coalesce(nullif(trim(p_shipping_department), ''), p_address->>'state'),
                   v_subtotal);
      v_shipping := (v_quote->>'shipping_usd')::numeric;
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

commit;
