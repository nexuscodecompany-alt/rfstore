// deno-lint-ignore-file no-explicit-any
// signup-promo-claim v1
//
// Popup "¡Tu primera compra tiene premio!": el visitante deja SOLO su mail (sin
// registrarse) y recibe el cupón de bienvenida. Se lo mostramos en pantalla y
// además se lo mandamos por mail.
//
// Toda la regla vive en la RPC claim_welcome_coupon_by_email (sólo
// service_role): uno por mail (si vuelve a pedir, el mismo código), nada si ese
// mail ya tiene una compra cobrada, validez en horas (signup_promo.valid_hours),
// freno de 5 cupones nuevos por IP por hora. Usarlo exige igual iniciar sesión
// y apply_coupon vuelve a chequear "primera compra" contra la cuenta que compra.
//
// Body: { email, anon_id? }  (anon_id = id del carrito de visitante, rf_cart_anon_id)
// Deploy: --no-verify-jwt (la llama la web sin sesión).
// Env: RESEND_API_KEY, FROM_EMAIL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const FROM_EMAIL = Deno.env.get('FROM_EMAIL') ?? 'ventas@send.rfstore.uy';
const REPLY_TO = 'ventas@rfstore.uy';
const SITE_URL = 'https://www.rfstore.uy';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

const json = (o: unknown, status = 200) =>
	new Response(JSON.stringify(o), {
		status,
		headers: { ...corsHeaders, 'Content-Type': 'application/json' },
	});

const esc = (s: string) =>
	String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MENSAJES: Record<string, string> = {
	invalid_email: 'Revisá el correo: parece que está mal escrito.',
	disabled: 'La promo no está disponible en este momento.',
	already_bought: 'Este beneficio es para la primera compra, y ese correo ya tiene una compra hecha.',
	used: 'Ese correo ya usó su cupón de bienvenida.',
	expired: 'El cupón de ese correo ya venció.',
	internal: 'La promo no está disponible para este correo.',
	rate_limited: 'Demasiados intentos. Probá de nuevo en un rato.',
};

const METODO: Record<string, string> = {
	transfer: 'transferencia bancaria',
	deposit: 'depósito en redes de cobranza',
	mercadopago: 'MercadoPago',
	placetopay: 'tarjeta',
};

function renderMail(c: any) {
	const vence = new Date(c.expires_at).toLocaleString('es-UY', {
		timeZone: 'America/Montevideo',
		day: 'numeric',
		month: 'long',
		hour: '2-digit',
		minute: '2-digit',
	});
	const cond: string[] = [];
	if (c.min_order_usd) cond.push(`Compras desde USD ${Number(c.min_order_usd)}`);
	if (c.max_discount_usd) cond.push(`descuento máximo USD ${Number(c.max_discount_usd)}`);
	const metodos: string[] = Array.isArray(c.payment_methods) ? c.payment_methods : [];
	if (metodos.length > 0 && metodos.length < 4) cond.push(`sólo pagando por ${metodos.map(m => METODO[m] ?? m).join(' o ')}`);
	cond.push('no acumulable con otras promociones');
	const condTxt = cond.join(' · ') + '.';

	// Asunto transaccional (lo pidió la persona recién): mejor entregabilidad.
	const subject = `Tu código de ${Number(c.percent)}% OFF en RF Store`;
	const html = `<!doctype html><html lang="es"><body style="margin:0;padding:0;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">
	<table width="100%" cellpadding="0" cellspacing="0" style="padding:28px 16px;"><tr><td align="center">
		<table width="460" cellpadding="0" cellspacing="0" style="max-width:460px;text-align:left;">
			<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:14px;">¡Hola! Acá tenés el código que pediste para tu primera compra en RF Store:</td></tr>
			<tr><td style="padding:6px 0 16px;">
				<div style="display:inline-block;border:2px dashed #111;border-radius:8px;padding:14px 22px;font-family:Menlo,Consolas,monospace;font-size:22px;font-weight:700;letter-spacing:1px;">${esc(c.code)}</div>
			</td></tr>
			<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:6px;"><b>${Number(c.percent)}% de descuento</b>. Vale hasta el <b>${esc(vence)}</b> (hora de Uruguay).</td></tr>
			<tr><td style="font-size:14px;line-height:1.55;color:#555;padding-bottom:20px;">${esc(condTxt)} Lo pegás en el checkout, en "Cupón de descuento".</td></tr>
			<tr><td style="padding-bottom:22px;">
				<a href="${SITE_URL}/tienda" style="display:inline-block;background:#111;color:#ffffff;text-decoration:none;padding:14px 30px;border-radius:6px;font-size:16px;font-weight:700;">Ir a la tienda</a>
			</td></tr>
			<tr><td style="font-size:12px;line-height:1.55;color:#999;border-top:1px solid #ececec;padding-top:12px;">
				RF Store · Montevideo · Recibiste este mail porque pediste el descuento en rfstore.uy. Si no fuiste vos, ignoralo.
			</td></tr>
		</table>
	</td></tr></table></body></html>`;
	const text = [
		'¡Hola! Acá tenés el código que pediste para tu primera compra en RF Store:',
		'',
		c.code,
		'',
		`${Number(c.percent)}% de descuento. Vale hasta el ${vence} (hora de Uruguay).`,
		`${condTxt} Lo pegás en el checkout, en "Cupón de descuento".`,
		'',
		`${SITE_URL}/tienda`,
		'',
		'RF Store · Montevideo · Recibiste este mail porque pediste el descuento en rfstore.uy. Si no fuiste vos, ignoralo.',
	].join('\n');
	return { subject, html, text };
}

async function enviar(to: string, c: any): Promise<string | null> {
	if (!RESEND_API_KEY) return 'RESEND_API_KEY no configurada';
	const { subject, html, text } = renderMail(c);
	try {
		const r = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({
				from: `RF Store <${FROM_EMAIL}>`,
				to: [to],
				subject,
				html,
				text,
				reply_to: REPLY_TO,
			}),
		});
		if (!r.ok) return `resend ${r.status}: ${(await r.text()).slice(0, 200)}`;
		return null;
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	}
}

Deno.serve(async req => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
	if (req.method !== 'POST') return json({ ok: false, error: 'Método no permitido' }, 405);

	let email = '';
	let anonId: string | null = null;
	try {
		const body = await req.json();
		email = String(body?.email ?? '').trim().toLowerCase();
		const a = String(body?.anon_id ?? '').trim();
		anonId = /^[0-9a-fA-F-]{36}$/.test(a) ? a : null;
	} catch {
		return json({ ok: false, error: 'Pedido inválido' }, 400);
	}

	const ip =
		req.headers.get('cf-connecting-ip') ??
		req.headers.get('x-real-ip') ??
		req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
		null;

	const { data, error } = await admin.rpc('claim_welcome_coupon_by_email', { p_email: email, p_ip: ip });
	if (error) {
		console.error('claim_welcome_coupon_by_email', error.message);
		return json({ ok: false, error: 'No pudimos generar tu cupón. Probá de nuevo.' }, 500);
	}
	const res = data as any;
	if (!res?.ok) {
		return json({ ok: false, reason: res?.reason, error: MENSAJES[res?.reason] ?? 'No pudimos generar tu cupón.' });
	}

	// Asocia el mail al carrito de este visitante (y a los que arme después):
	// así le llega el aviso de carrito abandonado aunque no tenga cuenta.
	if (anonId) {
		const { error: linkErr } = await admin.rpc('link_visitor_email', { p_anon_id: anonId, p_email: email });
		if (linkErr) console.error('link_visitor_email', linkErr.message);
	}

	// Mail sólo la primera vez: si vuelve a pedir, ya lo tiene en pantalla.
	let mailed = false;
	if (!res.existing) {
		const err = await enviar(email, res);
		if (err) console.error('mail bienvenida', err);
		mailed = !err;
	}

	return json({
		ok: true,
		existing: !!res.existing,
		mailed,
		code: res.code,
		percent: Number(res.percent) || 0,
		expires_at: res.expires_at ?? null,
		payment_methods: res.payment_methods ?? null,
		min_order_usd: res.min_order_usd != null ? Number(res.min_order_usd) : null,
		max_discount_usd: res.max_discount_usd != null ? Number(res.max_discount_usd) : null,
	});
});
