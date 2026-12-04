-- =============================================================================
-- Reseñas de clientes (pedido del cliente, 04/12/2026)
--
-- "A los 10 días de la compra, un mail automático para que deje su reseña
--  (escrita, video o foto con comentario y estrellas) y después la mostramos en
--  un apartado abajo en la home."
--
-- Piezas:
--   review_requests  -> un pedido de reseña por orden (UNIQUE order_id = nunca
--                       dos mails por la misma compra). El token del link vive
--                       acá; el cliente deja la reseña SIN loguearse.
--   reviews          -> la reseña. Entra 'pending'; NADA se ve en la web hasta
--                       que el admin la aprueba.
--   bucket reviews   -> fotos/video. Público para lectura (nombres aleatorios),
--                       pero SIN política de INSERT: sólo se sube con una URL
--                       firmada que emite la edge review-submit tras validar el
--                       token.
--   get_public_reviews(limit)          -> lo único que ve la home (anon). Sin
--                                         límite usa reviews_config.home_limit.
--   review_request_candidates(...)     -> órdenes a las que hay que escribirles
--                                         (sólo service_role: la usa la edge).
--   review_request_tick()              -> cron diario 13:00 UTC (10:00 UY).
--   app_settings.reviews_config        -> interruptor. Arranca APAGADO.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Pedidos de reseña (un mail por orden)
-- -----------------------------------------------------------------------------
create table if not exists public.review_requests (
	id            uuid primary key default gen_random_uuid(),
	order_id      bigint not null unique references public.orders(id) on delete cascade,
	customer_id   uuid references public.customers(id) on delete set null,
	email         text,
	-- 64 hex = 2 uuid v4 concatenados (~244 bits aleatorios). Inadivinable. El
	-- token NUNCA aparece en rutas de storage (esas son públicas): las carpetas
	-- de media usan review_requests.id.
	token         text not null unique
	              default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
	-- pending: reservado por la corrida, todavía sin respuesta de Resend
	-- sent / failed: resultado del envío
	-- skipped: no se le escribe (p. ej. ya recibió otro pedido de reseña hace poco)
	status        text not null default 'pending'
	              check (status in ('pending', 'sent', 'failed', 'skipped')),
	skip_reason   text,
	attempts      integer not null default 0,
	error         text,
	resend_id     text,
	upload_count  integer not null default 0,  -- URLs firmadas emitidas (tope anti-abuso)
	sent_at       timestamptz,
	opened_at     timestamptz,
	submitted_at  timestamptz,
	expires_at    timestamptz,                 -- se fija al enviar (sent_at + 60 días)
	created_at    timestamptz not null default now()
);

create index if not exists review_requests_email_idx on public.review_requests (lower(email), created_at desc);
create index if not exists review_requests_status_idx on public.review_requests (status, created_at desc);

alter table public.review_requests enable row level security;

drop policy if exists review_requests_admin_all on public.review_requests;
create policy review_requests_admin_all on public.review_requests
	for all to authenticated
	using (public.is_admin())
	with check (public.is_admin());

-- Ni anon ni clientes leen esta tabla (tiene los tokens). Todo el flujo del
-- cliente pasa por la edge review-submit con service_role.
revoke all on public.review_requests from anon;

-- -----------------------------------------------------------------------------
-- 2. Reseñas
-- -----------------------------------------------------------------------------
create table if not exists public.reviews (
	id            uuid primary key default gen_random_uuid(),
	order_id      bigint not null unique references public.orders(id) on delete cascade,
	request_id    uuid references public.review_requests(id) on delete set null,
	customer_id   uuid references public.customers(id) on delete set null,
	product_id    uuid references public.products(id) on delete set null,
	rating        smallint not null check (rating between 1 and 5),
	comment       text check (comment is null or char_length(comment) <= 2000),
	-- Nombre para mostrar: "Juan P." (nombre + inicial). Se arma en el servidor
	-- a partir de customers.full_name; nunca el nombre completo.
	author_name   text not null default 'Cliente de RF Store',
	-- [{ "path": "r/<request_id>/<random>.jpg", "type": "image" | "video" }]
	media         jsonb not null default '[]'::jsonb
	              check (jsonb_typeof(media) = 'array'),
	status        text not null default 'pending'
	              check (status in ('pending', 'approved', 'rejected')),
	featured      boolean not null default false,  -- destacada en la home (va primero)
	position      integer,                         -- orden manual entre destacadas
	moderated_at  timestamptz,
	moderated_by  uuid,
	created_at    timestamptz not null default now()
);

create index if not exists reviews_status_idx on public.reviews (status, created_at desc);
create index if not exists reviews_home_idx on public.reviews (featured desc, position asc nulls last, created_at desc)
	where status = 'approved';

alter table public.reviews enable row level security;

-- Sólo el admin lee/modera la tabla. El público NO la lee directo (tiene
-- order_id y customer_id): la home usa get_public_reviews().
drop policy if exists reviews_admin_all on public.reviews;
create policy reviews_admin_all on public.reviews
	for all to authenticated
	using (public.is_admin())
	with check (public.is_admin());

revoke all on public.reviews from anon;

-- -----------------------------------------------------------------------------
-- 3. Storage: bucket de media
--   - público para LECTURA por URL (nombres aleatorios, sin listado).
--   - límite duro del bucket: 50 MB y sólo jpg/png/webp/mp4/mov/webm. El tope
--     de 8 MB para imágenes lo valida la edge al emitir la URL y otra vez al
--     confirmar la reseña (mira el tamaño real del objeto).
--   - SIN política de INSERT/UPDATE para anon/authenticated: sólo se sube con
--     una URL firmada (createSignedUploadUrl) que emite review-submit.
--   - el admin puede borrar (al eliminar una reseña se limpian sus archivos).
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
	'reviews', 'reviews', true, 52428800,
	array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm']
)
on conflict (id) do update
	set public = excluded.public,
	    file_size_limit = excluded.file_size_limit,
	    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists reviews_media_admin_delete on storage.objects;
create policy reviews_media_admin_delete on storage.objects
	for delete to authenticated
	using (bucket_id = 'reviews' and public.is_admin());

-- -----------------------------------------------------------------------------
-- 4. Configuración (arranca APAGADA)
--   start_from: fecha de corte. Sólo órdenes cobradas DESDE esa fecha reciben
--   el mail. El panel la fija en "ahora" al encender, para que el primer
--   disparo no le escriba a todo el histórico. Con start_from null la edge no
--   manda nada.
-- -----------------------------------------------------------------------------
insert into public.app_settings (key, value, updated_at)
values (
	'reviews_config',
	jsonb_build_object(
		'enabled', false,
		'days_after', 10,
		'start_from', null,
		'max_age_days', 60,
		'max_per_run', 50,
		'min_rating_home', 4,
		'home_limit', 12,
		'dedupe_days', 30,
		'exclude_emails', '[]'::jsonb
	),
	now()
)
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
-- 5. Reseñas públicas para la home (anon)
--   Sólo approved. Destacadas primero; si no es destacada, tiene que llegar al
--   mínimo de estrellas de la config (min_rating_home). No expone order_id,
--   customer_id ni nada del pedido.
-- -----------------------------------------------------------------------------
create or replace function public.get_public_reviews(p_limit integer default null)
returns table (
	id           uuid,
	rating       smallint,
	comment      text,
	author_name  text,
	media        jsonb,
	product_name text,
	product_slug text,
	featured     boolean,
	created_at   timestamptz
)
language sql
stable
security definer
set search_path to 'public'
as $function$
	with s as (
		select value from public.app_settings where key = 'reviews_config'
	), cfg as (
		select coalesce((select (value->>'min_rating_home')::int from s), 4) as min_rating,
		       coalesce((select (value->>'home_limit')::int from s), 12) as home_limit
	)
	select r.id, r.rating, r.comment, r.author_name, r.media,
	       p.name, p.slug, r.featured, r.created_at
	  from public.reviews r
	  left join public.products p on p.id = r.product_id
	 where r.status = 'approved'
	   and (r.featured or r.rating >= (select min_rating from cfg))
	 order by r.featured desc, r.position asc nulls last, r.created_at desc
	 limit least(greatest(coalesce(p_limit, (select home_limit from cfg)), 1), 50);
$function$;

-- Llamable desde el navegador (home pública): sólo devuelve aprobadas.
revoke all on function public.get_public_reviews(integer) from public;
grant execute on function public.get_public_reviews(integer) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Candidatos a recibir el mail (SÓLO service_role: la llama la edge)
--   - cobrada (payment_status = 'paid') y no cancelada
--   - nada de Mercado Libre (no tenemos el mail del comprador)
--   - cliente con mail válido y no interno
--   - cobrada hace >= p_days días, y DESPUÉS de p_start_from, y no hace más de
--     p_max_age_days (si alguien mueve start_from muy atrás, no le escribimos a
--     una compra de hace un año)
--   - sin pedido de reseña previo ni reseña ya hecha
--   recent_request = ese mail ya recibió un pedido de reseña en los últimos
--   p_dedupe_days días (la edge lo marca 'skipped' para no insistir).
-- -----------------------------------------------------------------------------
create or replace function public.review_request_candidates(
	p_days         integer,
	p_start_from   timestamptz,
	p_max_age_days integer,
	p_dedupe_days  integer,
	p_limit        integer
)
returns table (
	order_id       bigint,
	customer_id    uuid,
	email          text,
	full_name      text,
	paid_at        timestamptz,
	channel        text,
	recent_request boolean
)
language sql
stable
security definer
set search_path to 'public'
as $function$
	select o.id,
	       o.customer_id,
	       lower(trim(c.email)),
	       c.full_name,
	       coalesce(o.paid_at, o.created_at),
	       coalesce(o.channel, 'web'),
	       exists (
	         select 1 from public.review_requests rr
	          where lower(rr.email) = lower(trim(c.email))
	            and rr.status in ('pending', 'sent')
	            and rr.created_at > now() - make_interval(days => greatest(coalesce(p_dedupe_days, 0), 0))
	       )
	  from public.orders o
	  join public.customers c on c.id = o.customer_id
	 where o.payment_status = 'paid'
	   and lower(coalesce(o.status, '')) <> 'cancelado'
	   and coalesce(o.channel, 'web') <> 'ml'
	   and coalesce(c.internal, false) = false
	   and c.email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
	   and p_start_from is not null
	   and coalesce(o.paid_at, o.created_at) >= p_start_from
	   and coalesce(o.paid_at, o.created_at) <= now() - make_interval(days => greatest(coalesce(p_days, 10), 0))
	   and coalesce(o.paid_at, o.created_at) >= now() - make_interval(days => greatest(coalesce(p_max_age_days, 60), 1))
	   and not exists (select 1 from public.review_requests rr where rr.order_id = o.id)
	   and not exists (select 1 from public.reviews rv where rv.order_id = o.id)
	 order by coalesce(o.paid_at, o.created_at) asc
	 limit least(greatest(coalesce(p_limit, 50), 1), 200);
$function$;

revoke all on function public.review_request_candidates(integer, timestamptz, integer, integer, integer)
	from public, anon, authenticated;
grant execute on function public.review_request_candidates(integer, timestamptz, integer, integer, integer)
	to service_role;

-- -----------------------------------------------------------------------------
-- 7. Tick del cron (mismo patrón que abandoned_cart_tick / placetopay_reconcile_tick)
--   Si la campaña está apagada NO despierta la edge (cuida pg_net / Disk IO).
-- -----------------------------------------------------------------------------
create or replace function public.review_request_tick()
returns void
language plpgsql
security definer
set search_path to 'public', 'vault', 'net'
as $function$
declare
	v_token text;
begin
	if not exists (
		select 1 from app_settings
		 where key = 'reviews_config'
		   and coalesce((value->>'enabled')::boolean, false) = true
	) then
		return;
	end if;

	select decrypted_secret into v_token
	  from vault.decrypted_secrets where name = 'cdr_sync_jwt' limit 1;
	if v_token is null or v_token = '' then
		raise notice 'cdr_sync_jwt no está en Vault — skip';
		return;
	end if;

	perform net.http_post(
		url := 'https://bwjptocnkqedakdibosu.supabase.co/functions/v1/review-request',
		headers := jsonb_build_object(
			'Content-Type', 'application/json',
			'Authorization', 'Bearer ' || v_token,
			'apikey', v_token),
		body := '{}'::jsonb,
		timeout_milliseconds := 60000);
end;
$function$;

revoke all on function public.review_request_tick() from public, anon, authenticated;
grant execute on function public.review_request_tick() to service_role;

-- Una vez por día, 13:00 UTC = 10:00 Uruguay.
select cron.unschedule('review-request-daily')
 where exists (select 1 from cron.job where jobname = 'review-request-daily');
select cron.schedule('review-request-daily', '0 13 * * *', $$ select public.review_request_tick(); $$);
