// deno-lint-ignore-file no-explicit-any
// review-request v1
//
// A los N días (reviews_config.days_after, default 10) de una compra cobrada,
// le escribe al cliente para que deje su reseña (estrellas + comentario, y si
// quiere fotos o un video). El link lleva a https://www.rfstore.uy/resena/<token>
// y se completa SIN loguearse (lo valida la edge review-submit).
//
// Candados:
//   - reviews_config.enabled = false -> no hace nada (el tick del cron ni
//     siquiera despierta esta función).
//   - reviews_config.start_from      -> sólo órdenes cobradas desde esa fecha.
//     Sin fecha no se manda NADA: así el primer disparo no le escribe a todo el
//     histórico. El panel la fija en "ahora" al encender.
//   - UNIQUE(order_id) en review_requests: nunca dos mails por la misma compra.
//     La fila se reserva ANTES de mandar; si dos corridas se pisan, la segunda
//     choca con el unique y no manda.
//
// Quién la llama:
//   - el cron (review_request_tick, JWT service_role de Vault)
//   - un admin desde /dashboard/resenas (vista previa, prueba en seco o "correr
//     ahora"). Cualquier otro -> 403.
//
// Body opcional:
//   { dry_run: true }        -> calcula candidatos y NO manda ni escribe nada
//   { force: true }          -> corre aunque enabled=false (sólo admin/servicio)
//   { preview: true, to }    -> manda un mail de EJEMPLO a `to`, sin tocar datos
//   { order_id, resend? }    -> (admin) pide la reseña de ESA compra ya (resend: reenvía el mismo link)
//
// Env: RESEND_API_KEY, FROM_EMAIL, SITE_URL, REVIEWS_REPLY_TO (opcional),
//      SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
// Deploy: verify_jwt = true (la llaman el cron con JWT service_role y el admin
// con su sesión; la función además verifica el rol adentro).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const FROM_EMAIL = Deno.env.get('FROM_EMAIL') ?? 'ventas@send.rfstore.uy';
const FROM_NAME = 'RF Store';
// Una casilla que alguien lee: si el cliente contesta, que le respondan.
const REPLY_TO = Deno.env.get('REVIEWS_REPLY_TO') ?? 'ventas@rfstore.uy';
// Siempre con www: es el dominio canónico del sitio.
const SITE_URL = 'https://www.rfstore.uy';
const LINK_VALID_DAYS = 60;
const CRON_SECRET = Deno.env.get('REVIEW_CRON_SECRET') ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

interface Config {
	enabled: boolean;
	days_after: number;
	start_from: string | null;
	max_age_days: number;
	max_per_run: number;
	dedupe_days: number;
	exclude_emails: string[];
	reward_enabled?: boolean;
	reward_percent?: number;
}

const DEFAULTS: Config = {
	enabled: false,
	days_after: 10,
	start_from: null,
	max_age_days: 60,
	max_per_run: 50,
	dedupe_days: 30,
	exclude_emails: [],
};

const json = (o: unknown, status = 200) =>
	new Response(JSON.stringify(o, null, 1), {
		status,
		headers: { ...corsHeaders, 'Content-Type': 'application/json' },
	});

function escapeHtml(s: string): string {
	return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
		.replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function jwtRole(authHeader: string): string | null {
	try {
		const m = authHeader.match(/^Bearer\s+(.+)$/i);
		if (!m) return null;
		const parts = m[1].split('.');
		if (parts.length !== 3) return null;
		const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
		return typeof payload.role === 'string' ? payload.role : null;
	} catch {
		return null;
	}
}

/** service_role (cron) o un usuario admin. verify_jwt=true ya validó la firma. */
async function authorize(req: Request): Promise<'service' | 'admin' | null> {
	const auth = req.headers.get('Authorization') ?? '';
	if (jwtRole(auth) === 'service_role') return 'service';
	// El cron (review_request_tick) manda la anon key + este secreto propio
	// (Vault 'review_cron_secret' = REVIEW_CRON_SECRET). Sin esto daba 403 siempre.
	const cron = req.headers.get('x-cron-secret') ?? '';
	if (CRON_SECRET && cron.length === CRON_SECRET.length && cron === CRON_SECRET) return 'service';
	if (!ANON) return null;
	const asUser = createClient(SUPABASE_URL, ANON, {
		global: { headers: { Authorization: auth } },
		auth: { persistSession: false },
	});
	const { data: u } = await asUser.auth.getUser();
	if (!u?.user) return null;
	const { data: role } = await admin.from('user_roles').select('role')
		.eq('user_id', u.user.id).eq('role', 'admin').maybeSingle();
	return role ? 'admin' : null;
}

/** % del premio si a este cliente todavía le toca (primera reseña), si no null. */
async function premioPara(cfg: Config, customerId: string | null, email: string): Promise<number | null> {
	if (cfg.reward_enabled !== true) return null;
	const { data } = await admin.rpc('has_review_coupon', { p_customer_id: customerId, p_email: email });
	return data === true ? null : Number(cfg.reward_percent) || 5;
}

async function getConfig(): Promise<Config> {
	const { data } = await admin.from('app_settings').select('value')
		.eq('key', 'reviews_config').maybeSingle();
	return { ...DEFAULTS, ...((data?.value ?? {}) as Partial<Config>) };
}

function primerNombre(full: string | null | undefined): string {
	const n = String(full ?? '').trim().split(/\s+/)[0] ?? '';
	if (!n) return '';
	return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
}

/** Nombres de los productos de la orden (sin los extras del checkout). */
async function productosDeOrden(orderId: number): Promise<string[]> {
	const { data } = await admin.from('order_items')
		.select('quantity, is_extra, variants(products(name))')
		.eq('order_id', orderId);
	const nombres: string[] = [];
	for (const it of (data ?? []) as any[]) {
		if (it.is_extra) continue;
		const name = it.variants?.products?.name;
		if (name && !nombres.includes(name)) nombres.push(name);
	}
	return nombres;
}

function renderMail(opts: { nombre: string; productos: string[]; link: string; premio?: number | null }) {
	const { nombre, productos, link, premio } = opts;
	const principal = productos[0] ?? '';
	const corto = principal.length > 48 ? principal.slice(0, 48).trim() + '…' : principal;

	// ENTREGABILIDAD (lo aprendido con carritos abandonados): el asunto habla de
	// un HECHO de la compra del cliente, no anuncia nada que "damos". La primera
	// línea del cuerpo (vista previa de Gmail) también es transaccional. Sin
	// logo ni grilla de imágenes, con versión en texto plano y reply_to.
	const subject = corto ? `¿Qué tal tu ${corto}?` : '¿Qué tal tu compra en RF Store?';

	const saludo = nombre ? `Hola ${escapeHtml(nombre)},` : 'Hola,';
	const queCompro = productos.length > 1
		? `tu compra de ${escapeHtml(corto)} y ${productos.length - 1} producto${productos.length - 1 > 1 ? 's' : ''} más`
		: corto
		? `tu ${escapeHtml(corto)}`
		: 'tu compra';
	const linea1 = `Ya pasaron unos días desde que recibiste ${queCompro}. ¿Cómo te está funcionando?`;
	const linea2 = 'Nos ayudaría mucho que nos cuentes tu experiencia: con las estrellas alcanza, y si querés podés sumar un comentario, fotos o un video corto. Te lleva un minuto.';
	const linea3 = 'Tu opinión ayuda a otros clientes a elegir y a nosotros a mejorar.';
	// Premio por la primera reseña (se emite al enviarla, en review-submit).
	const lineaPremio = premio ? `Y como agradecimiento, apenas la envíes te regalamos un ${premio}% de descuento para tu próxima compra.` : '';

	const html = `<!doctype html><html lang="es"><body style="margin:0;padding:0;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">
	<table width="100%" cellpadding="0" cellspacing="0" style="padding:28px 16px;"><tr><td align="center">
		<table width="460" cellpadding="0" cellspacing="0" style="max-width:460px;text-align:left;">
			<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:14px;">${saludo}</td></tr>
			<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:14px;">${linea1}</td></tr>
			<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:20px;">${linea2}</td></tr>
			${lineaPremio ? `<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:20px;"><b>${lineaPremio}</b></td></tr>` : ''}
			<tr><td style="padding-bottom:14px;">
				<a href="${escapeHtml(link)}" style="display:inline-block;background:#111;color:#ffffff;text-decoration:none;padding:14px 30px;border-radius:6px;font-size:16px;font-weight:700;">Dejar mi reseña</a>
			</td></tr>
			<tr><td style="font-size:13px;line-height:1.5;color:#777;padding-bottom:16px;">
				<a href="${escapeHtml(link)}" style="color:#0b5cad;word-break:break-all;">${escapeHtml(link)}</a>
			</td></tr>
			<tr><td style="font-size:15px;line-height:1.55;color:#444;padding-bottom:18px;">${linea3} ¡Gracias!</td></tr>
			<tr><td style="font-size:12px;line-height:1.55;color:#999;border-top:1px solid #ececec;padding-top:12px;">
				RF Store · Montevideo · Si tuviste algún problema con tu pedido, respondé este mail y lo resolvemos.
			</td></tr>
		</table>
	</td></tr></table></body></html>`;

	const text = [
		nombre ? `Hola ${nombre},` : 'Hola,',
		'',
		linea1.replace(/&[a-z#0-9]+;/g, ''),
		'',
		linea2,
		'',
		...(lineaPremio ? [lineaPremio, ''] : []),
		'Dejá tu reseña acá:',
		link,
		'',
		`${linea3} ¡Gracias!`,
		'',
		'RF Store · Montevideo · Si tuviste algún problema con tu pedido, respondé este mail y lo resolvemos.',
	].join('\n');

	return { subject, html, text };
}

async function enviarResend(to: string, subject: string, html: string, text: string): Promise<{ id?: string; error?: string }> {
	if (!RESEND_API_KEY) return { error: 'RESEND_API_KEY no configurada' };
	try {
		const r = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({
				from: `${FROM_NAME} <${FROM_EMAIL}>`,
				to: [to],
				subject,
				html,
				text,
				reply_to: REPLY_TO,
				headers: { 'X-Entity-Ref-ID': crypto.randomUUID() },
			}),
		});
		const t = await r.text();
		if (!r.ok) return { error: `resend ${r.status}: ${t.slice(0, 200)}` };
		try { return { id: JSON.parse(t).id }; } catch { return {}; }
	} catch (e) {
		return { error: e instanceof Error ? e.message : String(e) };
	}
}

Deno.serve(async req => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

	const quien = await authorize(req);
	if (!quien) return json({ ok: false, error: 'No autorizado' }, 403);

	const body = await req.json().catch(() => ({} as any));
	const dryRun = body?.dry_run === true;
	const force = body?.force === true;

	try {
		const cfg = await getConfig();

		// --- VISTA PREVIA: un mail de ejemplo, sin tocar datos ---
		if (body?.preview === true) {
			const destino = String(body?.to ?? '').trim().toLowerCase();
			if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(destino)) {
				return json({ ok: false, error: 'Falta un destino válido en "to"' }, 400);
			}
			const { subject, html, text } = renderMail({
				nombre: 'Facundo',
				productos: ['Notebook Lenovo IdeaPad 15,6" i5 16GB', 'Mouse Genius NX-7000SE'],
				link: `${SITE_URL}/resena/ejemplo`,
				premio: cfg.reward_enabled ? Number(cfg.reward_percent) || 5 : null,
			});
			const envio = await enviarResend(destino, subject, html, text);
			return json({ ok: !envio.error, preview: true, to: destino, subject, error: envio.error });
		}

		// --- A MANO: el admin le pide la reseña a una compra puntual ---
		// No espera los N días ni mira start_from/dedupe. Sigue siendo una por
		// compra: si ya se mandó, sólo con resend=true (mismo link).
		if (body?.order_id != null) {
			if (quien !== 'admin') return json({ ok: false, error: 'Sólo admin' }, 403);
			const orderId = Number(body.order_id);
			if (!Number.isInteger(orderId) || orderId <= 0) return json({ ok: false, error: 'order_id inválido' }, 400);
			const { data: o } = await admin.from('orders')
				.select('id, payment_status, customer_id, customers(full_name, email)')
				.eq('id', orderId).maybeSingle();
			if (!o) return json({ ok: false, error: 'Pedido no encontrado' }, 404);
			if ((o as any).payment_status !== 'paid') return json({ ok: false, error: 'El pedido no está pagado' }, 400);
			const cust = Array.isArray((o as any).customers) ? (o as any).customers[0] : (o as any).customers;
			const email = String(cust?.email ?? '').trim().toLowerCase();
			if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ ok: false, error: 'El cliente no tiene un mail válido' }, 400);

			const { data: prev } = await admin.from('review_requests')
				.select('id, token, status, sent_at').eq('order_id', orderId).maybeSingle();
			if (prev?.status === 'sent' && body?.resend !== true) {
				return json({ ok: false, already: true, sent_at: prev.sent_at, error: 'A este pedido ya se le pidió la reseña' }, 409);
			}
			let reqId: string; let token: string;
			if (prev?.status === 'sent') {
				reqId = prev.id; token = prev.token;
			} else {
				if (prev) await admin.from('review_requests').delete().eq('id', prev.id); // failed / skipped / pending
				const { data: reserva, error: resErr } = await admin.from('review_requests').insert({
					order_id: orderId, customer_id: (o as any).customer_id, email, status: 'pending', attempts: 1,
				}).select('id, token').single();
				if (resErr || !reserva) return json({ ok: false, error: `reserva: ${resErr?.message ?? 'sin fila'}` }, 500);
				reqId = reserva.id; token = reserva.token;
			}
			const productos = await productosDeOrden(orderId);
			const premio = await premioPara(cfg, (o as any).customer_id ?? null, email);
			const { subject, html, text } = renderMail({ nombre: primerNombre(cust?.full_name), productos, link: `${SITE_URL}/resena/${token}`, premio });
			const envio = await enviarResend(email, subject, html, text);
			const ahora = new Date();
			await admin.from('review_requests').update(envio.error
				? { status: prev?.status === 'sent' ? 'sent' : 'failed', error: envio.error }
				: {
					status: 'sent', skip_reason: null, resend_id: envio.id ?? null, sent_at: ahora.toISOString(),
					expires_at: new Date(ahora.getTime() + LINK_VALID_DAYS * 86_400_000).toISOString(), error: null,
				}).eq('id', reqId);
			return json({ ok: !envio.error, order_id: orderId, email, resent: prev?.status === 'sent', error: envio.error });
		}

		if (!cfg.enabled && !force) return json({ ok: true, skipped: 'reseñas apagadas' });
		if (!cfg.start_from) {
			return json({ ok: true, skipped: 'falta start_from (fecha de corte): no se manda nada al histórico' });
		}

		const { data: candidatos, error: candErr } = await admin.rpc('review_request_candidates', {
			p_days: cfg.days_after,
			p_start_from: cfg.start_from,
			p_max_age_days: cfg.max_age_days,
			p_dedupe_days: cfg.dedupe_days,
			p_limit: cfg.max_per_run,
		});
		if (candErr) throw new Error(`candidatos: ${candErr.message}`);

		const excluidos = (cfg.exclude_emails ?? []).map(e => String(e).trim().toLowerCase());
		const resultados: any[] = [];
		// Dentro de una misma corrida tampoco se le escribe dos veces al mismo mail.
		const yaEnEstaCorrida = new Set<string>();

		for (const c of (candidatos ?? []) as any[]) {
			const email = String(c.email ?? '').trim().toLowerCase();
			const repetido = c.recent_request === true || yaEnEstaCorrida.has(email);
			const excluido = excluidos.includes(email);

			if (dryRun) {
				resultados.push({
					order_id: c.order_id, email, paid_at: c.paid_at, channel: c.channel,
					would_send: !repetido && !excluido,
					skip: repetido ? 'ya recibió un pedido de reseña hace poco' : excluido ? 'mail excluido' : undefined,
				});
				if (!repetido && !excluido) yaEnEstaCorrida.add(email);
				continue;
			}

			if (repetido || excluido) {
				// Se deja registrado como 'skipped' para que no vuelva a aparecer.
				await admin.from('review_requests').insert({
					order_id: c.order_id, customer_id: c.customer_id, email,
					status: 'skipped',
					skip_reason: repetido ? 'dedupe' : 'excluded',
				});
				resultados.push({ order_id: c.order_id, skip: repetido ? 'dedupe' : 'excluded' });
				continue;
			}

			// Reserva ANTES de mandar (UNIQUE order_id).
			const { data: reserva, error: resErr } = await admin.from('review_requests').insert({
				order_id: c.order_id, customer_id: c.customer_id, email,
				status: 'pending', attempts: 1,
			}).select('id, token').single();
			if (resErr || !reserva) {
				resultados.push({ order_id: c.order_id, skip: `reserva: ${resErr?.message ?? 'sin fila'}` });
				continue;
			}

			const productos = await productosDeOrden(Number(c.order_id));
			const link = `${SITE_URL}/resena/${reserva.token}`;
			const premio = await premioPara(cfg, c.customer_id ?? null, email);
			const { subject, html, text } = renderMail({
				nombre: primerNombre(c.full_name),
				productos,
				link,
				premio,
			});
			const envio = await enviarResend(email, subject, html, text);
			const ahora = new Date();

			await admin.from('review_requests').update(envio.error
				? { status: 'failed', error: envio.error }
				: {
					status: 'sent',
					resend_id: envio.id ?? null,
					sent_at: ahora.toISOString(),
					expires_at: new Date(ahora.getTime() + LINK_VALID_DAYS * 86_400_000).toISOString(),
					error: null,
				}).eq('id', reserva.id);

			yaEnEstaCorrida.add(email);
			resultados.push({ order_id: c.order_id, email, ok: !envio.error, error: envio.error });
		}

		return json({
			ok: true,
			dry_run: dryRun,
			by: quien,
			config: { enabled: cfg.enabled, days_after: cfg.days_after, start_from: cfg.start_from },
			evaluados: (candidatos ?? []).length,
			enviados: resultados.filter(r => r.ok).length,
			resultados,
		});
	} catch (e) {
		return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
	}
});
