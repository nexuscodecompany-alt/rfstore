-- Exportar ventas a Excel (pedido de RF 18/12/2026: "exportar las ventas, tipo por mes").
-- Devuelve las ventas COBRADAS del período (mismo criterio que dashboard_overview:
-- payment_status='paid' y no cancelada/rechazada/expirada), una fila por orden.
-- El CSV se arma en el navegador (botón "Exportar ventas" en /dashboard/ordenes).
--
-- Ganancia estimada (USD), igual que el dashboard:
--   web/ML: sum((precio - costo*1.22) * cant) - descuento - comisión ML - envío ML - otros
--   manual: total - costo manual - extras - comisión - envío ML - otros
-- El envío que paga el cliente (shipping_cost_usd) entra y sale igual: no suma ni resta.
-- En un carrito de ML (mismo ml_pack_id) el envío de ML se cuenta UNA vez.
-- Un jsonb único para esquivar max_rows (ver rfstore-supabase-max-rows).

create or replace function public.export_sales_report(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_out jsonb;
begin
  if not public.is_admin() then
    raise exception 'solo_admin';
  end if;
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'rango_invalido';
  end if;
  if p_to - p_from > interval '400 days' then
    raise exception 'rango_muy_largo';
  end if;

  with base as (
    select o.*,
           row_number() over (partition by coalesce(o.ml_pack_id, 'o' || o.id) order by o.id) as pack_rn
      from orders o
     where o.payment_status = 'paid'
       and lower(coalesce(o.status, '')) not in ('cancelado', 'rechazado', 'expirado', 'cancelled')
       and o.created_at >= p_from and o.created_at < p_to
  ),
  items as (
    select oi.order_id,
           string_agg(
             oi.quantity || 'x ' || coalesce(pr.name, 'Producto')
               || case when coalesce(oi.is_extra, false) then ' (extra)' else '' end,
             ' | ' order by oi.id) as productos,
           sum(oi.quantity)::int as unidades,
           sum(coalesce(oi.cost_usd, pr.price_usd, 0) * 1.22 * oi.quantity) as costo,
           sum((oi.price - coalesce(oi.cost_usd, pr.price_usd, 0) * 1.22) * oi.quantity) as margen
      from order_items oi
      join base b on b.id = oi.order_id
      left join variants v on v.id = oi.variant_id
      left join products pr on pr.id = v.product_id
     group by oi.order_id
  ),
  filas as (
    select b.id,
           b.created_at,
           b.channel,
           b.status,
           b.payment_method,
           b.ml_order_id,
           b.ml_pack_id,
           coalesce(b.ml_currency, 'USD') as moneda,
           b.total_amount,
           b.total_original,
           b.fx_rate,
           coalesce(b.shipping_cost_usd, 0) as envio_cobrado,
           coalesce(b.discount_usd, 0) as descuento,
           b.coupon_code,
           coalesce(b.ml_commission_usd, 0) as comision_ml,
           case when b.pack_rn = 1 then coalesce(b.ml_shipping_cost_usd, 0) else 0 end as envio_ml,
           coalesce(b.ml_other_costs_usd, 0) as otros,
           c.full_name, c.email, c.phone,
           b.shipping_department,
           b.invoice_rut, b.invoice_business_name,
           sc.name as concepto,
           b.manual_description,
           i.productos, i.unidades,
           case when b.channel = 'manual'
                then coalesce(b.manual_cost_usd, 0) + coalesce(b.manual_extra_costs_usd, 0)
                else coalesce(i.costo, 0) end as costo,
           case when b.channel = 'manual'
                then coalesce(b.total_amount, 0) - coalesce(b.manual_cost_usd, 0) - coalesce(b.manual_extra_costs_usd, 0)
                else coalesce(i.margen, 0) - coalesce(b.discount_usd, 0) end as margen
      from base b
      left join items i on i.order_id = b.id
      left join customers c on c.id = b.customer_id
      left join sale_concepts sc on sc.id = b.concept_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'orden', f.id,
           'fecha', to_char(f.created_at at time zone 'America/Montevideo', 'YYYY-MM-DD HH24:MI'),
           'canal', case f.channel when 'ml' then 'Mercado Libre' when 'manual' then 'Manual' else 'Web' end,
           'ml_orden', f.ml_order_id,
           'estado', f.status,
           'metodo_pago', case
               when f.channel = 'ml' then 'Mercado Libre'
               when f.payment_method = 'mercadopago' then 'MercadoPago'
               when f.payment_method = 'placetopay' then 'Tarjeta (Getnet)'
               when f.payment_method = 'transfer' then 'Transferencia'
               when f.payment_method = 'deposit' then 'Depósito'
               when f.payment_method = 'hybrid' then 'Combinado'
               when f.payment_method = 'cash' then 'Efectivo'
               else coalesce(f.payment_method, '') end,
           'cliente', f.full_name,
           'email', f.email,
           'telefono', f.phone,
           'departamento', f.shipping_department,
           'rut', f.invoice_rut,
           'razon_social', f.invoice_business_name,
           'concepto', f.concepto,
           'descripcion', f.manual_description,
           'productos', f.productos,
           'unidades', f.unidades,
           'moneda', f.moneda,
           'total_moneda', case when f.moneda = 'UYU' then coalesce(f.total_original, f.total_amount * coalesce(f.fx_rate, 1)) else f.total_amount end,
           'cotizacion', f.fx_rate,
           'total_usd', round(coalesce(f.total_amount, 0)::numeric, 2),
           'envio_usd', round(f.envio_cobrado::numeric, 2),
           'descuento_usd', round(f.descuento::numeric, 2),
           'cupon', f.coupon_code,
           'costo_usd', round(f.costo::numeric, 2),
           'comision_ml_usd', round(f.comision_ml::numeric, 2),
           'envio_ml_usd', round(f.envio_ml::numeric, 2),
           'otros_usd', round(f.otros::numeric, 2),
           'ganancia_usd', round((f.margen - f.comision_ml - f.envio_ml - f.otros)::numeric, 2)
         ) order by f.created_at), '[]'::jsonb)
    into v_out
    from filas f;

  return v_out;
end;
$$;

revoke all on function public.export_sales_report(timestamptz, timestamptz) from public, anon;
grant execute on function public.export_sales_report(timestamptz, timestamptz) to authenticated, service_role;
