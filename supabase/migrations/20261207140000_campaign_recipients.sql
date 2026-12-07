-- 07/12/2026 — pedido del dueño: en Mails poder elegir a quién se le manda (no
-- sólo "a todos") y ver a quién le llegó cada campaña.
--
--   email_campaigns.recipient_emails: null = todos los registrados (como antes);
--     con mails = sólo esos (siempre dentro de la audiencia: quien se dio de
--     baja o no tiene cuenta NO entra aunque esté en la lista).
--   email_campaign_prepare: respeta esa lista.
--   email_campaign_audience_list(): la lista para el selector del panel (admin).

begin;

alter table public.email_campaigns
	add column if not exists recipient_emails text[];

create or replace function public.email_campaign_prepare(p_campaign uuid)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
	v_status text;
	v_lista text[];
	v_n integer;
begin
	select status, recipient_emails into v_status, v_lista
	  from public.email_campaigns
	 where id = p_campaign for update;
	if v_status is null then
		raise exception 'campaña inexistente';
	end if;

	if v_status = 'draft' then
		insert into public.email_campaign_sends (campaign_id, customer_id, email, first_name, unsub_token)
		select p_campaign, a.customer_id, a.email, a.first_name, a.unsub_token
		  from public.email_campaign_audience a
		 where v_lista is null
		    or cardinality(v_lista) = 0
		    or a.email = any (select lower(trim(x)) from unnest(v_lista) x)
		on conflict (campaign_id, email) do nothing;

		select count(*)::int into v_n from public.email_campaign_sends where campaign_id = p_campaign;

		update public.email_campaigns
		   set status = 'sending',
		       started_at = coalesce(started_at, now()),
		       recipients_count = v_n
		 where id = p_campaign;
	elsif v_status = 'failed' then
		update public.email_campaigns set status = 'sending', last_error = null
		 where id = p_campaign;
	end if;

	select recipients_count into v_n from public.email_campaigns where id = p_campaign;
	return v_n;
end;
$function$;

revoke all on function public.email_campaign_prepare(uuid) from public, anon, authenticated;
grant execute on function public.email_campaign_prepare(uuid) to service_role;

-- Selector de destinatarios del panel: sólo admin.
create or replace function public.email_campaign_audience_list()
 returns table(email text, first_name text, full_name text)
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
begin
	if not public.is_admin() then
		raise exception 'solo admin';
	end if;
	return query
	select a.email, a.first_name, c.full_name
	  from public.email_campaign_audience a
	  left join public.customers c on c.id = a.customer_id
	 order by a.email;
end;
$function$;

revoke all on function public.email_campaign_audience_list() from public, anon;
grant execute on function public.email_campaign_audience_list() to authenticated;

commit;
