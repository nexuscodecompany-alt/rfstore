-- 07/12/2026 — pedido del dueño: "un 5% al enviar la reseña, no acumulable,
-- sólo con la primera reseña; el mail de reseña a los 10 días de la compra".
--
--   reviews_config.reward_*      -> prendido, %, días de validez (panel Reseñas).
--   grant_review_coupon(request) -> (service_role, la llama review-submit) emite el
--       cupón al ENVIAR la reseña. UNO por cliente (cuenta o mail): la segunda
--       reseña no da otro. Cupón personal: atado a la cuenta (customer_id) o, si
--       no hay cuenta, al mail (apply_coupon ya exige que coincida).
--   get_my_review_coupon()       -> el checkout se lo sugiere al cliente.
--   has_review_coupon(cust,mail) -> (service_role) para no prometerlo en el mail a
--       quien ya lo recibió.
-- "No acumulable": un pedido lleva un solo cupón, y apply_coupon lo compara con
-- el descuento por sumar productos (gana el mayor), como a cualquier cupón.

begin;

update public.app_settings
   set value = value || jsonb_build_object(
         'reward_enabled', true,
         'reward_percent', 5,
         'reward_valid_days', 30),
       updated_at = now()
 where key = 'reviews_config'
   and not (value ? 'reward_enabled');

create unique index if not exists coupons_one_review_per_customer
  on public.coupons (customer_id) where kind = 'review' and customer_id is not null;
create unique index if not exists coupons_one_review_per_email
  on public.coupons (lower(email)) where kind = 'review' and email is not null;

create or replace function public.has_review_coupon(p_customer_id uuid, p_email text)
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1 from coupons k
     where k.kind = 'review'
       and ((p_customer_id is not null and k.customer_id = p_customer_id)
         or (nullif(trim(p_email), '') is not null and lower(k.email) = lower(trim(p_email)))
         or (p_customer_id is not null and lower(k.email) = (select lower(email) from customers where id = p_customer_id))));
$function$;

revoke all on function public.has_review_coupon(uuid, text) from public, anon, authenticated;
grant execute on function public.has_review_coupon(uuid, text) to service_role;

create or replace function public.grant_review_coupon(p_request_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_cfg jsonb;
  v_pct numeric;
  v_days int;
  v_req record;
  v_email text;
  v_code text;
  v_exp timestamptz;
begin
  select value into v_cfg from app_settings where key = 'reviews_config';
  if not coalesce((v_cfg->>'reward_enabled')::boolean, false) then
    return jsonb_build_object('granted', false, 'reason', 'disabled');
  end if;
  v_pct := least(90, greatest(1, coalesce((v_cfg->>'reward_percent')::numeric, 5)));
  v_days := least(365, greatest(1, coalesce((v_cfg->>'reward_valid_days')::int, 30)));

  select r.id, r.customer_id, r.email, r.submitted_at into v_req
    from review_requests r where r.id = p_request_id;
  if v_req.id is null then return jsonb_build_object('granted', false, 'reason', 'no_request'); end if;
  if v_req.submitted_at is null then return jsonb_build_object('granted', false, 'reason', 'not_submitted'); end if;

  v_email := lower(trim(coalesce(v_req.email, (select email from customers where id = v_req.customer_id))));

  -- Sólo la PRIMERA reseña del cliente da cupón.
  if public.has_review_coupon(v_req.customer_id, v_email) then
    return jsonb_build_object('granted', false, 'reason', 'already');
  end if;

  v_exp := now() + make_interval(days => v_days);
  for i in 1..5 loop
    v_code := 'RESENA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
    begin
      insert into coupons(code, type, value, scope, active, max_uses, expires_at,
                          payment_methods, customer_id, email, kind)
      values (v_code, 'percent', v_pct, 'all', true, 1, v_exp,
              array['transfer','deposit','mercadopago','placetopay'],
              v_req.customer_id,
              case when v_req.customer_id is null then v_email end,
              'review');
      return jsonb_build_object('granted', true, 'code', v_code, 'percent', v_pct, 'expires_at', v_exp, 'email', v_email);
    exception when unique_violation then
      -- Choque de código (reintenta) o carrera con otra reseña del mismo cliente.
      if public.has_review_coupon(v_req.customer_id, v_email) then
        return jsonb_build_object('granted', false, 'reason', 'already');
      end if;
    end;
  end loop;
  return jsonb_build_object('granted', false, 'reason', 'code_collision');
end;
$function$;

revoke all on function public.grant_review_coupon(uuid) from public, anon, authenticated;
grant execute on function public.grant_review_coupon(uuid) to service_role;

create or replace function public.get_my_review_coupon()
 returns jsonb
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select jsonb_build_object('code', k.code, 'percent', k.value, 'expires_at', k.expires_at)
    from coupons k
    join customers c on c.user_id = auth.uid()
   where k.kind = 'review'
     and k.active
     and (k.customer_id = c.id or (k.customer_id is null and lower(k.email) = lower(trim(c.email))))
     and (k.max_uses is null or k.used_count < k.max_uses)
     and (k.expires_at is null or k.expires_at > now())
   order by k.created_at desc
   limit 1;
$function$;

revoke all on function public.get_my_review_coupon() from public, anon;
grant execute on function public.get_my_review_coupon() to authenticated;

commit;
