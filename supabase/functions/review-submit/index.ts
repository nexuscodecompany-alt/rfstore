// deno-lint-ignore-file no-explicit-any
// review-submit v1
//
// El lado PÚBLICO de las reseñas: lo que usa la página /resena/:token. El
// cliente no está logueado; lo único que lo identifica es el token del mail,
// que se valida acá con service_role (la tabla review_requests no es legible
// por anon).
//
// Acciones (POST JSON):
//   { action: 'get', token }
//       -> { ok, state: 'open' | 'used' | 'expired' | 'invalid', first_name,
//            products: [{ id, name, image }] }
//   { action: 'upload_urls', token, files: [{ type, size }] }
//       -> { ok, uploads: [{ path, token, signed_url, kind }] }
//          URLs firmadas de subida al bucket 'reviews'. Sin esto anon no puede
//          subir nada (el bucket no tiene política de INSERT).
//   { action: 'submit', token, rating, comment?, product_id?, media?: [{ path, type }] }
//       -> { ok }  La reseña entra 'pending': no se ve en la web hasta que el
//          admin la aprueba.
//
// Reglas de media: fotos jpg/png/webp hasta 8 MB (máx. 5) O un video
// mp4/mov/webm hasta 50 MB. No las dos cosas.
//
// Deploy: verify_jwt = true funciona porque la web manda la anon key (JWT
// legacy) como Bearer. Si algún día se pasa a las publishable keys nuevas
// (sb_publishable_...), hay que deployarla con --no-verify-jwt: la seguridad
// de esta función es el token, no el JWT.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BUCKET = 'reviews';

const IMAGE_TYPES: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp',
};
const VIDEO_TYPES: Record<string, string> = {
	'video/mp4': 'mp4',
	'video/quicktime': 'mov',
	'video/webm': 'webm',
};
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_IMAGES = 5;
const MAX_VIDEOS = 1;
/** URLs firmadas que se pueden pedir por token (reintentos incluidos). */
const MAX_UPLOAD_URLS = 20;
const MAX_COMMENT = 2000;

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

const json = (o: unknown, status = 200) =>
	new Response(JSON.stringify(o), {
		status,
		headers: { ...corsHeaders, 'Content-Type': 'application/json' },
	});

/** "Juan Pérez" -> "Juan P." ; nunca el apellido completo. */
function nombreVisible(full: string | null | undefined): string {
	const partes = String(full ?? '').trim().split(/\s+/).filter(Boolean);
	if (partes.length === 0) return 'Cliente de RF Store';
	const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
	const nombre = cap(partes[0]);
	return partes.length > 1 ? `${nombre} ${partes[1].charAt(0).toUpperCase()}.` : nombre;
}

type Estado = 'open' | 'used' | 'expired' | 'invalid';

async function cargarPedido(token: unknown): Promise<{ estado: Estado; req?: any }> {
	const t = String(token ?? '').trim();
	// Formato del token: 64 hex. Cualquier otra cosa ni se consulta.
	if (!/^[a-f0-9]{32,128}$/i.test(t)) return { estado: 'invalid' };

	const { data: req } = await admin.from('review_requests')
		.select('id, order_id, customer_id, status, expires_at, submitted_at, opened_at')
		.eq('token', t).maybeSingle();
	// Sólo cuenta un pedido cuyo mail SALIÓ.
	if (!req || req.status !== 'sent') return { estado: 'invalid' };

	const { data: ya } = await admin.from('reviews').select('id').eq('order_id', req.order_id).maybeSingle();
	if (ya || req.submitted_at) return { estado: 'used', req };
	if (req.expires_at && new Date(req.expires_at).getTime() < Date.now()) return { estado: 'expired', req };
	return { estado: 'open', req };
}

async function productosDeOrden(orderId: number) {
	const { data } = await admin.from('order_items')
		.select('is_extra, variants(products(id, name, images))')
		.eq('order_id', orderId);
	const out: { id: string; name: string; image: string | null }[] = [];
	for (const it of (data ?? []) as any[]) {
		if (it.is_extra) continue;
		const p = it.variants?.products;
		if (!p?.id || out.some(x => x.id === p.id)) continue;
		out.push({ id: p.id, name: p.name, image: Array.isArray(p.images) ? p.images[0] ?? null : null });
	}
	return out;
}

Deno.serve(async req => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
	if (req.method !== 'POST') return json({ ok: false, error: 'Método no permitido' }, 405);

	const body = await req.json().catch(() => ({} as any));
	const action = String(body?.action ?? '');

	try {
		const { estado, req: pedido } = await cargarPedido(body?.token);

		// ------------------------------------------------------------------ get
		if (action === 'get') {
			if (estado === 'invalid') return json({ ok: true, state: 'invalid' });
			const { data: cliente } = pedido.customer_id
				? await admin.from('customers').select('full_name').eq('id', pedido.customer_id).maybeSingle()
				: { data: null };
			const firstName = String(cliente?.full_name ?? '').trim().split(/\s+/)[0] ?? '';
			if (estado !== 'open') return json({ ok: true, state: estado, first_name: firstName });

			if (!pedido.opened_at) {
				await admin.from('review_requests').update({ opened_at: new Date().toISOString() }).eq('id', pedido.id);
			}
			return json({
				ok: true,
				state: 'open',
				first_name: firstName,
				products: await productosDeOrden(Number(pedido.order_id)),
			});
		}

		if (estado !== 'open') {
			const msg = estado === 'used'
				? 'Ya recibimos tu reseña de esta compra. ¡Gracias!'
				: estado === 'expired'
				? 'Este enlace ya venció.'
				: 'El enlace no es válido.';
			return json({ ok: false, state: estado, error: msg }, 400);
		}

		// ---------------------------------------------------------- upload_urls
		if (action === 'upload_urls') {
			const files = Array.isArray(body?.files) ? body.files : [];
			if (files.length === 0) return json({ ok: false, error: 'No hay archivos' }, 400);

			const imgs = files.filter((f: any) => IMAGE_TYPES[f?.type]);
			const vids = files.filter((f: any) => VIDEO_TYPES[f?.type]);
			if (imgs.length + vids.length !== files.length) {
				return json({ ok: false, error: 'Formato no permitido. Fotos: JPG, PNG o WEBP. Video: MP4, MOV o WEBM.' }, 400);
			}
			if (imgs.length > 0 && vids.length > 0) {
				return json({ ok: false, error: 'Podés subir fotos o un video, no las dos cosas.' }, 400);
			}
			if (imgs.length > MAX_IMAGES) return json({ ok: false, error: `Máximo ${MAX_IMAGES} fotos.` }, 400);
			if (vids.length > MAX_VIDEOS) return json({ ok: false, error: 'Máximo un video.' }, 400);
			for (const f of files) {
				const size = Number(f?.size) || 0;
				const esVideo = !!VIDEO_TYPES[f.type];
				if (size <= 0) return json({ ok: false, error: 'Archivo vacío.' }, 400);
				if (!esVideo && size > MAX_IMAGE_BYTES) return json({ ok: false, error: 'Cada foto puede pesar hasta 8 MB.' }, 400);
				if (esVideo && size > MAX_VIDEO_BYTES) return json({ ok: false, error: 'El video puede pesar hasta 50 MB.' }, 400);
			}

			// Tope anti-abuso: cuántas URLs se emitieron para este token en total.
			const usadas = await admin.from('review_requests').select('upload_count').eq('id', pedido.id).single();
			const ya = Number(usadas.data?.upload_count ?? 0);
			if (ya + files.length > MAX_UPLOAD_URLS) {
				return json({ ok: false, error: 'Llegaste al máximo de archivos para esta reseña.' }, 429);
			}
			await admin.from('review_requests').update({ upload_count: ya + files.length }).eq('id', pedido.id);

			const uploads: any[] = [];
			for (const f of files) {
				const esVideo = !!VIDEO_TYPES[f.type];
				const ext = esVideo ? VIDEO_TYPES[f.type] : IMAGE_TYPES[f.type];
				// Carpeta por id del pedido (NO por token: las rutas del bucket son públicas).
				const path = `r/${pedido.id}/${crypto.randomUUID()}.${ext}`;
				const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
				if (error || !data) return json({ ok: false, error: `No se pudo preparar la subida: ${error?.message}` }, 500);
				uploads.push({ path, token: data.token, signed_url: data.signedUrl, kind: esVideo ? 'video' : 'image' });
			}
			return json({ ok: true, uploads });
		}

		// --------------------------------------------------------------- submit
		if (action === 'submit') {
			const rating = Number(body?.rating);
			if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
				return json({ ok: false, error: 'Elegí de 1 a 5 estrellas.' }, 400);
			}
			const comment = String(body?.comment ?? '').trim().slice(0, MAX_COMMENT) || null;

			// Producto: opcional, pero si viene tiene que ser de ESTA orden.
			const productos = await productosDeOrden(Number(pedido.order_id));
			let productId: string | null = body?.product_id ? String(body.product_id) : null;
			if (productId && !productos.some(p => p.id === productId)) productId = null;
			if (!productId && productos.length === 1) productId = productos[0].id;

			// Media: sólo rutas de la carpeta de este pedido, y que existan de verdad.
			const carpeta = `r/${pedido.id}`;
			const pedidas: { path: string }[] = Array.isArray(body?.media) ? body.media : [];
			const { data: subidos } = await admin.storage.from(BUCKET).list(carpeta, { limit: 100 });
			const enBucket = new Map((subidos ?? []).map((o: any) => [`${carpeta}/${o.name}`, o]));

			const media: { path: string; type: 'image' | 'video' }[] = [];
			for (const m of pedidas) {
				const path = String(m?.path ?? '');
				if (!path.startsWith(`${carpeta}/`) || media.some(x => x.path === path)) continue;
				const obj: any = enBucket.get(path);
				if (!obj) continue;
				const mime = String(obj.metadata?.mimetype ?? '');
				const size = Number(obj.metadata?.size ?? 0);
				if (IMAGE_TYPES[mime] && size <= MAX_IMAGE_BYTES) media.push({ path, type: 'image' });
				else if (VIDEO_TYPES[mime] && size <= MAX_VIDEO_BYTES) media.push({ path, type: 'video' });
			}
			const nImg = media.filter(m => m.type === 'image').length;
			const nVid = media.filter(m => m.type === 'video').length;
			if (nImg > 0 && nVid > 0) return json({ ok: false, error: 'Podés subir fotos o un video, no las dos cosas.' }, 400);
			if (nImg > MAX_IMAGES || nVid > MAX_VIDEOS) return json({ ok: false, error: 'Demasiados archivos.' }, 400);

			const { data: cliente } = pedido.customer_id
				? await admin.from('customers').select('full_name').eq('id', pedido.customer_id).maybeSingle()
				: { data: null };

			const { error: insErr } = await admin.from('reviews').insert({
				order_id: pedido.order_id,
				request_id: pedido.id,
				customer_id: pedido.customer_id,
				product_id: productId,
				rating,
				comment,
				author_name: nombreVisible(cliente?.full_name),
				media,
				status: 'pending',
			});
			if (insErr) {
				// 23505 = ya había una reseña para esta orden (doble clic / dos pestañas).
				if ((insErr as any).code === '23505') {
					return json({ ok: false, state: 'used', error: 'Ya recibimos tu reseña de esta compra. ¡Gracias!' }, 400);
				}
				throw new Error(insErr.message);
			}
			await admin.from('review_requests').update({ submitted_at: new Date().toISOString() }).eq('id', pedido.id);

			// Limpieza: lo que se subió a la carpeta y no quedó en la reseña.
			const sobrantes = [...enBucket.keys()].filter(p => !media.some(m => m.path === p));
			if (sobrantes.length > 0) await admin.storage.from(BUCKET).remove(sobrantes);

			return json({ ok: true });
		}

		return json({ ok: false, error: 'Acción desconocida' }, 400);
	} catch (e) {
		return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
	}
});
