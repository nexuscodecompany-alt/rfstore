-- 07/12/2026: el cron de reseñas NUNCA anduvo. review_request_tick mandaba el
-- JWT de Vault 'cdr_sync_jwt', que es la anon key, y la edge review-request sólo
-- acepta service_role o admin -> 403 todos los días (0 pedidos de reseña).
-- Ahora además manda un secreto propio (Vault 'review_cron_secret' =
-- REVIEW_CRON_SECRET de la edge). El secreto se crea aparte (no va en el repo).

create or replace function public.review_request_tick()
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
		 where key = 'reviews_config'
		   and coalesce((value->>'enabled')::boolean, false) = true
	) then
		return;
	end if;

	select decrypted_secret into v_token
	  from vault.decrypted_secrets where name = 'cdr_sync_jwt' limit 1;
	select decrypted_secret into v_secret
	  from vault.decrypted_secrets where name = 'review_cron_secret' limit 1;
	if coalesce(v_token, '') = '' or coalesce(v_secret, '') = '' then
		raise notice 'cdr_sync_jwt / review_cron_secret no están en Vault — skip';
		return;
	end if;

	perform net.http_post(
		url := 'https://bwjptocnkqedakdibosu.supabase.co/functions/v1/review-request',
		headers := jsonb_build_object(
			'Content-Type', 'application/json',
			'Authorization', 'Bearer ' || v_token,
			'apikey', v_token,
			'x-cron-secret', v_secret),
		body := '{}'::jsonb,
		timeout_milliseconds := 60000);
end;
$function$;

revoke all on function public.review_request_tick() from public, anon, authenticated;
grant execute on function public.review_request_tick() to service_role;
