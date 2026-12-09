-- 09/12/2026
-- 1) Pago combinado con Getnet: la parte "tarjeta" del combinado puede ir por
--    MercadoPago (como hasta ahora) o por Getnet (Placetopay).
--    Para no tocar todo lo que ya lee el desglose (mails, panel, confirmación de
--    la transferencia), el monto de la tarjeta sigue en payment_split.mercadopago
--    y en orders.paid_mp_usd; se agrega payment_split.card = 'mercadopago' |
--    'placetopay' para saber POR DÓNDE se cobra esa parte.
-- 2) Moneda de la factura elegida por el cliente: orders.invoice_currency
--    ('UYU' | 'USD'). Fixed la usa como moneda por defecto en las ventas web
--    (el admin igual la puede cambiar al facturar).

alter table public.orders
  add column if not exists invoice_currency text
  check (invoice_currency is null or invoice_currency in ('UYU', 'USD'));

comment on column public.orders.invoice_currency is
  'Moneda en que el cliente pidió la factura (checkout). null = la regla de siempre (moneda del cobro).';

/* ------------------------------------------------------------------------ */
/*  Moneda de la factura: la fija el dueño de la orden (o un admin) mientras  */
/*  no esté facturada.                                                        */
/* ------------------------------------------------------------------------ */
create or replace function public.set_order_invoice_currency(p_order_id bigint, p_currency text)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_owner uuid;
begin
  if p_currency not in ('UYU', 'USD') then
    raise exception 'Moneda inválida: %', p_currency;
  end if;
  select c.user_id into v_owner
    from orders o join customers c on c.id = o.customer_id
   where o.id = p_order_id;
  if not found then raise exception 'Pedido no encontrado'; end if;
  if v_owner is distinct from auth.uid() and not public.is_admin() then
    raise exception 'Pedido no encontrado';
  end if;
  -- Ya facturada: no se cambia (la factura emitida manda).
  if exists (select 1 from invoices i
              where (i.order_id = p_order_id or p_order_id = any(coalesce(i.order_ids, '{}')))
                and i.kind = 'venta'
                and i.status in ('enviando', 'emitida', 'aceptada')) then
    return false;
  end if;
  update orders set invoice_currency = p_currency where id = p_order_id;
  return true;
end;
$function$;

revoke all on function public.set_order_invoice_currency(bigint, text) from public, anon;
grant execute on function public.set_order_invoice_currency(bigint, text) to authenticated, service_role;

/* ------------------------------------------------------------------------ */
/*  register_hybrid_payment: acepta 'placetopay' como parte de tarjeta.       */
/* ------------------------------------------------------------------------ */
create or replace function public.register_hybrid_payment(p_order_id bigint, p_method text, p_amount numeric)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  o          public.orders;
  v_pagado   numeric;
  v_completa boolean := false;
begin
  if p_method not in ('mercadopago', 'placetopay', 'transfer') then
    raise exception 'Medio de pago inválido para un pago combinado: %', p_method;
  end if;

  select * into o from orders where id = p_order_id for update;
  if o.id is null then raise exception 'order_not_found'; end if;
  if coalesce(o.payment_method,'') <> 'hybrid' then
    raise exception 'La orden % no es de pago combinado', p_order_id;
  end if;

  -- La parte de tarjeta se cobra por UN medio: el que eligió en el checkout.
  if p_method in ('mercadopago', 'placetopay')
     and coalesce(o.payment_split->>'card', 'mercadopago') <> p_method then
    raise exception 'La parte con tarjeta del pedido % no es de %', p_order_id, p_method;
  end if;

  -- Idempotente: cada parte se registra una sola vez. Si el aviso llega dos
  -- veces (pasa), el monto no se suma dos veces.
  if p_method in ('mercadopago', 'placetopay') then
    if o.paid_mp_usd > 0 then return false; end if;
    update orders set paid_mp_usd = round(p_amount, 2) where id = p_order_id;
  else
    if o.paid_transfer_usd > 0 then return false; end if;
    update orders set paid_transfer_usd = round(p_amount, 2) where id = p_order_id;
  end if;

  -- Entró plata de verdad: recién ACÁ se saca el stock del catálogo, aunque
  -- todavía falte la otra parte. take_order_stock es idempotente.
  perform public.take_order_stock(p_order_id);

  select paid_mp_usd + paid_transfer_usd into v_pagado from orders where id = p_order_id;

  if v_pagado + 0.01 >= o.total_amount and coalesce(o.payment_status,'') <> 'paid' then
    update orders
       set payment_status = 'paid',
           status         = 'Concretado',
           paid_at        = now()
     where id = p_order_id;
    v_completa := true;
  end if;

  return v_completa;
end;
$function$;

create or replace function public.hybrid_payment_status(p_order_id bigint)
returns jsonb
language sql
stable security definer
set search_path to 'public'
as $function$
  select jsonb_build_object(
    'is_hybrid',       coalesce(o.payment_method,'') = 'hybrid',
    'split',           o.payment_split,
    'card',            coalesce(o.payment_split->>'card', 'mercadopago'),
    'paid_mp',         o.paid_mp_usd,
    'paid_transfer',   o.paid_transfer_usd,
    'total',           o.total_amount,
    'pending',         greatest(0, o.total_amount - o.paid_mp_usd - o.paid_transfer_usd),
    'mp_done',         o.paid_mp_usd > 0,
    'transfer_done',   o.paid_transfer_usd > 0
  )
  from orders o where o.id = p_order_id;
$function$;

/* ------------------------------------------------------------------------ */
/*  place_cdr_order: misma firma (NO crear sobrecarga). Se parchea el cuerpo  */
/*  vigente con reemplazos exactos; si alguno no aparece, la migración falla  */
/*  y no cambia nada.                                                        */
/*   - payment_split.card = 'mercadopago' | 'placetopay' (Getnet sólo si el   */
/*     interruptor placetopay_mode lo permite, igual que el pago con tarjeta) */
/*   - p_invoice.currency = 'UYU' | 'USD' -> orders.invoice_currency          */
/* ------------------------------------------------------------------------ */
do $mig$
declare
  d text := pg_get_functiondef('public.place_cdr_order(jsonb,numeric,jsonb,text,text,text,text,numeric,text,jsonb,jsonb)'::regprocedure);
  f text;
  r text;
  pairs text[][] := array[
    -- variables
    array[
      E'  v_tr numeric := 0;\nbegin',
      E'  v_tr numeric := 0;\n  v_card text := null;\n  v_inv_cur text := null;\nbegin'],
    -- validación del combinado: con qué tarjeta
    array[
      E'      raise exception ''En el pago combinado los dos montos tienen que ser mayores a cero'';\n    end if;',
      E'      raise exception ''En el pago combinado los dos montos tienen que ser mayores a cero'';\n    end if;\n    v_card := coalesce(nullif(p_payment_split->>''card'', ''''), ''mercadopago'');\n    if v_card not in (''mercadopago'', ''placetopay'') then\n      raise exception ''Medio de tarjeta inválido para el pago combinado'';\n    end if;\n    if v_card = ''placetopay''\n       and not (coalesce((select value #>> ''{}'' from app_settings where key = ''placetopay_mode''), ''off'') = ''all''\n                or (coalesce((select value #>> ''{}'' from app_settings where key = ''placetopay_mode''), ''off'') = ''admins'' and public.is_admin())) then\n      raise exception ''El pago con tarjeta no está disponible por el momento'';\n    end if;'],
    -- moneda de la factura
    array[
      E'  select (value->>''rate'')::numeric, value->>''source''',
      E'  v_inv_cur := case when p_invoice->>''currency'' in (''UYU'', ''USD'') then p_invoice->>''currency'' end;\n\n  select (value->>''rate'')::numeric, value->>''source'''],
    array[
      E'                     payment_split,\n',
      E'                     payment_split, invoice_currency,\n'],
    array[
      E'then jsonb_build_object(''mercadopago'', v_mp, ''transfer'', v_tr) else null end,\n',
      E'then jsonb_build_object(''mercadopago'', v_mp, ''transfer'', v_tr, ''card'', v_card) else null end,\n          v_inv_cur,\n']
  ];
  i int;
begin
  for i in 1 .. array_length(pairs, 1) loop
    f := pairs[i][1];
    r := pairs[i][2];
    if (length(d) - length(replace(d, f, ''))) / length(f) <> 1 then
      raise exception 'place_cdr_order: el fragmento % no aparece exactamente una vez', i;
    end if;
    d := replace(d, f, r);
  end loop;
  execute d;
end
$mig$;
