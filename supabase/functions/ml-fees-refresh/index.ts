// deno-lint-ignore-file no-explicit-any
// ml-fees-refresh (v1, 2026-12-14): trae de la API de Mercado Libre los COSTOS REALES de cada
// publicacion, para el precio por ganancia neta (ml_pricing_config.mode = 'profit'):
//   - comision %: GET /sites/MLU/listing_prices?price=..&listing_type_id=<real>&category_id=<real>
//     (varia por categoria: 13 / 13,5 / 14,5 % medidos el 14/12)
//   - envio: GET /users/{uid}/shipping_options/free?item_id=X&item_price=<alto> = lo que paga el
//     vendedor cuando el envio es gratis obligatorio (desde ~$1000). Depende del peso.
// Se guardan en ml_item_mapping.fee_commission_pct / fee_shipping_uyu. Si cambian y el modo es
// 'profit', el trigger ml_mapping_fees_reprice anota el producto para repreciar.
//
// Ademas (body.probe_schedule = true, o el cron 1 vez por semana) vuelve a medir los escalones
// GLOBALES: cargo fijo por precio y desde que precio el envio lo paga el vendedor, y los guarda
// en ml_pricing_config.profit (fixed_fee_bands / free_shipping_from_uyu).
//
// body: { limit?=80, product_ids?, mapping_ids?, probe_schedule?, dry_run? }
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const corsHeaders = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ML_CLIENT_ID = Deno.env.get('ML_CLIENT_ID')!;
const ML_CLIENT_SECRET = Deno.env.get('ML_CLIENT_SECRET')!;
const ML_API = 'https://api.mercadolibre.com';
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Precio "alto" para preguntar: sin cargo fijo y con envio a cargo del vendedor.
const HIGH_PRICE_UYU = 100000;
const SCHEDULE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

async function getToken(): Promise<{ token: string; userId: string }> {
  const { data: cred } = await supabase.from('ml_credentials').select('*').order('id', { ascending: false }).limit(1).maybeSingle();
  if (!cred) throw new Error('no_creds');
  if (new Date(cred.expires_at).getTime() - Date.now() < 5 * 60 * 1000) {
    const r = await fetch(`${ML_API}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: ML_CLIENT_ID, client_secret: ML_CLIENT_SECRET, refresh_token: cred.refresh_token }).toString() });
    const data: any = await r.json();
    if (!r.ok) throw new Error(`refresh: ${JSON.stringify(data)}`);
    const exp = new Date(Date.now() + (Number(data.expires_in) - 30) * 1000).toISOString();
    await supabase.from('ml_credentials').update({ access_token: data.access_token, refresh_token: data.refresh_token ?? cred.refresh_token, expires_at: exp }).eq('id', cred.id);
    return { token: data.access_token, userId: String(cred.ml_user_id) };
  }
  return { token: cred.access_token, userId: String(cred.ml_user_id) };
}

async function mlGet(path: string, token: string): Promise<{ ok: boolean; status: number; data: any }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`${ML_API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (r.status === 429 || r.status >= 500) { await new Promise((res) => setTimeout(res, 800 * (attempt + 1))); continue; }
    const t = await r.text();
    try { return { ok: r.ok, status: r.status, data: JSON.parse(t) }; } catch { return { ok: r.ok, status: r.status, data: { raw: t } }; }
  }
  return { ok: false, status: 429, data: { error: 'rate_limited' } };
}

// listing_prices devuelve array (sin listing_type_id) u objeto (con listing_type_id + category_id).
function pickFee(data: any, listingType: string): { pct: number; fixed: number } | null {
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  const row = rows.find((r: any) => r?.listing_type_id === listingType) ?? (rows.length === 1 ? rows[0] : null);
  const d = row?.sale_fee_details;
  if (!d || d.percentage_fee === undefined) return null;
  return { pct: Number(d.percentage_fee), fixed: Number(d.fixed_fee ?? 0) };
}

async function feeAt(token: string, priceUyu: number, listingType: string, categoryId?: string | null) {
  const cat = categoryId ? `&category_id=${encodeURIComponent(categoryId)}` : '';
  const r = await mlGet(`/sites/MLU/listing_prices?price=${priceUyu}&currency_id=UYU&listing_type_id=${listingType}${cat}`, token);
  return r.ok ? pickFee(r.data, listingType) : null;
}

async function shippingAt(token: string, userId: string, itemId: string, priceUyu: number): Promise<number | null> {
  const r = await mlGet(`/users/${userId}/shipping_options/free?item_id=${itemId}&item_price=${priceUyu}`, token);
  const v = r.ok ? r.data?.coverage?.all_country?.list_cost : undefined;
  return v === undefined || v === null || isNaN(Number(v)) ? null : Number(v);
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } }));
}

// Escalones globales: cargo fijo por precio (en pesos) y desde donde el envio lo paga el vendedor.
async function probeSchedule(token: string, userId: string, listingType: string, sampleItemId: string | null) {
  const cache = new Map<number, number | null>();
  const fixedAt = async (p: number) => { if (!cache.has(p)) cache.set(p, (await feeAt(token, p, listingType))?.fixed ?? null); return cache.get(p)!; };
  const coarse: number[] = [];
  for (let p = 50; p <= 1500; p += 50) coarse.push(p);
  const vals: (number | null)[] = [];
  for (const p of coarse) vals.push(await fixedAt(p));
  if (vals.some((v) => v === null)) return { ok: false as const, error: 'fixed_fee_probe_failed' };
  // Cada cambio entre muestras: busqueda binaria del primer precio con el fee nuevo.
  const edges: { at: number; fee: number }[] = [];
  for (let i = 1; i < coarse.length; i++) {
    if (vals[i] === vals[i - 1]) continue;
    let lo = coarse[i - 1], hi = coarse[i]; // fee(lo) = viejo, fee(hi) = nuevo
    while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if ((await fixedAt(mid)) === vals[i - 1]) lo = mid; else hi = mid; }
    edges.push({ at: hi, fee: vals[i] as number });
  }
  const bands: { below_uyu: number | null; fee_uyu: number }[] = [];
  let cur = vals[0] as number;
  for (const e of edges) { bands.push({ below_uyu: e.at, fee_uyu: cur }); cur = e.fee; }
  bands.push({ below_uyu: null, fee_uyu: cur });

  let freeFrom: number | null = null;
  if (sampleItemId) {
    const cost = async (p: number) => (await shippingAt(token, userId, sampleItemId, p)) ?? 0;
    if ((await cost(20000)) > 0 && (await cost(100)) === 0) {
      let lo = 100, hi = 20000;
      while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if ((await cost(mid)) > 0) hi = mid; else lo = mid; }
      freeFrom = hi;
    }
  }
  return { ok: true as const, bands, freeFrom };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  const started = Date.now();
  try {
    const body = await req.json().catch(() => ({}));
    const dryRun = body?.dry_run === true;
    const limit = Math.min(Math.max(Number(body?.limit) || 80, 1), 300);
    const productIds: string[] = Array.isArray(body?.product_ids) ? body.product_ids.filter((x: any) => typeof x === 'string') : [];
    const mappingIds: number[] = Array.isArray(body?.mapping_ids) ? body.mapping_ids.map(Number).filter((x: number) => x > 0) : [];

    const { token, userId } = await getToken();

    let q = supabase.from('ml_item_mapping')
      .select('id, ml_item_id, product_id, ml_listing_type, ml_category_id, fee_commission_pct, fee_shipping_uyu')
      .in('status', ['active', 'paused']);
    if (productIds.length) q = q.in('product_id', productIds);
    else if (mappingIds.length) q = q.in('id', mappingIds);
    else q = q.or(`fees_checked_at.is.null,fees_checked_at.lt.${new Date(Date.now() - SCHEDULE_MAX_AGE_MS).toISOString()}`);
    const { data: maps, error: mErr } = await q.order('fees_checked_at', { ascending: true, nullsFirst: true }).limit(limit);
    if (mErr) throw new Error(`load_mappings: ${mErr.message}`);

    const commissionCache = new Map<string, Promise<{ pct: number; fixed: number } | null>>();
    let updated = 0, unchanged = 0, errors = 0;
    const sample: any[] = [];
    let listingTypeSeen: string | null = null;
    let sampleItemId: string | null = null;

    await pool(maps ?? [], 6, async (m: any) => {
      if (Date.now() - started > 110000) return; // margen antes del timeout de la edge
      let err: string | null = null;
      let pct: number | null = null, ship: number | null = null, lt: string | null = null, cat: string | null = null;
      try {
        const it = await mlGet(`/items/${m.ml_item_id}?attributes=id,category_id,listing_type_id,status`, token);
        if (!it.ok) throw new Error(`item_${it.status}`);
        lt = it.data?.listing_type_id ?? m.ml_listing_type ?? 'gold_special';
        cat = it.data?.category_id ?? m.ml_category_id ?? null;
        const key = `${lt}|${cat}`;
        if (!commissionCache.has(key)) commissionCache.set(key, feeAt(token, HIGH_PRICE_UYU, lt!, cat));
        const fee = await commissionCache.get(key)!;
        if (fee) pct = fee.pct; else err = 'commission_unavailable';
        ship = await shippingAt(token, userId, m.ml_item_id, HIGH_PRICE_UYU);
        if (ship === null) err = err ? `${err},shipping_unavailable` : 'shipping_unavailable';
        if (!listingTypeSeen && lt) listingTypeSeen = lt;
        if (!sampleItemId && ship !== null && ship > 0) sampleItemId = m.ml_item_id;
      } catch (e: any) {
        err = String(e?.message ?? e).slice(0, 200);
        errors++;
      }
      // Un dato que no vino no pisa el ultimo real que habia (queda el anterior o el respaldo).
      const nextPct = pct ?? m.fee_commission_pct;
      const nextShip = ship ?? m.fee_shipping_uyu;
      const changed = Number(nextPct) !== Number(m.fee_commission_pct) || Number(nextShip) !== Number(m.fee_shipping_uyu);
      if (changed) updated++; else unchanged++;
      if (sample.length < 15) sample.push({ item: m.ml_item_id, listing_type: lt, category: cat, commission_pct: pct, shipping_uyu: ship, error: err });
      if (dryRun) return;
      const patch: any = { fee_commission_pct: nextPct, fee_shipping_uyu: nextShip, fees_checked_at: new Date().toISOString(), fees_error: err };
      if (lt) patch.ml_listing_type = lt;
      if (cat) patch.ml_category_id = cat;
      const { error: uErr } = await supabase.from('ml_item_mapping').update(patch).eq('id', m.id);
      if (uErr) errors++;
    });

    // Escalones globales: a pedido o si la ultima medicion tiene mas de 7 dias.
    const { data: cfgRow } = await supabase.from('app_settings').select('value').eq('key', 'ml_pricing_config').maybeSingle();
    const cfg: any = cfgRow?.value ?? null;
    const lastProbe = Date.parse(cfg?.profit?.schedule_checked_at ?? '') || 0;
    let schedule: any = null;
    if (body?.probe_schedule === true || (cfg && Date.now() - lastProbe > SCHEDULE_MAX_AGE_MS && Date.now() - started < 60000)) {
      if (!sampleItemId) {
        const { data: s } = await supabase.from('ml_item_mapping').select('ml_item_id').eq('status', 'active').gt('fee_shipping_uyu', 0).limit(1).maybeSingle();
        sampleItemId = s?.ml_item_id ?? null;
      }
      schedule = await probeSchedule(token, userId, listingTypeSeen ?? 'gold_special', sampleItemId);
      if (schedule.ok && !dryRun && cfg && typeof cfg === 'object') {
        // Relee justo antes de escribir y solo toca estas claves (no pisar lo que edite el admin).
        const { data: fresh } = await supabase.from('app_settings').select('value').eq('key', 'ml_pricing_config').maybeSingle();
        const v: any = fresh?.value ?? cfg;
        const profit = { ...(v.profit ?? {}), fixed_fee_bands: schedule.bands, schedule_checked_at: new Date().toISOString() };
        if (schedule.freeFrom) profit.free_shipping_from_uyu = schedule.freeFrom;
        await supabase.from('app_settings').update({ value: { ...v, profit }, updated_at: new Date().toISOString() }).eq('key', 'ml_pricing_config');
      }
    }

    const { count: pendingCount } = await supabase.from('ml_item_mapping').select('id', { count: 'exact', head: true })
      .in('status', ['active', 'paused']).is('fees_checked_at', null);

    return json({ ok: true, dry_run: dryRun, checked: (maps ?? []).length, updated, unchanged, errors, never_checked_left: pendingCount ?? null, schedule, sample, ms: Date.now() - started });
  } catch (e: any) {
    return json({ ok: false, error: e?.message ?? 'unknown' }, 500);
  }
});
