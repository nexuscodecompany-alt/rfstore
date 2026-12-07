// deri-webhook v1 (2026-12-07) — avisos de Deri (Gestión Post)
//
// Deri manda POST { topic, resource: "order/<id>", ts, attempts } con
// User-Agent "Deri-Webhooks". Topics: ORDER_CREATED, ORDER_STATUS_CHANGED,
// ORDER_RECOORDINATED (puede haber nuevos: se ignoran).
//
// Deri NO firma los avisos, así que:
//   * la URL lleva un token propio (?t=DERI_WEBHOOK_TOKEN) — sin él, 401;
//   * el cuerpo es sólo una pista: el estado real se lee con GET /orders/{id}
//     usando nuestra api-key. Un aviso falso no puede inventar un estado;
//   * sólo se tocan envíos que ya conocemos (deri_shipments.deri_id).
//
// Pueden llegar repetidos o desordenados: se descarta un ts más viejo que el
// último procesado. Hay que contestar 2xx en menos de 5 s (si no, reintenta).
//
// Deploy: --no-verify-jwt (lo llama Deri, sin sesión).
// Env: DERI_API_KEY, DERI_BASE_URL (opcional), DERI_WEBHOOK_TOKEN,
//      SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const DERI_API_KEY = Deno.env.get('DERI_API_KEY') ?? '';
const DERI_BASE = (Deno.env.get('DERI_BASE_URL') ?? 'https://api.deriapp.com').replace(/\/+$/, '') + '/hub/deri/v1';
const WEBHOOK_TOKEN = Deno.env.get('DERI_WEBHOOK_TOKEN') ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

const ok = (o: unknown = { ok: true }, status = 200) =>
	new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

function sameToken(a: string, b: string): boolean {
	if (!a || !b || a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

async function procesar(deriId: string, ts: number | null) {
	const { data: sh } = await admin.from('deri_shipments')
		.select('order_id, last_event_ts').eq('deri_id', deriId).maybeSingle();
	if (!sh) return; // no es nuestro (o todavía no lo guardamos: lo levanta el cron)
	if (ts && sh.last_event_ts && Number(sh.last_event_ts) > ts) return; // aviso viejo

	const r = await fetch(`${DERI_BASE}/orders/${encodeURIComponent(deriId)}`, {
		headers: { 'api-key': DERI_API_KEY, Accept: 'application/json' },
	});
	if (!r.ok) {
		console.error('deri GET order', deriId, r.status, (await r.text()).slice(0, 200));
		return;
	}
	const d = (await r.json())?.data;
	if (!d) return;
	const patch: Record<string, unknown> = {
		tracking_url: d.trackingUrl ?? null,
		status_id: d.status?.id ?? null,
		status_name: d.status?.name ?? null,
		status_at: d.status?.date ?? new Date().toISOString(),
		operator_name: d.company?.name ?? null,
		delivery_start: d.deliveryDate?.start ?? null,
		delivery_end: d.deliveryDate?.end ?? null,
		last_checked_at: new Date().toISOString(),
		updated_at: new Date().toISOString(),
	};
	if (d.status?.id && d.status.id !== 'PENDING') patch.prepared = true;
	if (d.status?.id === 'CANCELLED') patch.state = 'cancelled';
	if (ts) patch.last_event_ts = ts;
	const { error } = await admin.from('deri_shipments').update(patch).eq('order_id', sh.order_id);
	if (error) console.error('deri_shipments update', error.message);
}

Deno.serve(async req => {
	if (req.method !== 'POST') return ok({ ok: false }, 405);
	const t = new URL(req.url).searchParams.get('t') ?? '';
	if (!WEBHOOK_TOKEN || !sameToken(t, WEBHOOK_TOKEN)) return ok({ ok: false }, 401);

	let body: any = null;
	try { body = await req.json(); } catch { return ok({ ok: false, error: 'json' }, 400); }

	const topic = String(body?.topic ?? '');
	const m = String(body?.resource ?? '').match(/^order\/(.+)$/);
	if (!m || !['ORDER_CREATED', 'ORDER_STATUS_CHANGED', 'ORDER_RECOORDINATED'].includes(topic)) {
		return ok({ ok: true, ignored: true }); // topic nuevo o recurso que no usamos
	}
	const ts = Number(body?.ts) || null;

	// Contestamos ya (Deri espera < 5 s) y procesamos en segundo plano.
	const job = procesar(m[1], ts).catch(e => console.error('deri-webhook', e));
	// deno-lint-ignore no-explicit-any
	const rt = (globalThis as any).EdgeRuntime;
	if (rt?.waitUntil) rt.waitUntil(job);
	else await job;
	return ok();
});
