-- =============================================================================
-- Campañas de mail a los usuarios registrados (panel /dashboard/mails)
-- =============================================================================
--
-- Pedido del dueño: armar un mail en el panel y mandárselo con un botón a todos
-- los registrados en la web.
--
-- Piezas:
--   email_campaigns        -> el mail (asunto, texto, botón, imagen) y su estado.
--   email_campaign_sends   -> una fila por destinatario y campaña. unique
--                             (campaign_id, email) = no se le manda dos veces lo
--                             mismo a nadie, y un envío cortado se RETOMA donde
--                             quedó.
--   customers.marketing_*  -> baja de los mails de marketing (Ley 18.331: todo
--                             mail promocional lleva una forma fácil de darse de
--                             baja). Token por cliente, link en cada mail.
--
-- Destinatarios = customers con cuenta (user_id not null), mail válido,
-- internal = false y sin baja. Si dos filas de customers comparten mail, va UN
-- solo mail, y la baja de cualquiera de ellas da de baja la dirección entera.
--
-- REGLA DEL PROYECTO: toda función nueva en public queda ejecutable por anon y
-- PostgREST la expone. Abajo cada función dice quién la llama:
--   email_campaign_recipient_count()   -> navegador (admin), valida is_admin()
--   email_campaign_prepare()           -> sólo service_role (edge function)
--   email_campaign_next_batch()        -> sólo service_role (edge function)
--   email_campaign_refresh_counts()    -> sólo service_role (edge function)
--   email_campaign_audience (vista)     -> sólo service_role
--   marketing_unsubscribe_info(token)  -> anon (página /baja/:token)
--   marketing_unsubscribe(token)       -> anon (página /baja/:token y edge
--                                         email-unsubscribe). El token ES la
--                                         credencial: uuid aleatorio.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Baja de marketing en customers
-- ---------------------------------------------------------------------------
alter table public.customers
	add column if not exists marketing_opt_out boolean not null default false,
	add column if not exists marketing_opt_out_at timestamptz,
	add column if not exists marketing_unsub_token uuid not null default gen_random_uuid();

create unique index if not exists customers_marketing_unsub_token_key
	on public.customers (marketing_unsub_token);

comment on column public.customers.marketing_opt_out is
	'true = no quiere recibir mails de campañas (link de baja). No afecta los mails transaccionales de pedidos.';
comment on column public.customers.marketing_unsub_token is
	'Token del link de baja de los mails de campañas (/baja/:token). Es la única credencial para darse de baja.';

-- ---------------------------------------------------------------------------
-- 2. Campañas
-- ---------------------------------------------------------------------------
create table if not exists public.email_campaigns (
	id               uuid primary key default gen_random_uuid(),
	subject          text not null default '',
	preheader        text not null default '',
	-- Texto con formato mínimo: línea en blanco = párrafo, **negrita**,
	-- [texto](https://link). Lo renderiza la edge function (fuente única).
	body             text not null default '',
	cta_text         text,
	cta_url          text,
	image_url        text,
	status           text not null default 'draft'
	                 check (status in ('draft', 'sending', 'sent', 'failed')),
	created_by       uuid references auth.users(id) on delete set null,
	created_at       timestamptz not null default now(),
	updated_at       timestamptz not null default now(),
	started_at       timestamptz,
	sent_at          timestamptz,
	last_test_to     text,
	last_test_at     timestamptz,
	recipients_count integer not null default 0,
	sent_count       integer not null default 0,
	failed_count     integer not null default 0,
	last_error       text
);

create index if not exists email_campaigns_created_at_idx
	on public.email_campaigns (created_at desc);

-- ---------------------------------------------------------------------------
-- 3. Un registro por destinatario
-- ---------------------------------------------------------------------------
-- status:
--   pending  -> todavía no se intentó
--   sending  -> tomado por un lote (batch_key). Si la función muere en el medio,
--               el lote se reintenta con el MISMO batch_key, que es la
--               Idempotency-Key de Resend: Resend no lo duplica (24 h).
--   sent     -> Resend lo aceptó
--   failed   -> Resend lo rechazó (error guardado)
--   skipped  -> se dio de baja entre que se armó la lista y le tocaba el turno
create table if not exists public.email_campaign_sends (
	id           uuid primary key default gen_random_uuid(),
	campaign_id  uuid not null references public.email_campaigns(id) on delete cascade,
	customer_id  uuid references public.customers(id) on delete set null,
	email        text not null,
	first_name   text,
	unsub_token  uuid,
	status       text not null default 'pending'
	             check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
	batch_key    text,
	claimed_at   timestamptz,
	attempts     integer not null default 0,
	provider_id  text,
	error        text,
	sent_at      timestamptz,
	created_at   timestamptz not null default now(),
	unique (campaign_id, email)
);

create index if not exists email_campaign_sends_campaign_status_idx
	on public.email_campaign_sends (campaign_id, status);
create index if not exists email_campaign_sends_batch_idx
	on public.email_campaign_sends (campaign_id, batch_key) where status = 'sending';

-- ---------------------------------------------------------------------------
-- 4. RLS: sólo admin. La edge function usa service_role (salta RLS).
-- ---------------------------------------------------------------------------
alter table public.email_campaigns enable row level security;
alter table public.email_campaign_sends enable row level security;

drop policy if exists email_campaigns_admin on public.email_campaigns;
create policy email_campaigns_admin on public.email_campaigns
	for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists email_campaign_sends_admin_read on public.email_campaign_sends;
create policy email_campaign_sends_admin_read on public.email_campaign_sends
	for select using (public.is_admin());
-- Sin políticas de escritura: las filas de envío sólo las escribe el servidor.

-- Una campaña que ya salió (o está saliendo) no se edita: el texto tiene que
-- ser el mismo para todos, y el reintento de un lote reusa la Idempotency-Key
-- de Resend, que exige el mismo contenido.
create or replace function public.email_campaigns_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
	if old.status <> 'draft' and (
		new.subject   is distinct from old.subject or
		new.preheader is distinct from old.preheader or
		new.body      is distinct from old.body or
		new.cta_text  is distinct from old.cta_text or
		new.cta_url   is distinct from old.cta_url or
		new.image_url is distinct from old.image_url
	) then
		raise exception 'La campaña ya se envió: duplicala para mandar otra.';
	end if;
	new.updated_at := now();
	return new;
end;
$$;
revoke all on function public.email_campaigns_guard() from public, anon, authenticated;

drop trigger if exists email_campaigns_guard_trg on public.email_campaigns;
create trigger email_campaigns_guard_trg
	before update on public.email_campaigns
	for each row execute function public.email_campaigns_guard();

-- ---------------------------------------------------------------------------
-- 5. Destinatarios
-- ---------------------------------------------------------------------------
-- Vista interna (no expuesta: se revoca a anon/authenticated). Una fila por
-- dirección: si hay customers duplicados con el mismo mail se queda con el más
-- viejo, y si CUALQUIERA de ellos se dio de baja, la dirección queda afuera.
create or replace view public.email_campaign_audience
with (security_invoker = true) as
with base as (
	select c.id, lower(trim(c.email)) as email, c.full_name,
	       c.marketing_unsub_token, c.created_at
	  from public.customers c
	 where c.user_id is not null
	   and c.internal = false
	   and c.email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
),
bajas as (
	select distinct lower(trim(email)) as email
	  from public.customers
	 where marketing_opt_out = true
)
select distinct on (b.email)
       b.id as customer_id,
       b.email,
       nullif(split_part(trim(coalesce(b.full_name, '')), ' ', 1), '') as first_name,
       b.marketing_unsub_token as unsub_token
  from base b
 where not exists (select 1 from bajas x where x.email = b.email)
 order by b.email, b.created_at;

revoke all on public.email_campaign_audience from public, anon, authenticated;
grant select on public.email_campaign_audience to service_role;

-- Cuántos recibirían una campaña HOY. Lo llama el panel (admin).
create or replace function public.email_campaign_recipient_count()
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
begin
	if not public.is_admin() then
		raise exception 'solo admin';
	end if;
	return (select count(*)::int from public.email_campaign_audience);
end;
$$;
revoke all on function public.email_campaign_recipient_count() from public, anon;
grant execute on function public.email_campaign_recipient_count() to authenticated, service_role;

-- Congela la lista de destinatarios de una campaña en borrador y la pasa a
-- 'sending'. Si ya no está en borrador no toca nada (retomar un envío no suma
-- gente que se registró después de confirmar). Devuelve la cantidad congelada.
create or replace function public.email_campaign_prepare(p_campaign uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
	v_status text;
	v_n integer;
begin
	select status into v_status from public.email_campaigns
	 where id = p_campaign for update;
	if v_status is null then
		raise exception 'campaña inexistente';
	end if;

	if v_status = 'draft' then
		insert into public.email_campaign_sends (campaign_id, customer_id, email, first_name, unsub_token)
		select p_campaign, a.customer_id, a.email, a.first_name, a.unsub_token
		  from public.email_campaign_audience a
		on conflict (campaign_id, email) do nothing;

		select count(*)::int into v_n from public.email_campaign_sends where campaign_id = p_campaign;

		update public.email_campaigns
		   set status = 'sending',
		       started_at = coalesce(started_at, now()),
		       recipients_count = v_n
		 where id = p_campaign;
	elsif v_status = 'failed' then
		-- Reintento manual de una campaña que quedó en error: vuelve a 'sending'
		-- con la lista que ya tenía.
		update public.email_campaigns set status = 'sending', last_error = null
		 where id = p_campaign;
	end if;

	select recipients_count into v_n from public.email_campaigns where id = p_campaign;
	return v_n;
end;
$$;
revoke all on function public.email_campaign_prepare(uuid) from public, anon, authenticated;
grant execute on function public.email_campaign_prepare(uuid) to service_role;

-- Toma el próximo lote a enviar. Primero, un lote que quedó colgado en
-- 'sending' (la función murió antes de anotar el resultado): se devuelve con su
-- batch_key ORIGINAL para que Resend lo reconozca y no lo duplique. Si no hay,
-- toma hasta p_limit pendientes con un batch_key nuevo. FOR UPDATE SKIP LOCKED
-- evita que dos invocaciones simultáneas (dos pestañas) tomen las mismas filas.
-- Los que se dieron de baja mientras tanto salen como 'skipped'.
create or replace function public.email_campaign_next_batch(
	p_campaign uuid,
	p_limit integer default 100,
	p_stale_seconds integer default 180
)
returns table (id uuid, email text, first_name text, unsub_token uuid, batch_key text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
	v_key text;
begin
	-- Bajas de último momento.
	update public.email_campaign_sends s
	   set status = 'skipped', error = 'se dio de baja antes del envío'
	 where s.campaign_id = p_campaign
	   and s.status = 'pending'
	   and exists (
		select 1 from public.customers c
		 where lower(trim(c.email)) = s.email and c.marketing_opt_out = true
	   );

	-- 1) Lote colgado.
	select s.batch_key into v_key
	  from public.email_campaign_sends s
	 where s.campaign_id = p_campaign
	   and s.status = 'sending'
	   and s.claimed_at < now() - make_interval(secs => p_stale_seconds)
	 order by s.claimed_at
	 limit 1;

	if v_key is not null then
		return query
		update public.email_campaign_sends s
		   set claimed_at = now(), attempts = s.attempts + 1
		 where s.campaign_id = p_campaign and s.status = 'sending' and s.batch_key = v_key
		returning s.id, s.email, s.first_name, s.unsub_token, s.batch_key;
		return;
	end if;

	-- 2) Lote nuevo.
	v_key := p_campaign::text || ':' || gen_random_uuid()::text;
	return query
	update public.email_campaign_sends s
	   set status = 'sending', batch_key = v_key, claimed_at = now(), attempts = s.attempts + 1
	 where s.id in (
		select p.id from public.email_campaign_sends p
		 where p.campaign_id = p_campaign and p.status = 'pending'
		 order by p.email
		 limit greatest(1, least(p_limit, 100))
		 for update skip locked
	 )
	returning s.id, s.email, s.first_name, s.unsub_token, s.batch_key;
end;
$$;
revoke all on function public.email_campaign_next_batch(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.email_campaign_next_batch(uuid, integer, integer) to service_role;

-- Recalcula contadores y cierra la campaña si no queda nada por mandar.
-- Devuelve cuántos quedan (pending + sending).
create or replace function public.email_campaign_refresh_counts(p_campaign uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
	v_sent int; v_failed int; v_left int; v_total int;
begin
	select count(*) filter (where status = 'sent'),
	       count(*) filter (where status = 'failed'),
	       count(*) filter (where status in ('pending', 'sending')),
	       count(*)
	  into v_sent, v_failed, v_left, v_total
	  from public.email_campaign_sends where campaign_id = p_campaign;

	update public.email_campaigns
	   set sent_count = v_sent,
	       failed_count = v_failed,
	       recipients_count = v_total,
	       status = case
	                  when status = 'sending' and v_left = 0 then
	                    case when v_sent = 0 and v_failed > 0 then 'failed' else 'sent' end
	                  else status
	                end,
	       sent_at = case when status = 'sending' and v_left = 0 then now() else sent_at end
	 where id = p_campaign;

	return v_left;
end;
$$;
revoke all on function public.email_campaign_refresh_counts(uuid) from public, anon, authenticated;
grant execute on function public.email_campaign_refresh_counts(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Baja (pública, por token)
-- ---------------------------------------------------------------------------
-- Para la página /baja/:token: muestra la dirección enmascarada antes de
-- confirmar (no se da de baja con sólo abrir el link: los antivirus de correo
-- corporativo "abren" todos los links de un mail).
create or replace function public.marketing_unsubscribe_info(p_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
	v_email text;
	v_out boolean;
begin
	select lower(trim(email)), marketing_opt_out into v_email, v_out
	  from public.customers where marketing_unsub_token = p_token;
	if v_email is null then
		return jsonb_build_object('ok', false);
	end if;
	return jsonb_build_object(
		'ok', true,
		-- f***@gmail.com: alcanza para que reconozca su dirección sin exponerla.
		'email', left(v_email, 1) || '***@' || split_part(v_email, '@', 2),
		'unsubscribed', v_out
	);
end;
$$;
revoke all on function public.marketing_unsubscribe_info(uuid) from public;
grant execute on function public.marketing_unsubscribe_info(uuid) to anon, authenticated, service_role;

-- Da de baja la DIRECCIÓN (todas las filas de customers con ese mail).
-- Idempotente. Devuelve ok=false si el token no existe.
create or replace function public.marketing_unsubscribe(p_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
	v_email text;
begin
	select lower(trim(email)) into v_email
	  from public.customers where marketing_unsub_token = p_token;
	if v_email is null then
		return jsonb_build_object('ok', false);
	end if;

	update public.customers
	   set marketing_opt_out = true,
	       marketing_opt_out_at = coalesce(marketing_opt_out_at, now())
	 where lower(trim(email)) = v_email;

	return jsonb_build_object(
		'ok', true,
		'email', left(v_email, 1) || '***@' || split_part(v_email, '@', 2)
	);
end;
$$;
revoke all on function public.marketing_unsubscribe(uuid) from public;
grant execute on function public.marketing_unsubscribe(uuid) to anon, authenticated, service_role;
