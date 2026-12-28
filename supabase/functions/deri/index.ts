// deno-lint-ignore-file no-explicit-any
// deri v1 (2026-12-07) — Integración con Deri (Gestión Post)
//
// API: https://api.deriapp.com/hub/deri/v1 (doc: /hub/deri/api-docs), header `api-key`.
//
// Acciones (body { action, ... }):
//   tick                 -> (cron / admin) crea en Deri las órdenes web pagadas que
//                           faltan (sólo si auto_create) y repasa el estado de los
//                           envíos abiertos.
//
// v9 (2026-12-18): auto_create. Con auto_create=false ("a demanda", pedido de RF:
// hay envíos que no van por Gestión Post) el cron NO crea envíos: se generan con el
// botón "Crear envío en Deri" de cada orden. El repaso de estados sigue igual.
//   create   {order_id, shipment_type_id?} -> (admin) crea / reintenta el envío de una
//                           orden. Con shipment_type_id (Común / Express / Flash) se usa
//                           la franja vigente de ese tipo; sin él, el tipo del panel.
//   options  {order_id}  -> (admin) tipos de envío, precio y franjas disponibles para
//                           la dirección de la orden. No crea nada.
//   refresh  {order_id}  -> (admin) trae el estado actual desde Deri.
//   prepare  {order_id}  -> (admin) "Marcar preparado" en Deri.
//   cancel   {order_id}  -> (admin) cancela el envío en Deri.
//   label    {order_id, type?: 'A4'|'A6'|'ZPL'} -> (admin) URL del PDF de la etiqueta.
//   preview  {order_id}  -> (admin) arma el envío SIN mandarlo (diagnóstico).
//   catalog              -> (admin) prueba la conexión y trae tipos de servicio,
//                           de envío y tamaños de paquete para el panel.
//
// Quién la llama: el cron (deri_tick, JWT service_role de Vault) o un admin.
// Cualquier otro -> 403. verify_jwt = true.
//
// Env: DERI_API_KEY (obligatoria), DERI_CRON_SECRET, DERI_BASE_URL (opcional, default producción;
//      para probar: https://testing.api.deriapp.com), DERI_WEBHOOK_TOKEN (para
//      mostrar la URL del webhook en el panel), RESEND_API_KEY, FROM_EMAIL,
//      SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const DERI_API_KEY = Deno.env.get('DERI_API_KEY') ?? '';
const DERI_BASE = (Deno.env.get('DERI_BASE_URL') ?? 'https://api.deriapp.com').replace(/\/+$/, '') + '/hub/deri/v1';
const WEBHOOK_TOKEN = Deno.env.get('DERI_WEBHOOK_TOKEN') ?? '';
// El cron (deri_tick) se identifica con este secreto (Vault 'deri_cron_secret'):
// el JWT que hay en Vault para los crons es la anon key, no la service role.
const CRON_SECRET = Deno.env.get('DERI_CRON_SECRET') ?? '';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const FROM_EMAIL = Deno.env.get('FROM_EMAIL') ?? 'ventas@send.rfstore.uy';
const REPLY_TO = 'ventas@rfstore.uy';
const SITE_URL = 'https://www.rfstore.uy';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

const json = (o: unknown, status = 200) =>
	new Response(JSON.stringify(o), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Estados en los que el envío ya no cambia: no se sigue consultando.
const FINALES = new Set(['FINISHED', 'CANCELLED', 'UNDELIVERED']);

interface Config {
	enabled: boolean;
	/** true = el cron crea solo los envíos; false = sólo con el botón de la orden. */
	auto_create: boolean;
	zones: string[];
	start_from: string | null;
	is_prepared: boolean;
	service_type_id: string | null;
	shipment_type_id: string | null;
	package: { width: number; height: number; length: number; weight: number };
	/** Tamaño de paquete de Deri elegido en el panel. Si está, se manda por id (no por medidas). */
	package_size_id: string | null;
	delivery_days: number;
	notify_customer: boolean;
	max_per_run: number;
}
const DEFAULTS: Config = {
	enabled: false,
	auto_create: true,
	zones: ['montevideo', 'canelones'],
	start_from: null,
	is_prepared: false,
	service_type_id: null,
	shipment_type_id: null,
	package: { width: 30, height: 20, length: 20, weight: 2 },
	package_size_id: null,
	delivery_days: 3,
	notify_customer: true,
	max_per_run: 20,
};

// Si Deri no encuentra un tamaño para las medidas ("No se encontró un packageSize
// adecuado"), se elige uno de su lista: el más chico donde entra el paquete, y si no
// entra en ninguno, el más grande. Devuelve el id o null si no hay lista.
async function pickPackageSizeId(dims: Config['package']): Promise<{ id: string; name: string } | null> {
	const r = await deri('GET', '/packages_sizes').catch(() => null);
	const list = (Array.isArray(r) ? r : r?.data ?? []) as any[];
	if (!list.length) return null;
	const sortDims = (a: number[]) => a.map(n => Number(n) || 0).sort((x, y) => y - x);
	const want = sortDims([dims.length, dims.width, dims.height]);
	const vol = (s: any) => (Number(s.length) || 0) * (Number(s.width) || 0) * (Number(s.height) || 0);
	const fits = list.filter(s => {
		// Algunos operadores sólo cargan largo máximo + peso (ancho/alto null): ahí se
		// compara el lado más largo del paquete contra ese largo.
		const have = sortDims([s.length, s.width, s.height]);
		const dimsOk = have.every(n => n > 0)
			? want.every((n, i) => n <= have[i])
			: have[0] > 0 ? want[0] <= have[0] : true;
		const wOk = s.weight == null || Number(dims.weight) <= Number(s.weight);
		return dimsOk && wOk;
	}).sort((a, b) => vol(a) - vol(b) || (Number(a.weight) || 0) - (Number(b.weight) || 0));
	const pick = fits[0] ?? [...list].sort((a, b) => vol(b) - vol(a) || (Number(b.weight) || 0) - (Number(a.weight) || 0))[0];
	return pick?.id ? { id: String(pick.id), name: String(pick.name ?? '') } : null;
}

// Peso total y lado más largo de lo que va en la caja. Las medidas de CDR son del
// PRODUCTO: un cable de 10 m figura con 1000 cm de largo pero viaja enrollado, así que
// en los productos "finos" (los dos lados chicos < 5 cm) no se usa el largo.
function orderPackage(items: any[], def: Config['package']): { weight: number; longest: number } {
	let weight = 0;
	let longest = 0;
	const defLongest = Math.max(def.length, def.width, def.height);
	for (const it of items) {
		const p = it.variants?.products ?? {};
		const qty = Math.max(1, Number(it.quantity) || 1);
		const g = Number(p.cdr_peso_gramos) || 0;
		weight += (g > 0 ? g / 1000 : def.weight) * qty;
		const d = [p.cdr_alto_cm, p.cdr_ancho_cm, p.cdr_profundidad_cm].map(n => Number(n) || 0).sort((a, b) => b - a);
		const linear = d[0] > 0 && d[1] < 5 && d[2] < 5;
		const side = d[0] > 0 ? (linear ? 0 : d[0]) : (g > 0 ? 0 : defLongest);
		longest = Math.max(longest, side);
	}
	if (items.length === 0) return { weight: def.weight, longest: defLongest };
	return { weight: Number(weight.toFixed(2)), longest };
}

async function getConfig(): Promise<Config> {
	const { data } = await admin.from('app_settings').select('value').eq('key', 'deri_config').maybeSingle();
	const v = (data?.value ?? {}) as Partial<Config>;
	return { ...DEFAULTS, ...v, package: { ...DEFAULTS.package, ...(v.package ?? {}) } };
}

// ---------------------------------------------------------------- auth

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

async function authorize(req: Request): Promise<'service' | 'admin' | null> {
	const auth = req.headers.get('Authorization') ?? '';
	if (jwtRole(auth) === 'service_role') return 'service';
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

// ---------------------------------------------------------------- API Deri

class DeriError extends Error {
	constructor(public status: number, public code: string, message: string) {
		super(message);
	}
}

async function deri(method: string, path: string, body?: unknown): Promise<any> {
	if (!DERI_API_KEY) throw new DeriError(0, 'NO_API_KEY', 'Falta cargar la clave de Deri (DERI_API_KEY)');
	const r = await fetch(`${DERI_BASE}${path}`, {
		method,
		headers: { 'api-key': DERI_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await r.text();
	let data: any = null;
	try { data = text ? JSON.parse(text) : null; } catch { data = { message: text.slice(0, 300) }; }
	if (!r.ok) {
		const code = data?.code ?? data?.error ?? `HTTP_${r.status}`;
		const msg = data?.message ?? data?.error ?? `Deri respondió ${r.status}`;
		throw new DeriError(r.status, String(code), `${code}: ${msg}`);
	}
	return data?.data ?? data;
}

const norm = (s: string | null | undefined) =>
	String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Departamentos y ciudades de Deri (para mandar los nombres como los tiene Deri).
const statesCache: { list?: { id: any; name: string }[] } = {};
const citiesCache = new Map<string, { list: { id: any; name: string }[]; def: any }>();

async function resolveStateCity(department: string, city: string): Promise<{ state: string; city: string }> {
	const dep = department || 'Montevideo';
	try {
		if (!statesCache.list) {
			const d = await deri('GET', '/countries/states');
			statesCache.list = (d?.states ?? []) as any[];
		}
		const st = statesCache.list!.find(s => norm(s.name) === norm(dep));
		if (!st) return { state: dep, city: city || dep };
		let c = citiesCache.get(String(st.id));
		if (!c) {
			const d = await deri('GET', `/countries/states/cities?stateId=${encodeURIComponent(String(st.id))}`);
			c = { list: (d?.states ?? d?.cities ?? []) as any[], def: d?.default ?? null };
			citiesCache.set(String(st.id), c);
		}
		const exact = c.list.find(x => norm(x.name) === norm(city));
		const sameAsDep = c.list.find(x => norm(x.name) === norm(st.name));
		const elegido = exact ?? sameAsDep ?? c.def ?? null;
		return { state: st.name, city: elegido?.name ?? (city || st.name) };
	} catch {
		// Sin catálogo: mandamos lo que cargó el cliente y que Deri decida.
		return { state: dep, city: city || dep };
	}
}

/**
 * "Av. Italia 1234" -> { street: "Av. Italia", number: "1234" }.
 * El número es el primer número suelto que NO es parte del nombre de la calle
 * ("18 de Julio", "8 de Octubre"). Con "km" (rutas) va todo como calle.
 */
function splitStreet(line: string): { street: string; number: string | null } {
	const s = String(line ?? '').trim().replace(/\s+/g, ' ');
	if (/\bkm\b/i.test(s)) return { street: s, number: null };
	const tokens = s.split(' ');
	for (let i = 1; i < tokens.length; i++) {
		const t = tokens[i].replace(/^(n[°º.]?)/i, '').replace(/[,.]$/, '');
		if (!/^\d+[a-zA-Z]?$/.test(t)) continue;
		if ((tokens[i + 1] ?? '').toLowerCase() === 'de') continue; // "18 de Julio"
		const street = tokens.slice(0, i).join(' ').replace(/[,\s]+$/, '').replace(/\s+n[°º.]?$/i, '');
		if (street.length < 3) continue;
		const resto = tokens.slice(i + 1).join(' ').replace(/^[\s,.-]+/, '');
		return { street, number: t + (resto ? ` ${resto}` : '') };
	}
	return { street: s, number: null };
}

function addBusinessDays(d: Date, n: number): Date {
	const r = new Date(d);
	let left = Math.max(0, n);
	while (left > 0) {
		r.setUTCDate(r.getUTCDate() + 1);
		const wd = r.getUTCDay();
		if (wd !== 0 && wd !== 6) left--;
	}
	return r;
}

/** Ventana de entrega: desde el próximo día hábil 9:00 UY hasta +N días hábiles 18:00 UY. */
function deliveryWindow(days: number): { start: string; end: string } {
	const start = addBusinessDays(new Date(), 1);
	start.setUTCHours(12, 0, 0, 0); // 9:00 Uruguay (UTC-3)
	const end = addBusinessDays(start, Math.max(0, days - 1));
	end.setUTCHours(21, 0, 0, 0); // 18:00 Uruguay
	return { start: start.toISOString(), end: end.toISOString() };
}

// ---------------------------------------------------------------- envíos

async function loadOrder(orderId: number) {
	const { data: o, error } = await admin.from('orders')
		.select('id, channel, status, payment_status, paid_at, total_amount, shipping_cost_usd, shipping_zone, shipping_barrio, shipping_department, customers(full_name, email, phone), addresses(address_line1, address_line2, city, state, postal_code)')
		.eq('id', orderId).maybeSingle();
	if (error) throw new Error(error.message);
	return o as any;
}

async function saveShipment(orderId: number, patch: Record<string, unknown>) {
	const { error } = await admin.from('deri_shipments')
		.upsert({ order_id: orderId, ...patch, updated_at: new Date().toISOString() }, { onConflict: 'order_id' });
	if (error) throw new Error(`deri_shipments: ${error.message}`);
}

function shipmentFromDeri(d: any): Record<string, unknown> {
	return {
		deri_id: d?.id ?? d?.trackingCode ?? null,
		tracking_url: d?.trackingUrl ?? null,
		status_id: d?.status?.id ?? null,
		status_name: d?.status?.name ?? null,
		status_at: d?.status?.date ?? new Date().toISOString(),
		operator_name: d?.company?.name ?? null,
		delivery_start: d?.deliveryDate?.start ?? null,
		delivery_end: d?.deliveryDate?.end ?? null,
		prepared: d?.status?.id ? d.status.id !== 'PENDING' : undefined,
		last_checked_at: new Date().toISOString(),
	};
}

async function buildPayload(o: any, cfg: Config) {
	const cust = Array.isArray(o.customers) ? o.customers[0] : o.customers;
	const addr = Array.isArray(o.addresses) ? o.addresses[0] : o.addresses;
	if (!addr?.address_line1) throw new Error('La orden no tiene dirección de envío');

	const department = o.shipping_department || addr.state || 'Montevideo';
	const { state, city } = await resolveStateCity(department, addr.city);
	const { street, number } = splitStreet(addr.address_line1);

	const { data: items } = await admin.from('order_items')
		.select('quantity, price, variant_id, variants(products(name, external_code, cdr_peso_gramos, cdr_alto_cm, cdr_ancho_cm, cdr_profundidad_cm))')
		.eq('order_id', o.id);
	const products = ((items ?? []) as any[]).map(it => {
		const p = it.variants?.products ?? {};
		return {
			id: String(it.variant_id),
			sku: p.external_code ?? undefined,
			title: String(p.name ?? 'Producto').slice(0, 200),
			quantity: Number(it.quantity) || 1,
			price: { amount: Number(it.price) || 0, currency: 'USD' },
		};
	});
	const productsTotal = Number((Number(o.total_amount) - Number(o.shipping_cost_usd || 0)).toFixed(2));

	// Paquete armado con los productos de la orden (peso y medidas de CDR). Lo que no
	// tiene datos cuenta con el paquete por defecto del panel.
	const pkg = orderPackage((items ?? []) as any[], cfg.package);
	let packageSize: Record<string, unknown>;
	if (cfg.package_size_id) packageSize = { id: cfg.package_size_id }; // fijo elegido en el panel
	else {
		const pick = await pickPackageSizeId({ length: pkg.longest, width: 0, height: 0, weight: pkg.weight });
		packageSize = pick ? { id: pick.id } : { dimensions: cfg.package };
	}

	const payload: Record<string, unknown> = {
		externalId: `RF-${o.id}`,
		isPrepared: cfg.is_prepared === true,
		customer: cust?.full_name ?? undefined,
		reference: `Pedido #${o.id}`,
		delivery: {
			state: { name: state },
			city: { name: city },
			neighborhood: o.shipping_barrio || undefined,
			street,
			streetNumber: number ?? undefined,
			floor: addr.address_line2 || undefined,
			name: cust?.full_name ?? undefined,
			phone: cust?.phone ?? undefined,
			email: cust?.email ?? undefined,
			zipCode: addr.postal_code || undefined,
			comment: addr.address_line2 ? `Apto/referencia: ${addr.address_line2}` : undefined,
		},
		packages: [{ quantity: 1, packageSize }],
		productsTotalPrice: { amount: Math.max(0, productsTotal), currency: 'USD' },
		products,
	};
	if (cfg.service_type_id) payload.serviceType = { id: cfg.service_type_id };
	if (cfg.shipment_type_id) payload.shipmentType = { id: cfg.shipment_type_id };

	// Fecha de entrega: la primera franja que ofrezca el operador; si no usa
	// franjas (o falla), una ventana de N días hábiles.
	let deliveryDate: Record<string, unknown> | null = null;
	if (cfg.shipment_type_id) {
		try {
			const slots = await deri('POST', '/shipment_types/time_slots', {
				shipmentType: { id: cfg.shipment_type_id },
				...(cfg.service_type_id ? { serviceType: { id: cfg.service_type_id } } : {}),
				delivery: payload.delivery,
				packages: payload.packages,
			});
			const slot = (Array.isArray(slots) ? slots : []).find((s: any) => !s.type || s.type === 'DELIVERY');
			if (slot?.id) deliveryDate = { timeSlotId: slot.id };
		} catch (_) { /* sin franjas: ventana */ }
	}
	payload.deliveryDate = deliveryDate ?? deliveryWindow(cfg.delivery_days);

	// Limpia undefined (Deri valida tipos).
	return JSON.parse(JSON.stringify(payload));
}

// ---------------------------------------------------------------- opciones de envío

interface ShipOption {
	id: string;
	external_id: string | null;
	name: string;
	description: string | null;
	price: { amount: number; currency: string } | null;
	slots: { id: string; name: string | null; time: string | null; start: string | null; end: string | null; price: { amount: number; currency: string } | null }[];
	slots_error: string | null;
}

const precio = (p: any) =>
	p?.amount == null ? null : { amount: Number(p.amount), currency: String(p.currency?.id ?? p.currency ?? 'UYU') };

/**
 * Tipos de envío que el operador ofrece para ESTA dirección y paquete (cobertura y
 * tarifa las decide Deri), con sus franjas de entrega. Sólo lectura: no crea nada.
 */
async function shippingOptions(cfg: Config, delivery: any, packages: unknown): Promise<ShipOption[]> {
	if (!cfg.service_type_id) throw new Error('Elegí el tipo de servicio en Panel → Envíos → Deri');
	const base = {
		serviceType: { id: cfg.service_type_id },
		delivery: JSON.parse(JSON.stringify({
			state: delivery.state, city: delivery.city, street: delivery.street,
			streetNumber: delivery.streetNumber, zipCode: delivery.zipCode,
		})),
		packages,
	};
	const rates = await deri('POST', '/available_shipment_types', base);
	// Pick up (retiro en sucursal de Gestión Post) no se ofrece: el cliente pagó envío a domicilio.
	const list = (Array.isArray(rates) ? rates : []).filter((r: any) => r?.shipmentType?.id && r.shipmentType.externalId !== 'PICK_UP');
	return await Promise.all(list.map(async (r: any): Promise<ShipOption> => {
		let slots: any[] = [];
		let slots_error: string | null = null;
		if (r.hasTimeSlots !== false) {
			try {
				const d = await deri('POST', '/shipment_types/time_slots', { ...base, shipmentType: { id: r.shipmentType.id } });
				// Gestión Post marca TODAS sus franjas como type PICKUP: no filtrar por type.
				slots = (Array.isArray(d) ? d : []).filter((x: any) => x?.id);
			} catch (e) {
				slots_error = e instanceof Error ? e.message : String(e);
			}
		}
		return {
			id: String(r.shipmentType.id),
			external_id: r.shipmentType.externalId ?? null,
			name: String(r.shipmentType.name ?? ''),
			description: r.shipmentType.description ?? null,
			price: precio(r.price),
			slots: slots.map((x: any) => ({
				id: String(x.id), name: x.name ?? null, time: x.timeDescription ?? null,
				start: x.date?.start ?? null, end: x.date?.end ?? null, price: precio(x.price),
			})),
			slots_error,
		};
	}));
}

async function notifyCustomer(orderId: number, o: any, sh: Record<string, unknown>) {
	const cust = Array.isArray(o.customers) ? o.customers[0] : o.customers;
	const to = cust?.email;
	const url = sh.tracking_url as string | null;
	if (!RESEND_API_KEY || !to || !url) return;
	const nombre = String(cust?.full_name ?? '').trim().split(/\s+/)[0] ?? '';
	const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
	const subject = `Tu pedido #${orderId} de RF Store: seguimiento del envío`;
	const html = `<!doctype html><html lang="es"><body style="margin:0;padding:0;background:#fff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111;">
	<table width="100%" cellpadding="0" cellspacing="0" style="padding:28px 16px;"><tr><td align="center">
	<table width="460" cellpadding="0" cellspacing="0" style="max-width:460px;text-align:left;">
	<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:14px;">¡Hola${nombre ? ` ${esc(nombre)}` : ''}! Ya generamos el envío de tu pedido <b>#${orderId}</b>.</td></tr>
	<tr><td style="font-size:16px;line-height:1.55;color:#222;padding-bottom:18px;">Podés seguirlo en todo momento desde este link:</td></tr>
	<tr><td style="padding-bottom:22px;"><a href="${esc(url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:14px 30px;border-radius:6px;font-size:16px;font-weight:700;">Seguir mi envío</a></td></tr>
	<tr><td style="font-size:14px;line-height:1.55;color:#555;padding-bottom:20px;">También lo ves en tu cuenta, en <a href="${SITE_URL}/account/pedidos/${orderId}" style="color:#111;">Mis pedidos</a>. Cualquier duda, respondé este mail.</td></tr>
	<tr><td style="font-size:12px;line-height:1.55;color:#999;border-top:1px solid #ececec;padding-top:12px;">RF Store · Montevideo</td></tr>
	</table></td></tr></table></body></html>`;
	const text = `¡Hola${nombre ? ` ${nombre}` : ''}! Ya generamos el envío de tu pedido #${orderId}.\n\nSeguilo acá: ${url}\n\nTambién lo ves en ${SITE_URL}/account/pedidos/${orderId}\n\nRF Store · Montevideo`;
	try {
		const r = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ from: `RF Store <${FROM_EMAIL}>`, to: [to], subject, html, text, reply_to: REPLY_TO }),
		});
		if (r.ok) await saveShipment(orderId, { customer_notified_at: new Date().toISOString() });
		else console.error('mail seguimiento', r.status, (await r.text()).slice(0, 200));
	} catch (e) {
		console.error('mail seguimiento', e);
	}
}

async function createShipment(orderId: number, cfg: Config, { manual = false, typeId = null as string | null } = {}) {
	const o = await loadOrder(orderId);
	if (!o) throw new Error('Orden no encontrada');
	if (o.channel !== 'web' && !manual) throw new Error('Sólo se mandan las ventas web');
	if (o.payment_status !== 'paid') throw new Error('La orden todavía no está pagada');
	if (/cancel|rechaz|expir/i.test(String(o.status ?? ''))) throw new Error('La orden está cancelada');

	const { data: prev } = await admin.from('deri_shipments').select('*').eq('order_id', orderId).maybeSingle();
	if (prev?.state === 'created' && prev?.deri_id) return { ok: true, already: true, shipment: prev };

	const attempts = Number(prev?.attempts ?? 0) + 1;
	try {
		const payload = await buildPayload(o, typeId ? { ...cfg, shipment_type_id: null } : cfg);
		if (typeId) {
			// Tipo elegido por el admin: se vuelve a consultar acá para usar una franja vigente
			// y no crear un Express fuera de hora o de zona.
			const opt = (await shippingOptions(cfg, payload.delivery, payload.packages)).find(x => x.id === typeId);
			if (!opt) throw new Error('Ese tipo de envío no está disponible para la dirección de la orden');
			payload.shipmentType = { id: opt.id };
			const slot = opt.slots[0];
			if (slot) payload.deliveryDate = { timeSlotId: slot.id };
			// Sin franja, sólo Común puede ir con la ventana de días hábiles.
			else if (opt.external_id !== 'COMMON') throw new Error(`${opt.name} no tiene horario disponible ahora${opt.slots_error ? ` (${opt.slots_error})` : ''}`);
		}
		let d: any;
		try {
			d = await deri('POST', '/orders', payload);
		} catch (e) {
			// Ya existía (se creó y se cortó antes de guardarlo): lo recuperamos.
			if (e instanceof DeriError && e.code === 'ORDER_EXTERNAL_ID_EXISTS') {
				const list = await deri('GET', `/orders?q=${encodeURIComponent(`RF-${orderId}`)}`);
				const found = (list?.items ?? []).find((x: any) => x.externalId === `RF-${orderId}`) ?? (list?.items ?? [])[0];
				if (!found?.id) throw e;
				d = await deri('GET', `/orders/${encodeURIComponent(found.id)}`);
			} else if (e instanceof DeriError && /packageSize/i.test(e.message) && !cfg.package_size_id) {
				// Las medidas no calzan con ningún tamaño del operador: elegimos uno de su lista.
				const pick = await pickPackageSizeId(cfg.package);
				if (!pick) throw e;
				payload.packages = [{ quantity: 1, packageSize: { id: pick.id } }];
				d = await deri('POST', '/orders', payload);
			} else throw e;
		}
		const sh = { ...shipmentFromDeri(d), state: 'created', attempts, last_error: null, last_attempt_at: new Date().toISOString() };
		await saveShipment(orderId, sh);
		if (cfg.notify_customer && !prev?.customer_notified_at) await notifyCustomer(orderId, o, sh);
		return { ok: true, shipment: sh };
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		await saveShipment(orderId, { state: 'failed', attempts, last_error: msg.slice(0, 500), last_attempt_at: new Date().toISOString() });
		return { ok: false, error: msg };
	}
}

async function refreshShipment(orderId: number) {
	const { data: sh } = await admin.from('deri_shipments').select('deri_id').eq('order_id', orderId).maybeSingle();
	if (!sh?.deri_id) throw new Error('Esta orden no tiene envío en Deri');
	const d = await deri('GET', `/orders/${encodeURIComponent(sh.deri_id)}`);
	const patch = shipmentFromDeri(d);
	if (d?.status?.id === 'CANCELLED') (patch as any).state = 'cancelled';
	await saveShipment(orderId, patch);
	return patch;
}

async function tick(cfg: Config) {
	const out = { created: 0, failed: 0, refreshed: 0, errors: [] as string[] };
	if (!cfg.enabled || !DERI_API_KEY) return { ...out, skipped: true };

	// 1) Órdenes web pagadas, de las zonas elegidas, desde start_from, sin envío creado.
	//    Con auto_create apagado ("a demanda") se saltea: sólo se crean desde la orden.
	if (cfg.auto_create !== false) {
		let q = admin.from('orders')
			.select('id, paid_at, status, deri_shipments(state, attempts, last_attempt_at)')
			.eq('channel', 'web').eq('payment_status', 'paid')
			.in('shipping_zone', cfg.zones.length ? cfg.zones : ['__none__'])
			.order('paid_at', { ascending: true }).limit(200);
		if (cfg.start_from) q = q.gte('paid_at', cfg.start_from);
		else return { ...out, skipped: true, reason: 'sin start_from' };
		const { data: orders, error } = await q;
		if (error) throw new Error(error.message);

		let hechos = 0;
		for (const o of (orders ?? []) as any[]) {
			if (hechos >= cfg.max_per_run) break;
			if (/cancel|rechaz|expir/i.test(String(o.status ?? ''))) continue;
			const sh = Array.isArray(o.deri_shipments) ? o.deri_shipments[0] : o.deri_shipments;
			if (sh?.state === 'created' || sh?.state === 'cancelled') continue;
			// Reintentos: hasta 6, esperando 10 min, 20, 40... entre uno y otro.
			if (sh?.state === 'failed') {
				const a = Number(sh.attempts ?? 0);
				if (a >= 6) continue;
				const espera = 10 * 60_000 * 2 ** Math.max(0, a - 1);
				if (sh.last_attempt_at && Date.now() - new Date(sh.last_attempt_at).getTime() < espera) continue;
			}
			hechos++;
			const r = await createShipment(o.id, cfg);
			if (r.ok) out.created++;
			else { out.failed++; out.errors.push(`#${o.id}: ${r.error}`); }
		}
	}

	// 2) Repaso de estados (por si se perdió algún webhook): abiertos sin mirar hace 3 h.
	const hace3h = new Date(Date.now() - 3 * 3600_000).toISOString();
	const { data: abiertos } = await admin.from('deri_shipments')
		.select('order_id, status_id, last_checked_at')
		.eq('state', 'created')
		.or(`last_checked_at.is.null,last_checked_at.lt.${hace3h}`)
		.limit(30);
	for (const s of (abiertos ?? []) as any[]) {
		if (s.status_id && FINALES.has(s.status_id)) continue;
		try { await refreshShipment(s.order_id); out.refreshed++; }
		catch (e) { out.errors.push(`refresh #${s.order_id}: ${e instanceof Error ? e.message : e}`); }
	}
	return out;
}

// ---------------------------------------------------------------- handler

Deno.serve(async req => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
	if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

	const who = await authorize(req);
	if (!who) return json({ error: 'No autorizado' }, 403);

	let body: any = {};
	try { body = await req.json(); } catch { /* vacío */ }
	const action = String(body?.action ?? '');
	const orderId = Number(body?.order_id);
	const needOrder = () => {
		if (!Number.isInteger(orderId) || orderId <= 0) throw new Error('Falta order_id');
	};

	try {
		const cfg = await getConfig();
		switch (action) {
			case 'tick':
				return json({ ok: true, ...(await tick(cfg)) });
			case 'create': {
				needOrder();
				const r = await createShipment(orderId, cfg, {
					manual: true,
					typeId: body?.shipment_type_id ? String(body.shipment_type_id) : null,
				});
				return json(r, r.ok ? 200 : 400);
			}
			case 'preview': {
				// (admin) arma el envío de una orden SIN mandarlo: para revisar qué le llegaría a Deri.
				needOrder();
				const o = await loadOrder(orderId);
				if (!o) throw new Error('Orden no encontrada');
				const payload = await buildPayload(o, { ...cfg, shipment_type_id: null });
				if (cfg.shipment_type_id) payload.shipmentType = { id: cfg.shipment_type_id };
				return json({ ok: true, has_api_key: !!DERI_API_KEY, base: DERI_BASE, payload });
			}
			case 'options': {
				// Sólo lectura: tipos de envío, precio y franjas para la dirección de la orden
				// (o para {state, city, street}, diagnóstico).
				if (body?.state && body?.city && body?.street) {
					const pick = await pickPackageSizeId(cfg.package);
					const packages = [{ quantity: 1, packageSize: pick ? { id: pick.id } : { dimensions: cfg.package } }];
					const delivery = { state: { name: String(body.state) }, city: { name: String(body.city) }, street: String(body.street), streetNumber: body.number ? String(body.number) : undefined };
					return json({ ok: true, options: await shippingOptions(cfg, delivery, packages) });
				}
				needOrder();
				const o = await loadOrder(orderId);
				if (!o) throw new Error('Orden no encontrada');
				const payload = await buildPayload(o, { ...cfg, shipment_type_id: null });
				return json({ ok: true, default_id: cfg.shipment_type_id, options: await shippingOptions(cfg, payload.delivery, payload.packages) });
			}
			case 'refresh':
				needOrder();
				return json({ ok: true, shipment: await refreshShipment(orderId) });
			case 'prepare': {
				needOrder();
				const { data: sh } = await admin.from('deri_shipments').select('deri_id').eq('order_id', orderId).maybeSingle();
				if (!sh?.deri_id) throw new Error('Esta orden no tiene envío en Deri');
				const d = await deri('PUT', `/orders/${encodeURIComponent(sh.deri_id)}/mark_as_prepared`);
				const patch = { ...shipmentFromDeri(d), prepared: true };
				await saveShipment(orderId, patch);
				return json({ ok: true, shipment: patch });
			}
			case 'cancel': {
				needOrder();
				const { data: sh } = await admin.from('deri_shipments').select('deri_id').eq('order_id', orderId).maybeSingle();
				if (!sh?.deri_id) throw new Error('Esta orden no tiene envío en Deri');
				const d = await deri('PUT', `/orders/${encodeURIComponent(sh.deri_id)}/mark_as_canceled`);
				const patch = { ...shipmentFromDeri(d), state: 'cancelled' };
				await saveShipment(orderId, patch);
				return json({ ok: true, shipment: patch });
			}
			case 'label': {
				needOrder();
				const type = ['A4', 'A6', 'ZPL'].includes(body?.type) ? body.type : 'A4';
				const { data: sh } = await admin.from('deri_shipments').select('deri_id').eq('order_id', orderId).maybeSingle();
				if (!sh?.deri_id) throw new Error('Esta orden no tiene envío en Deri');
				const d = await deri('GET', `/orders/${encodeURIComponent(sh.deri_id)}/label?type=${type}`);
				return json({ ok: true, type, url: typeof d === 'string' ? d : d?.url ?? null, content: typeof d === 'string' ? d : null });
			}
			case 'catalog': {
				// Sólo lectura: también lo puede pedir el servicio (diagnóstico).
				if (who !== 'admin' && who !== 'service') return json({ error: 'Sólo admin' }, 403);
				const webhook_url = WEBHOOK_TOKEN ? `${SUPABASE_URL}/functions/v1/deri-webhook?t=${WEBHOOK_TOKEN}` : null;
				if (!DERI_API_KEY) return json({ ok: false, connected: false, error: 'Falta cargar la clave de Deri (DERI_API_KEY)', webhook_url });
				const [settings, services, shipments, sizes] = await Promise.all([
					deri('GET', '/settings').catch(e => ({ error: e.message })),
					deri('GET', '/service_types').catch(() => []),
					deri('GET', '/shipment_types').catch(() => []),
					deri('GET', '/packages_sizes').catch(() => []),
				]);
				if ((settings as any)?.error) return json({ ok: false, connected: false, error: (settings as any).error, webhook_url });
				return json({
					ok: true,
					connected: true,
					base: DERI_BASE,
					settings,
					service_types: services,
					shipment_types: shipments,
					package_sizes: sizes,
					webhook_url,
				});
			}
			default:
				return json({ error: 'Acción desconocida' }, 400);
		}
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		return json({ ok: false, error: msg }, 400);
	}
});
