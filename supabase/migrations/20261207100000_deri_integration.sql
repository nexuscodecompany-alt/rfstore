-- =============================================================================
-- Integración con Deri (Gestión Post) — 07/12/2026
--
-- Propuesta aprobada por RF:
--   * Cada venta web pagada se crea sola como envío en Deri.
--   * El estado del envío se actualiza solo (webhook de Deri + repaso por cron).
--   * Botón para imprimir la etiqueta desde el panel.
--   * Link de seguimiento en la orden y por mail al cliente.
--
-- Piezas:
--   deri_shipments      -> un envío por orden (order_id PK). Sólo el admin lo ve.
--   app_settings.deri_config -> interruptor y opciones. Arranca APAGADO.
--   get_order_tracking  -> lo que ve el CLIENTE de su propio pedido (link y estado).
--   deri_tick()         -> cron cada 10 min: llama a la edge `deri` {action:'tick'}
--                          (crea los pendientes y repasa estados).
--
-- La API key de Deri vive SÓLO en los secrets de Supabase (DERI_API_KEY), igual
-- que el token del webhook (DERI_WEBHOOK_TOKEN). Nada de eso pasa por la base.
-- =============================================================================

begin;

create table if not exists public.deri_shipments (
	order_id        bigint primary key references public.orders(id) on delete cascade,
	-- Nuestro lado: pending (por crear) / created / failed / cancelled
	state           text not null default 'pending'
	                check (state in ('pending', 'created', 'failed', 'cancelled')),
	deri_id         text unique,          -- id = código de seguimiento en Deri
	tracking_url    text,
	status_id       text,                 -- PENDING, PREPARED, ON_THE_WAY, FINISHED...
	status_name     text,                 -- "Registrado", "Preparado", "Viajando"...
	status_at       timestamptz,
	prepared        boolean not null default false,
	operator_name   text,
	delivery_start  timestamptz,
	delivery_end    timestamptz,
	attempts        int not null default 0,
	last_error      text,
	last_attempt_at timestamptz,
	last_checked_at timestamptz,
	last_event_ts   bigint,               -- ts del último webhook procesado (ms)
	customer_notified_at timestamptz,
	created_at      timestamptz not null default now(),
	updated_at      timestamptz not null default now()
);

create index if not exists deri_shipments_state_idx on public.deri_shipments(state);

alter table public.deri_shipments enable row level security;

drop policy if exists deri_shipments_admin_select on public.deri_shipments;
create policy deri_shipments_admin_select on public.deri_shipments
	for select to authenticated using (public.is_admin());
-- Escribe SÓLO la edge function (service_role, que saltea RLS).

revoke all on public.deri_shipments from anon;
revoke insert, update, delete on public.deri_shipments from authenticated;

-- Configuración (sin secretos). Apagada: no se manda nada hasta que el admin la prenda.
insert into public.app_settings(key, value)
values ('deri_config', jsonb_build_object(
	'enabled', false,
	-- Zonas del checkout que se mandan a Deri. El interior va por DAC.
	'zones', jsonb_build_array('montevideo', 'canelones'),
	-- Sólo órdenes cobradas desde esta fecha (el panel la fija al prender).
	'start_from', null,
	-- false = el envío entra "Registrado" y se toca "Marcar preparado" cuando el
	-- paquete está listo (casi todo es dropship de CDR).
	'is_prepared', false,
	-- Tipo de servicio / envío de Deri (null = el que tenga la conexión por defecto).
	'service_type_id', null,
	'shipment_type_id', null,
	-- Paquete por defecto (cm / kg)
	'package', jsonb_build_object('width', 30, 'height', 20, 'length', 20, 'weight', 2),
	-- Ventana de entrega cuando el operador no usa franjas horarias (días hábiles).
	'delivery_days', 3,
	'notify_customer', true,
	'max_per_run', 20))
on conflict (key) do nothing;

-- Lo que ve el cliente de SU pedido.
create or replace function public.get_order_tracking(p_order_id bigint)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
	select jsonb_build_object(
		'tracking_url',   d.tracking_url,
		'tracking_code',  d.deri_id,
		'status_id',      d.status_id,
		'status_name',    d.status_name,
		'status_at',      d.status_at,
		'delivery_start', d.delivery_start,
		'delivery_end',   d.delivery_end)
	  from deri_shipments d
	  join orders o on o.id = d.order_id
	  join customers c on c.id = o.customer_id
	 where d.order_id = p_order_id
	   and d.state = 'created'
	   and (c.user_id = auth.uid() or public.is_admin());
$function$;

revoke all on function public.get_order_tracking(bigint) from public, anon;
grant execute on function public.get_order_tracking(bigint) to authenticated;

-- Cron: despierta la edge sólo si la integración está prendida.
create or replace function public.deri_tick()
returns void
language plpgsql
security definer
set search_path to 'public', 'vault', 'net'
as $function$
declare
	v_token text;
	v_secret text;
begin
	if not exists (
		select 1 from app_settings
		 where key = 'deri_config'
		   and coalesce((value->>'enabled')::boolean, false) = true
	) then
		return;
	end if;

	-- cdr_sync_jwt es la anon key (sólo pasa el gateway); quien autoriza es el
	-- secreto propio deri_cron_secret (= DERI_CRON_SECRET de la edge).
	select decrypted_secret into v_token
	  from vault.decrypted_secrets where name = 'cdr_sync_jwt' limit 1;
	select decrypted_secret into v_secret
	  from vault.decrypted_secrets where name = 'deri_cron_secret' limit 1;
	if coalesce(v_token, '') = '' or coalesce(v_secret, '') = '' then
		raise notice 'cdr_sync_jwt / deri_cron_secret no están en Vault — skip';
		return;
	end if;

	perform net.http_post(
		url := 'https://bwjptocnkqedakdibosu.supabase.co/functions/v1/deri',
		headers := jsonb_build_object(
			'Content-Type', 'application/json',
			'Authorization', 'Bearer ' || v_token,
			'apikey', v_token,
			'x-cron-secret', v_secret),
		body := '{"action":"tick"}'::jsonb,
		timeout_milliseconds := 120000);
end;
$function$;

revoke all on function public.deri_tick() from public, anon, authenticated;
grant execute on function public.deri_tick() to service_role;

select cron.unschedule('deri-tick')
 where exists (select 1 from cron.job where jobname = 'deri-tick');
select cron.schedule('deri-tick', '*/10 * * * *', $$ select public.deri_tick(); $$);

commit;
