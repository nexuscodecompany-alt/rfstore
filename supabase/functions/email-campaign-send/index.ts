// deno-lint-ignore-file no-explicit-any
// email-campaign-send v1
//
// Campañas de mail a los usuarios registrados (panel /dashboard/mails).
// SÓLO ADMIN: se valida el JWT del que llama y su fila en user_roles.
//
// Acciones (body JSON):
//   { action: 'preview', campaign: {subject, preheader, body, cta_text, cta_url, image_url} }
//        -> { subject, html, text }   no manda nada. Es la vista previa del panel:
//           el HTML sale de ESTA función (fuente única), así lo que se ve en el
//           panel es exactamente lo que llega.
//   { action: 'test', campaign_id, to }
//        -> manda la campaña GUARDADA a una sola dirección, con "[PRUEBA]" en el
//           asunto. No queda en email_campaign_sends (no bloquea el envío real).
//   { action: 'send', campaign_id, expected_count }  (respeta email_campaigns.recipient_emails: null = todos)
//        -> manda a todos. La primera vez congela la lista de destinatarios
//           (email_campaign_prepare) y exige que expected_count sea igual a la
//           cantidad real: el botón del panel dice "Enviar a todos (N)" y N
//           tiene que ser verdad. Después manda por lotes de 100 hasta agotar
//           ~45 s y devuelve { done, remaining, ... }. Si no terminó, el panel
//           la vuelve a llamar ("continuar"); como cada destinatario tiene su
//           fila (unique campaign_id+email) nunca se manda dos veces lo mismo.
//
// Idempotencia ante cortes: cada lote se marca 'sending' con un batch_key ANTES
// de llamar a Resend, y ese batch_key viaja como Idempotency-Key. Si la función
// muere entre que Resend aceptó y que anotamos 'sent', el lote queda colgado; a
// los 2 minutos email_campaign_next_batch lo devuelve con el MISMO batch_key y
// Resend contesta con el resultado guardado en vez de mandar otra vez (Resend
// guarda las claves 24 h).
//
// Cada mail va a UNA sola dirección (nunca To/BCC masivo), con saludo por
// nombre, versión texto, link de baja en el pie y cabeceras List-Unsubscribe +
// List-Unsubscribe-Post (baja en un clic de Gmail/Yahoo, que pega a la edge
// function email-unsubscribe).
//
// Env: RESEND_API_KEY, FROM_EMAIL, SUPABASE_URL, SUPABASE_ANON_KEY,
//      SUPABASE_SERVICE_ROLE_KEY. Opcionales: CAMPAIGN_FROM_NAME (RF Store),
//      CAMPAIGN_REPLY_TO (ventas@rfstore.uy), SITE_URL (https://www.rfstore.uy).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const FROM_EMAIL = Deno.env.get('FROM_EMAIL') ?? 'ventas@send.rfstore.uy';
const FROM_NAME = Deno.env.get('CAMPAIGN_FROM_NAME') ?? 'RF Store';
const REPLY_TO = Deno.env.get('CAMPAIGN_REPLY_TO') ?? 'ventas@rfstore.uy';
const SITE_URL = (Deno.env.get('SITE_URL') || 'https://www.rfstore.uy').replace(/\/$/, '');

/** Lote máximo del endpoint batch de Resend. */
const BATCH_SIZE = 100;
/** Pausa entre llamadas a Resend. El límite por defecto es 2 pedidos/segundo. */
const PAUSE_MS = 700;
/** Tiempo de trabajo por invocación; el resto lo retoma la siguiente llamada. */
const TIME_BUDGET_MS = 45_000;
/** Un lote 'sending' más viejo que esto se considera colgado y se reintenta. */
const STALE_SECONDS = 120;

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

const LOGO_ROW =
	`<tr><td align="center" style="padding:24px 28px 6px;background:#ffffff;"><img src="https://www.rfstore.uy/img/img-docs/logoblancorf.jpg" width="46" height="46" alt="RF Store" style="display:block;border:0;outline:none;text-decoration:none;"></td></tr>`;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function escapeHtml(s: string): string {
	return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
		.replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const isHttpUrl = (u: string | null | undefined) => !!u && /^https?:\/\/[^\s"'<>]+$/i.test(u.trim());
const isEmail = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

interface CampaignContent {
	subject: string;
	preheader?: string | null;
	body: string;
	cta_text?: string | null;
	cta_url?: string | null;
	image_url?: string | null;
}

// ---------------------------------------------------------------------------
// Formato del cuerpo (lo que escribe el admin en el textarea):
//   línea en blanco      -> párrafo nuevo
//   salto de línea       -> <br>
//   **texto**            -> negrita
//   [texto](https://...) -> link
//   párrafo con todas las líneas empezando en "- " -> lista
// Todo se escapa ANTES de aplicar el formato: no se puede inyectar HTML.
// ---------------------------------------------------------------------------
function inlineHtml(raw: string): string {
	let s = escapeHtml(raw);
	s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
	s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
		(_m, t, u) => `<a href="${u}" style="color:#0b5cad;text-decoration:underline;">${t}</a>`);
	return s;
}

function inlineText(raw: string): string {
	return raw
		.replace(/\*\*(.+?)\*\*/g, '$1')
		.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');
}

function blocks(body: string): string[] {
	return body.replace(/\r\n/g, '\n').split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
}

function bodyHtml(body: string): string {
	return blocks(body).map(b => {
		const lines = b.split('\n');
		if (lines.every(l => /^\s*-\s+/.test(l))) {
			const lis = lines.map(l =>
				`<li style="margin:0 0 6px;">${inlineHtml(l.replace(/^\s*-\s+/, ''))}</li>`).join('');
			return `<ul style="margin:0 0 16px;padding-left:22px;font-size:16px;line-height:1.55;color:#222;">${lis}</ul>`;
		}
		return `<p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#222;">${lines.map(inlineHtml).join('<br>')}</p>`;
	}).join('');
}

function bodyText(body: string): string {
	return blocks(body).map(b => b.split('\n').map(l => inlineText(l.replace(/^\s*-\s+/, '• '))).join('\n')).join('\n\n');
}

function render(c: CampaignContent, opts: { firstName: string | null; unsubUrl: string; test?: boolean }) {
	const nombre = (opts.firstName ?? '').trim();
	const saludo = nombre ? `¡Hola ${nombre}!` : '¡Hola!';
	const subject = `${opts.test ? '[PRUEBA] ' : ''}${(c.subject ?? '').trim()}`;
	const pre = (c.preheader ?? '').trim();
	const cta = c.cta_text?.trim() && isHttpUrl(c.cta_url) ? { t: c.cta_text.trim(), u: c.cta_url!.trim() } : null;
	const img = isHttpUrl(c.image_url) ? c.image_url!.trim() : null;

	// El preheader es el texto que Gmail muestra al lado del asunto. Se esconde
	// en el cuerpo y se rellena con espacios invisibles para que el cliente no
	// complete la vista previa con el resto del mail.
	const preHtml = pre
		? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${escapeHtml(pre)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>`
		: '';

	const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head><body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">${preHtml}
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:28px 12px;"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;max-width:600px;width:100%;">
${LOGO_ROW}
${img ? `<tr><td style="padding:14px 28px 0;"><img src="${escapeHtml(img)}" width="544" alt="" style="display:block;width:100%;max-width:544px;height:auto;border:0;border-radius:8px;"></td></tr>` : ''}
<tr><td style="padding:22px 28px 6px;">
<p style="margin:0 0 14px;font-size:17px;line-height:1.5;font-weight:700;color:#111;">${escapeHtml(saludo)}</p>
${bodyHtml(c.body ?? '')}
${cta ? `<table cellpadding="0" cellspacing="0" style="margin:6px 0 20px;"><tr><td style="border-radius:6px;background:#111;"><a href="${escapeHtml(cta.u)}" style="display:inline-block;padding:14px 30px;color:#ffffff;text-decoration:none;font-size:16px;font-weight:700;border-radius:6px;">${escapeHtml(cta.t)}</a></td></tr></table>` : ''}
</td></tr>
<tr><td style="padding:16px 28px 22px;border-top:1px solid #ececec;font-size:12px;line-height:1.6;color:#888;">
RF Store · Montevideo · <a href="${SITE_URL}" style="color:#888;">rfstore.uy</a><br>
Te llega este mail porque tenés una cuenta en RF Store. Si no querés recibir más novedades, <a href="${escapeHtml(opts.unsubUrl)}" style="color:#666;text-decoration:underline;">date de baja acá</a>.
</td></tr>
</table></td></tr></table></body></html>`;

	const text = [
		saludo,
		'',
		bodyText(c.body ?? ''),
		...(cta ? ['', `${cta.t}: ${cta.u}`] : []),
		'',
		'—',
		'RF Store · Montevideo · rfstore.uy',
		'Te llega este mail porque tenés una cuenta en RF Store.',
		`Para no recibir más novedades: ${opts.unsubUrl}`,
	].join('\n');

	return { subject, html, text };
}

/** Link de baja del pie (página del sitio, con botón de confirmar). */
const pageUnsubUrl = (token: string) => `${SITE_URL}/baja/${token}`;
/** URL de baja en un clic (RFC 8058): Gmail/Yahoo le hacen POST directo. */
const oneClickUnsubUrl = (token: string) =>
	`${SUPABASE_URL}/functions/v1/email-unsubscribe?token=${encodeURIComponent(token)}`;

function resendPayload(c: CampaignContent, row: { id: string; email: string; first_name: string | null; unsub_token: string | null }, test = false) {
	const token = row.unsub_token ?? 'prueba';
	const { subject, html, text } = render(c, { firstName: row.first_name, unsubUrl: pageUnsubUrl(token), test });
	return {
		from: `${FROM_NAME} <${FROM_EMAIL}>`,
		to: [row.email],
		reply_to: REPLY_TO,
		subject,
		html,
		text,
		headers: {
			'List-Unsubscribe': `<${oneClickUnsubUrl(token)}>`,
			'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
			// Determinístico (no randomUUID): el reintento de un lote tiene que
			// mandar EXACTAMENTE el mismo payload para que la Idempotency-Key valga.
			'X-Entity-Ref-ID': row.id,
		},
	};
}

async function resendPost(path: string, payload: unknown, idempotencyKey: string) {
	const r = await fetch(`https://api.resend.com${path}`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${RESEND_API_KEY}`,
			'Content-Type': 'application/json',
			'Idempotency-Key': idempotencyKey,
		},
		body: JSON.stringify(payload),
	});
	const t = await r.text();
	let j: any = null;
	try { j = JSON.parse(t); } catch { /* texto plano */ }
	return { status: r.status, ok: r.ok, json: j, raw: t, retryAfter: Number(r.headers.get('retry-after') ?? '0') };
}

async function markSent(id: string, providerId: string | null) {
	await supabaseAdmin.from('email_campaign_sends').update({
		status: 'sent', provider_id: providerId, error: null, sent_at: new Date().toISOString(),
	}).eq('id', id);
}
async function markFailed(id: string, error: string) {
	await supabaseAdmin.from('email_campaign_sends').update({
		status: 'failed', error: error.slice(0, 500),
	}).eq('id', id);
}

const loadCampaign = async (id: string) => {
	const { data, error } = await supabaseAdmin.from('email_campaigns').select('*').eq('id', id).maybeSingle();
	if (error) throw new Error(error.message);
	return data as any;
};

function validateContent(c: CampaignContent): string | null {
	if (!c.subject?.trim()) return 'Falta el asunto';
	if (!c.body?.trim()) return 'Falta el texto del mail';
	if (c.cta_text?.trim() && !isHttpUrl(c.cta_url)) return 'El botón necesita un link que empiece con https://';
	if (c.image_url?.trim() && !isHttpUrl(c.image_url)) return 'La imagen tiene que ser un link https://';
	return null;
}

Deno.serve(async req => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

	const json = (o: unknown, status = 200) =>
		new Response(JSON.stringify(o), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

	try {
		// --- Sólo admin ---
		const authHeader = req.headers.get('Authorization') ?? '';
		const supabaseUser = createClient(SUPABASE_URL, ANON_KEY, {
			global: { headers: { Authorization: authHeader } },
			auth: { persistSession: false, autoRefreshToken: false },
		});
		const { data: userData, error: userErr } = await supabaseUser.auth.getUser();
		if (userErr || !userData?.user) return json({ error: 'no autenticado' }, 401);
		const { data: roleRow } = await supabaseAdmin
			.from('user_roles').select('role')
			.eq('user_id', userData.user.id).eq('role', 'admin').maybeSingle();
		if (!roleRow) return json({ error: 'requiere rol admin' }, 403);

		const body = await req.json().catch(() => ({} as any));
		const action = String(body?.action ?? '');

		// --- Vista previa ---
		if (action === 'preview') {
			const c = (body?.campaign ?? {}) as CampaignContent;
			const out = render(
				{ subject: c.subject ?? '', preheader: c.preheader, body: c.body ?? '', cta_text: c.cta_text, cta_url: c.cta_url, image_url: c.image_url },
				{ firstName: String(body?.first_name ?? 'Juan'), unsubUrl: pageUnsubUrl('prueba') },
			);
			return json({ ok: true, ...out });
		}

		if (!RESEND_API_KEY) return json({ error: 'RESEND_API_KEY no configurada' }, 500);

		const campaignId = String(body?.campaign_id ?? '');
		if (!/^[0-9a-f-]{36}$/i.test(campaignId)) return json({ error: 'campaign_id inválido' }, 400);
		const campaign = await loadCampaign(campaignId);
		if (!campaign) return json({ error: 'Campaña inexistente' }, 404);
		const invalid = validateContent(campaign);
		if (invalid) return json({ error: invalid }, 400);

		// --- Prueba a una dirección ---
		if (action === 'test') {
			const to = String(body?.to ?? '').trim().toLowerCase();
			if (!isEmail(to)) return json({ error: 'Ingresá un mail válido para la prueba' }, 400);
			// Si el destinatario de la prueba es cliente, se usa su nombre: así la
			// prueba se ve igual que lo que le va a llegar.
			const { data: cust } = await supabaseAdmin.from('customers')
				.select('full_name').ilike('email', to).limit(1).maybeSingle();
			const firstName = cust?.full_name ? String(cust.full_name).trim().split(/\s+/)[0] : null;
			const payload = resendPayload(campaign, { id: crypto.randomUUID(), email: to, first_name: firstName, unsub_token: null }, true);
			const r = await resendPost('/emails', payload, `test:${campaignId}:${crypto.randomUUID()}`);
			if (!r.ok) return json({ error: `Resend ${r.status}: ${r.raw.slice(0, 300)}` }, 502);
			await supabaseAdmin.from('email_campaigns')
				.update({ last_test_to: to, last_test_at: new Date().toISOString() }).eq('id', campaignId);
			return json({ ok: true, to, id: r.json?.id ?? null });
		}

		if (action !== 'send') return json({ error: `acción desconocida: ${action}` }, 400);

		// --- Envío a todos ---
		// "Reintentar fallidos": vuelven a la cola los que Resend rechazó. La
		// lista de destinatarios NO se recalcula.
		if (body?.retry_failed === true && campaign.status !== 'draft') {
			const { error: rfErr } = await supabaseAdmin.from('email_campaign_sends')
				.update({ status: 'pending', error: null, batch_key: null })
				.eq('campaign_id', campaignId).eq('status', 'failed');
			if (rfErr) throw new Error(rfErr.message);
			await supabaseAdmin.from('email_campaigns')
				.update({ status: 'sending', last_error: null }).eq('id', campaignId);
			campaign.status = 'sending';
		}

		if (campaign.status === 'sent') return json({ ok: true, done: true, remaining: 0, message: 'La campaña ya se envió' });

		if (campaign.status === 'draft') {
			// El número del botón tiene que coincidir con la lista real. Si la
			// campaña tiene destinatarios elegidos, sólo cuentan esos (y sólo si
			// siguen en la audiencia: con cuenta y sin baja).
			const elegidos: string[] = Array.isArray((campaign as any).recipient_emails)
				? (campaign as any).recipient_emails.map((e: string) => String(e).trim().toLowerCase()).filter(Boolean)
				: [];
			let audQ = supabaseAdmin.from('email_campaign_audience').select('email', { count: 'exact', head: true });
			if (elegidos.length > 0) audQ = audQ.in('email', elegidos);
			const { count, error: cErr } = await audQ;
			if (cErr) throw new Error(cErr.message);
			if (Number(body?.expected_count) !== (count ?? 0)) {
				return json({ error: `La cantidad de destinatarios cambió (ahora son ${count}). Revisá y confirmá de nuevo.`, count }, 409);
			}
			if (!count) return json({ error: 'No hay destinatarios' }, 400);
		}

		const { error: prepErr } = await supabaseAdmin.rpc('email_campaign_prepare', { p_campaign: campaignId });
		if (prepErr) throw new Error(`prepare: ${prepErr.message}`);

		const t0 = Date.now();
		let sentNow = 0;
		let failedNow = 0;
		let stoppedBy: string | null = null;

		while (Date.now() - t0 < TIME_BUDGET_MS) {
			const { data: rows, error: bErr } = await supabaseAdmin.rpc('email_campaign_next_batch', {
				p_campaign: campaignId, p_limit: BATCH_SIZE, p_stale_seconds: STALE_SECONDS,
			});
			if (bErr) throw new Error(`next_batch: ${bErr.message}`);
			const batch = ((rows ?? []) as any[]).sort((a, b) => String(a.email).localeCompare(String(b.email)));
			if (batch.length === 0) break;

			const batchKey = String(batch[0].batch_key);
			const payloads = batch.map(r => resendPayload(campaign, r));
			const r = await resendPost('/emails/batch', payloads, batchKey);

			if (r.ok && Array.isArray(r.json?.data)) {
				// Resend devuelve los ids en el mismo orden del pedido.
				for (let i = 0; i < batch.length; i++) {
					const id = r.json.data[i]?.id ?? null;
					await markSent(batch[i].id, id);
					sentNow++;
				}
			} else if (
				r.status === 429 || r.status === 401 || r.status === 403 || r.status >= 500 ||
				// 409 "concurrent_idempotent_requests": el mismo lote todavía está en
				// curso en Resend. (El otro 409, "invalid_idempotent_request" = misma
				// clave con otro contenido, cae abajo en el envío de a uno.)
				(r.status === 409 && !/invalid_idempotent/i.test(r.raw))
			) {
				// Límite de envío, la misma clave todavía en curso, clave/dominio de
				// Resend mal configurado, o Resend caído: el lote queda 'sending' y
				// se reintenta con la misma clave en la próxima llamada.
				stoppedBy = `Resend ${r.status}: ${r.raw.slice(0, 200)}`;
				if (r.status === 429 && r.retryAfter > 0 && Date.now() - t0 + r.retryAfter * 1000 < TIME_BUDGET_MS) {
					await sleep(r.retryAfter * 1000);
					// Se libera el lote para retomarlo enseguida (misma clave).
					await supabaseAdmin.from('email_campaign_sends')
						.update({ claimed_at: new Date(0).toISOString() })
						.eq('campaign_id', campaignId).eq('batch_key', batchKey).eq('status', 'sending');
					stoppedBy = null;
					continue;
				}
				break;
			} else {
				// Error de validación del lote entero (p. ej. una dirección que
				// Resend no acepta), o un lote retomado que ya no es idéntico al
				// original: se manda de a uno, cada uno con su propia clave
				// (`batchKey:id`), así lo que ya salió de a uno no se repite.
				for (const row of batch) {
					const one = await resendPost('/emails', resendPayload(campaign, row), `${batchKey}:${row.id}`);
					if (one.ok) { await markSent(row.id, one.json?.id ?? null); sentNow++; }
					else if (one.status === 429 || one.status >= 500) {
						stoppedBy = `Resend ${one.status}: ${one.raw.slice(0, 200)}`;
						break;
					} else { await markFailed(row.id, `Resend ${one.status}: ${one.raw}`); failedNow++; }
					await sleep(PAUSE_MS);
				}
				if (stoppedBy) break;
			}
			await sleep(PAUSE_MS);
		}

		const { data: remaining, error: rcErr } = await supabaseAdmin.rpc('email_campaign_refresh_counts', { p_campaign: campaignId });
		if (rcErr) throw new Error(`refresh: ${rcErr.message}`);
		if (stoppedBy) {
			await supabaseAdmin.from('email_campaigns').update({ last_error: stoppedBy }).eq('id', campaignId);
		}
		const fresh = await loadCampaign(campaignId);

		return json({
			ok: true,
			done: Number(remaining) === 0,
			remaining: Number(remaining),
			sent_now: sentNow,
			failed_now: failedNow,
			stopped_by: stoppedBy,
			status: fresh?.status,
			sent_count: fresh?.sent_count,
			failed_count: fresh?.failed_count,
			recipients_count: fresh?.recipients_count,
		});
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		return json({ ok: false, error: msg }, 500);
	}
});
