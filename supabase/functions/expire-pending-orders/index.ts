// Edge Function: expire-pending-orders
// Marca como 'expirado' las órdenes pago_pendiente más viejas que 6 horas
// y libera su stock vía release_order_stock (idempotente).
//
// v2: también vence las órdenes de PAGO COMBINADO (estado 'Pendiente'), pero
// con una ventana mucho más larga: ahí el cliente tiene que hacer una
// transferencia bancaria, que puede demorar un día hábil o más. Y si ya entró
// plata por alguno de los dos medios, release_order_stock se niega a liberarla:
// eso lo resuelve una persona, no un cron.
//
// v3 (2026-12-18, pedido de RF): transferencia y depósito vencen a las 8 HORAS
// HÁBILES (lunes a viernes de 8 a 18, hora de Uruguay; mismo horario que figura
// en /about), no a las 6 h corridas. Un pedido del viernes 17:00 vence el lunes
// 15:00. Feriados no se descuentan. MercadoPago / Getnet siguen en 6 h.
//
// Está pensada para ejecutarse periódicamente (pg_cron cada hora).
// Idempotente: release_order_stock devuelve false si la orden ya fue
// finalizada, así que correrla múltiples veces es seguro.

// deno-lint-ignore-file no-explicit-any
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const EXPIRE_HOURS = 6;
// Pago combinado: 24 horas para completar los dos pagos (decisión del dueño).
// Si se cambia, hay que cambiar también el plazo que se le anuncia al cliente en
// el checkout (CdrCheckoutForm) y en el mail (send-transfer-email): si el pedido
// vence sin que se lo hayan avisado, se pierde la venta y el cliente reclama.
const EXPIRE_HYBRID_HOURS = 24;
// Transferencia / depósito: horas HÁBILES (ver businessDeadline).
const EXPIRE_TRANSFER_BUSINESS_HOURS = 8;
const BUSINESS_START_HOUR = 8; // 8:00 UY
const BUSINESS_END_HOUR = 18; // 18:00 UY
const UY_OFFSET_MS = 3 * 3600_000; // Uruguay = UTC−3 todo el año
const TRANSFER_METHODS = new Set(['transfer', 'deposit']);

/**
 * Momento en que se cumplen `hours` horas hábiles contadas desde `start`.
 * Horario hábil: lunes a viernes, de BUSINESS_START_HOUR a BUSINESS_END_HOUR (UY).
 * Si el pedido entra fuera de horario, el reloj arranca en la próxima apertura.
 */
export function businessDeadline(start: Date, hours: number): Date {
	// Trabajamos con un "reloj" corrido a hora de Uruguay usando los getters UTC.
	const t = new Date(start.getTime() - UY_OFFSET_MS);
	let left = hours * 3600_000;
	for (let guard = 0; guard < 60 && left > 0; guard++) {
		const wd = t.getUTCDay();
		const open = new Date(t); open.setUTCHours(BUSINESS_START_HOUR, 0, 0, 0);
		const close = new Date(t); close.setUTCHours(BUSINESS_END_HOUR, 0, 0, 0);
		if (wd === 0 || wd === 6 || t >= close) {
			// Al día siguiente a la apertura.
			t.setUTCDate(t.getUTCDate() + 1);
			t.setUTCHours(BUSINESS_START_HOUR, 0, 0, 0);
			continue;
		}
		if (t < open) t.setTime(open.getTime());
		const chunk = Math.min(left, close.getTime() - t.getTime());
		t.setTime(t.getTime() + chunk);
		left -= chunk;
	}
	return new Date(t.getTime() + UY_OFFSET_MS);
}

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async req => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

	try {
		const now = Date.now();
		const cutoff = new Date(now - EXPIRE_HOURS * 60 * 60 * 1000).toISOString();
		const cutoffHybrid = new Date(Date.now() - EXPIRE_HYBRID_HOURS * 60 * 60 * 1000).toISOString();

		const { data: stale, error } = await supabase
			.from('orders')
			.select('id, payment_method, payment_status, created_at')
			.eq('status', 'pago_pendiente')
			.lt('created_at', cutoff);

		if (error) throw new Error(error.message);

		// Transferencia / depósito: además de las 6 h corridas, tienen que haber
		// pasado 8 horas HÁBILES (8 hábiles siempre son ≥ 8 h corridas > 6 h, así
		// que el filtro de arriba no deja ninguna afuera).
		const pending: { id: number; reason: string; deadline: string }[] = [];
		const staleFiltered = (stale ?? []).filter((o: any) => {
			if (!TRANSFER_METHODS.has(String(o.payment_method ?? ''))) return true;
			const deadline = businessDeadline(new Date(o.created_at), EXPIRE_TRANSFER_BUSINESS_HOURS);
			if (deadline.getTime() <= now) return true;
			pending.push({ id: o.id, reason: 'transfer_business_hours', deadline: deadline.toISOString() });
			return false;
		});
		stale?.splice(0, stale.length, ...staleFiltered);

		// Órdenes de pago combinado que nunca se completaron. Las que ya tienen
		// una parte cobrada las saltea release_order_stock.
		const { data: staleHybrid, error: errHybrid } = await supabase
			.from('orders')
			.select('id, payment_method, payment_status')
			.eq('status', 'Pendiente')
			.eq('payment_method', 'hybrid')
			.neq('payment_status', 'paid')
			.lt('created_at', cutoffHybrid);

		if (errHybrid) throw new Error(errHybrid.message);
		(stale ?? []).push(...(staleHybrid ?? []));

		const expired: number[] = [];
		const skipped: { id: number; reason: string }[] = [];

		// Tarjeta (Getnet / Placetopay): si la sesión de pago sigue abierta (por
		// ejemplo, una transacción en revisión manual), la orden NO se vence: el
		// resultado lo aplica placetopay-reconcile cuando Getnet lo resuelva.
		const ptpIds = (stale ?? []).filter((o: any) => o.payment_method === 'placetopay').map((o: any) => o.id);
		const ptpOpen = new Set<number>();
		if (ptpIds.length > 0) {
			const { data: open } = await supabase
				.from('placetopay_sessions')
				.select('order_id')
				.in('order_id', ptpIds)
				.eq('status', 'PENDING');
			for (const r of open ?? []) ptpOpen.add(Number((r as any).order_id));
		}

		for (const o of stale ?? []) {
			// No expirar si ya pagó con MP pero el webhook todavía no llegó.
			// Mejor mantener pago_pendiente para que el webhook lo procese.
			if (o.payment_status === 'paid' || o.payment_status === 'in_process') {
				skipped.push({ id: o.id, reason: o.payment_status });
				continue;
			}
			if (ptpOpen.has(o.id)) {
				skipped.push({ id: o.id, reason: 'placetopay_session_open' });
				continue;
			}
			try {
				const { data: released } = await supabase.rpc('release_order_stock', {
					p_order_id: o.id,
					p_new_status: 'expirado',
				});
				if (released) expired.push(o.id);
				else skipped.push({ id: o.id, reason: 'no-op' });
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				skipped.push({ id: o.id, reason: msg });
			}
		}

		return new Response(
			JSON.stringify({
				ok: true,
				checked: stale?.length ?? 0,
				expired,
				skipped,
				waiting: pending,
				cutoff_iso: cutoff,
			}),
			{ status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
		);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		return new Response(JSON.stringify({ ok: false, error: msg }), {
			status: 500,
			headers: { ...corsHeaders, 'Content-Type': 'application/json' },
		});
	}
});
