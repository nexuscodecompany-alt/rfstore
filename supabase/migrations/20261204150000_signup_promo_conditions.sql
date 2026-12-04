-- Condiciones del cupón de bienvenida (pedido del cliente 03/12/2026):
-- 5% · compra mínima USD 100 · tope USD 30 · 7 días · uno por cliente · no acumulable.
-- Los cupones no tenían tope en dólares: se agrega coupons.max_discount_usd y
-- apply_coupon lo respeta (sirve también para cupones manuales).

alter table public.coupons add column if not exists max_discount_usd numeric
  check (max_discount_usd is null or max_discount_usd > 0);
comment on column public.coupons.max_discount_usd is
  'Tope del descuento en USD para cupones de porcentaje (NULL = sin tope).';

update public.app_settings
   set value = value || jsonb_build_object(
         'percent', 5,
         'min_order_usd', 100,
         'max_discount_usd', 30,
         'valid_days', 7,
         'delay_seconds', 10,
         'title', '¡Tu primera compra tiene premio!',
         'text', 'Suscribite y recibí hasta USD 30 de descuento en tu primera compra.'),
       updated_at = now()
 where key = 'signup_promo';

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

  return jsonb_build_object('valid',true,'coupon_id',c.id,'code',c.code,'type',c.type,
    'discount_usd',v_disc,'free_shipping',v_free,
    'payment_methods', to_jsonb(v_metodos));
end $function$;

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
  v_min numeric;
  v_max numeric;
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
      'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd,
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

  v_min := nullif(coalesce((v_cfg->>'min_order_usd')::numeric, 0), 0);
  v_max := nullif(coalesce((v_cfg->>'max_discount_usd')::numeric, 0), 0);

  v_code := 'BIENVENIDA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  insert into coupons(code, type, value, scope, max_uses, used_count, expires_at, active,
                      payment_methods, customer_id, kind, min_order_usd, max_discount_usd)
  values (v_code, 'percent', v_pct, 'all', 1, 0, now() + make_interval(days => v_days), true,
          v_methods, v_cust, 'welcome', v_min, v_max)
  on conflict do nothing
  returning * into c;

  -- Otra llamada simultánea lo creó primero: se devuelve ése.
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

-- get_my_welcome_coupon: también devuelve mínimo y tope (para el checkout).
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
    'payment_methods', to_jsonb(c.payment_methods),
    'min_order_usd', c.min_order_usd, 'max_discount_usd', c.max_discount_usd);
end;
$function$;

revoke all on function public.get_my_welcome_coupon() from public, anon;
grant execute on function public.get_my_welcome_coupon() to authenticated, service_role;
