-- 07/12/2026 — pedido del dueño: el que deja el mail en el popup de bienvenida
-- (sin registrarse) y después arma un carrito, tiene que poder recibir el aviso
-- de carrito abandonado.
--
-- Antes: los carritos de visitantes sin sesión se guardaban SIN mail
-- (checkout_leads.email null) y abandoned-cart-recovery sólo escribe a los que
-- tienen mail -> nunca les llegaba nada. Tampoco a los clientes logueados que
-- no llegaban al checkout (track_cart no copiaba el mail de la cuenta).
--
-- Ahora:
--   visitor_emails(anon_id -> email): lo carga signup-promo-claim (service_role)
--     con link_visitor_email() cuando el visitante deja el mail en el popup.
--   link_visitor_email: además completa el mail del carrito abierto que ya tenga.
--   track_cart: los carritos nuevos o actualizados toman ese mail; los de
--     clientes logueados, el mail de la cuenta.
-- Nunca se pisa un mail que el carrito ya tenga (el del checkout manda).

begin;

create table if not exists public.visitor_emails (
  anon_id    text primary key check (anon_id ~ '^[0-9a-fA-F-]{36}$'),
  email      text not null,
  source     text not null default 'popup',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.visitor_emails enable row level security;
-- Sin políticas: sólo service_role (y las funciones security definer).
revoke all on public.visitor_emails from anon, authenticated;

create or replace function public.link_visitor_email(p_anon_id text, p_email text)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_anon text := nullif(left(trim(coalesce(p_anon_id, '')), 64), '');
  v_email text := lower(trim(coalesce(p_email, '')));
  v_n int;
begin
  if v_anon is null or v_anon !~ '^[0-9a-fA-F-]{36}$' then return 0; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return 0; end if;

  insert into visitor_emails(anon_id, email) values (v_anon, v_email)
  on conflict (anon_id) do update set email = excluded.email, updated_at = now();

  update checkout_leads set email = v_email, updated_at = now()
   where anon_id = v_anon and user_id is null and status = 'started' and email is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;

revoke all on function public.link_visitor_email(text, text) from public, anon, authenticated;
grant execute on function public.link_visitor_email(text, text) to service_role;

CREATE OR REPLACE FUNCTION public.track_cart(p_anon_id text, p_cart jsonb, p_total numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_anon text := nullif(left(trim(coalesce(p_anon_id,'')), 64), '');
  v_cart jsonb := public.cart_lead_sanitize(p_cart);
  v_n int;
  v_total numeric := least(greatest(coalesce(p_total, 0), 0), 10000000);
  v_customer uuid;
  v_user_lead uuid;
  v_anon_lead uuid;
  v_email text;
begin
  if v_anon is not null and v_anon !~ '^[0-9a-fA-F-]{36}$' then v_anon := null; end if;
  if v_uid is null and v_anon is null then return; end if;
  v_n := jsonb_array_length(v_cart);

  if v_uid is not null then
    select id, nullif(trim(lower(email)), '') into v_customer, v_email from customers where user_id = v_uid limit 1;
    select id into v_user_lead from checkout_leads where user_id = v_uid and status = 'started' limit 1;
    if v_anon is not null then
      select id into v_anon_lead from checkout_leads
       where anon_id = v_anon and user_id is null and status = 'started' limit 1;
    end if;

    if v_anon_lead is not null then
      if v_user_lead is null then
        update checkout_leads set user_id = v_uid, customer_id = coalesce(v_customer, customer_id), email = coalesce(email, v_email)
         where id = v_anon_lead;
        v_user_lead := v_anon_lead;
      else
        delete from checkout_leads where id = v_anon_lead;
      end if;
    end if;

    if v_user_lead is null then
      if v_n = 0 then return; end if;
      insert into checkout_leads(user_id, customer_id, anon_id, email, stage, cart, items_count, total_usd, abandoned_at)
      values (v_uid, v_customer, v_anon, v_email, 'cart', v_cart, v_n, v_total, now());
      return;
    end if;

    if v_n = 0 then
      delete from checkout_leads where id = v_user_lead and stage = 'cart';
      if found then return; end if;
    end if;

    update checkout_leads set
      customer_id = coalesce(v_customer, customer_id),
      email = coalesce(email, v_email),
      anon_id = coalesce(anon_id, v_anon),
      cart = v_cart, items_count = v_n, total_usd = v_total,
      updated_at = now(), abandoned_at = now()
     where id = v_user_lead;
    return;
  end if;

  -- Mail que dejó en el popup de bienvenida (visitor_emails), si lo dejó.
  select email into v_email from visitor_emails where anon_id = v_anon;

  select id into v_anon_lead from checkout_leads
   where anon_id = v_anon and user_id is null and status = 'started' limit 1;
  if v_anon_lead is null then
    if v_n = 0 then return; end if;
    insert into checkout_leads(anon_id, email, stage, cart, items_count, total_usd, abandoned_at)
    values (v_anon, v_email, 'cart', v_cart, v_n, v_total, now());
  elsif v_n = 0 then
    delete from checkout_leads where id = v_anon_lead;
  else
    update checkout_leads set cart = v_cart, items_count = v_n, total_usd = v_total,
      email = coalesce(email, v_email),
      updated_at = now(), abandoned_at = now()
     where id = v_anon_lead;
  end if;
end;
$function$;

revoke all on function public.track_cart(text, jsonb, numeric) from public;
grant execute on function public.track_cart(text, jsonb, numeric) to anon, authenticated;

commit;
