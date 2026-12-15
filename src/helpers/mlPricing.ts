// deno-lint-ignore-file no-explicit-any
// ============================================================================
// FORMULA DE PRECIO DE MERCADO LIBRE (fuente unica).
//
// COPIA IDENTICA en:
//   - supabase/functions/_shared/ml-pricing.ts  (edge functions)
//   - src/helpers/mlPricing.ts                   (panel)
// Si se toca una, copiar a la otra (npm run check:ml-pricing lo verifica).
// Archivo puro: sin imports, sin Deno, sin DOM.
//
// Dos modos (ml_pricing_config.mode):
//   'markup' (historico): precio = costo x (1 + recargo%) x (1 + IVA%).
//   'profit' (14/12/2026): se fija la GANANCIA NETA que tiene que quedar despues de
//      los costos de ML. Todo IVA incluido:
//        precio = (costo_con_IVA x (1 + ganancia%) + envio + cargo_fijo) / (1 - comision%)
//      comision por publicacion (API listing_prices por categoria y tipo de publicacion),
//      envio por publicacion (API shipping_options/free; ML lo cobra al vendedor desde
//      free_shipping_from_uyu) y cargo fijo por tramo de precio (en pesos). Si no hay
//      dato real, se usan los maximos de respaldo de la config. Siempre entero hacia arriba.
// ============================================================================

export interface MlTier { max: number | null; pct: number }
export interface MlFixedFeeBand { below_uyu: number | null; fee_uyu: number }

export interface MlProfitSettings {
	tiers: MlTier[]; // ganancia % por tramo de costo CON IVA (USD)
	category_overrides: Record<string, number>;
	subcategory_overrides: Record<string, number>;
	fixed_fee_bands: MlFixedFeeBand[]; // cargo fijo de ML por precio en pesos ("menor a below_uyu")
	free_shipping_from_uyu: number; // desde este precio (en pesos) el envio lo paga el vendedor
	fallback_commission_pct: number; // respaldo si no hay comision real de la API
	fallback_shipping_uyu: number; // respaldo si no hay envio real de la API
	// Envio MINIMO que se mete en el precio desde free_shipping_from_uyu (15/12/2026: el
	// dueño usa Flex y le cuesta $290 por envio). Se usa el MAYOR entre este monto y el
	// envio que informa ML para la publicacion (o el respaldo si no hay dato).
	// null = usar solo el envio que informa ML.
	fixed_shipping_uyu: number | null;
	fee_iva_percent: number; // IVA a sumarle a comision+cargo fijo+envio (0 = ya vienen con IVA)
}

export interface MlPricingCfg {
	mode?: 'markup' | 'profit';
	iva_percent: number;
	usd_threshold: number; // costo USD por encima => precio en USD; si no, pesos
	tiers: MlTier[]; // recargo % (modo markup)
	category_overrides: Record<string, number>;
	subcategory_overrides: Record<string, number>;
	profit?: MlProfitSettings;
}

// Medido contra la API de MLU el 14/12/2026 (Premium): $15 debajo de $500, $25 hasta $749,
// $40 hasta $999, $0 desde $1000. Envio a cargo del vendedor desde $1000. Comision real
// 13,5-15,5 % y envio real hasta $340: los respaldos van apenas por encima (16 % / $350).
export const DEFAULT_ML_PROFIT: MlProfitSettings = {
	tiers: [
		{ max: 20, pct: 10 },
		{ max: 50, pct: 8 },
		{ max: 100, pct: 7 },
		{ max: null, pct: 5 },
	],
	category_overrides: {},
	subcategory_overrides: {},
	fixed_fee_bands: [
		{ below_uyu: 500, fee_uyu: 15 },
		{ below_uyu: 750, fee_uyu: 25 },
		{ below_uyu: 1000, fee_uyu: 40 },
		{ below_uyu: null, fee_uyu: 0 },
	],
	free_shipping_from_uyu: 1000,
	fallback_commission_pct: 16,
	fallback_shipping_uyu: 350,
	fixed_shipping_uyu: 290,
	fee_iva_percent: 0,
};

const num = (v: any, d: number): number => {
	const n = Number(v);
	return v === null || v === undefined || v === '' || isNaN(n) ? d : n;
};
const numMap = (o: any): Record<string, number> =>
	o && typeof o === 'object'
		? Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && !isNaN(Number(v))).map(([k, v]) => [k, Number(v)]))
		: {};
const tiersOf = (t: any): MlTier[] =>
	Array.isArray(t) ? t.map((x: any) => ({ max: x?.max === null || x?.max === undefined ? null : Number(x.max), pct: Number(x?.pct) })) : [];

export function normalizeProfitSettings(raw: any): MlProfitSettings {
	const d = DEFAULT_ML_PROFIT;
	if (!raw || typeof raw !== 'object') return { ...d, tiers: [...d.tiers], fixed_fee_bands: [...d.fixed_fee_bands] };
	const tiers = tiersOf(raw.tiers);
	const bands = Array.isArray(raw.fixed_fee_bands)
		? raw.fixed_fee_bands.map((b: any) => ({ below_uyu: b?.below_uyu === null || b?.below_uyu === undefined ? null : Number(b.below_uyu), fee_uyu: num(b?.fee_uyu, 0) }))
		: d.fixed_fee_bands;
	return {
		tiers: tiers.length ? tiers : [...d.tiers],
		category_overrides: numMap(raw.category_overrides),
		subcategory_overrides: numMap(raw.subcategory_overrides),
		fixed_fee_bands: bands,
		free_shipping_from_uyu: num(raw.free_shipping_from_uyu, d.free_shipping_from_uyu),
		fallback_commission_pct: num(raw.fallback_commission_pct, d.fallback_commission_pct),
		fallback_shipping_uyu: num(raw.fallback_shipping_uyu, d.fallback_shipping_uyu),
		fixed_shipping_uyu:
			raw.fixed_shipping_uyu === null ? null : num(raw.fixed_shipping_uyu, d.fixed_shipping_uyu ?? 0),
		fee_iva_percent: num(raw.fee_iva_percent, d.fee_iva_percent),
	};
}

// Porcentaje por precedencia: manual del producto > subcategoria > categoria > tramo.
// El tramo se elige por el costo CON IVA y el borde se INCLUYE (`<= max`, sin redondear).
export function pickTierPct(
	tiers: MlTier[],
	ivaCost: number,
	categoryId: string | null | undefined,
	subcategoryId: string | null | undefined,
	catOv: Record<string, number> | undefined,
	subOv: Record<string, number> | undefined,
	override: number | null | undefined,
	fallback: number,
): number {
	if (override !== null && override !== undefined && !isNaN(Number(override))) return Number(override);
	if (subcategoryId && subOv && subOv[subcategoryId] != null) return Number(subOv[subcategoryId]);
	if (categoryId && catOv && catOv[categoryId] != null) return Number(catOv[categoryId]);
	for (const t of tiers ?? []) {
		if (t.max === null || t.max === undefined) return Number(t.pct);
		if (ivaCost <= Number(t.max)) return Number(t.pct);
	}
	return fallback;
}

export function fixedFeeFor(bands: MlFixedFeeBand[], priceUyu: number): number {
	for (const b of bands ?? []) {
		if (b.below_uyu === null || b.below_uyu === undefined) return Number(b.fee_uyu) || 0;
		if (priceUyu < Number(b.below_uyu)) return Number(b.fee_uyu) || 0;
	}
	return 0;
}

export interface MlFeeData {
	commissionPct?: number | null; // real de la API (por publicacion)
	shippingUyu?: number | null; // real de la API: lo que paga el vendedor cuando corresponde
}

export interface MlCostBreakdown {
	priceUyu: number;
	commissionPct: number;
	commissionUyu: number;
	fixedUyu: number;
	shippingUyu: number;
	feeIvaUyu: number;
	totalFeesUyu: number;
	netUsd: number; // lo que entra despues de los costos de ML
	costIvaUsd: number;
	profitUsd: number; // netUsd - costo con IVA
	profitPct: number; // sobre el costo con IVA
	commissionSource: 'api' | 'fallback';
	shippingSource: 'api' | 'fallback' | 'fixed';
}

// Envio que se suma al precio cuando lo paga el vendedor: el de ML (o el respaldo) pero
// nunca menos que fixed_shipping_uyu (lo que cuesta un envio Flex).
export function effectiveShipping(fees: MlFeeData, s: MlProfitSettings): { ship: number; source: 'api' | 'fallback' | 'fixed' } {
	const hasS = fees.shippingUyu !== null && fees.shippingUyu !== undefined && !isNaN(Number(fees.shippingUyu));
	const ml = hasS ? Number(fees.shippingUyu) : s.fallback_shipping_uyu;
	const min = s.fixed_shipping_uyu;
	if (min !== null && min !== undefined && Number(min) >= ml) return { ship: Number(min), source: 'fixed' };
	return { ship: ml, source: hasS ? 'api' : 'fallback' };
}

// Cuanto nos queda de un precio dado (sirve en los dos modos, para mostrar la ganancia).
export function mlBreakdownAt(
	price: number,
	currency: 'USD' | 'UYU',
	costUsd: number,
	ivaPct: number,
	fx: number,
	fees: MlFeeData,
	s: MlProfitSettings,
): MlCostBreakdown {
	const hasC = fees.commissionPct !== null && fees.commissionPct !== undefined && !isNaN(Number(fees.commissionPct));
	const c = hasC ? Number(fees.commissionPct) : s.fallback_commission_pct;
	const { ship, source: shipSource } = effectiveShipping(fees, s);
	const priceUyu = currency === 'USD' ? price * fx : price;
	const commissionUyu = (priceUyu * c) / 100;
	const fixedUyu = fixedFeeFor(s.fixed_fee_bands, priceUyu);
	const shippingUyu = priceUyu >= s.free_shipping_from_uyu ? ship : 0;
	const base = commissionUyu + fixedUyu + shippingUyu;
	const feeIvaUyu = (base * (s.fee_iva_percent || 0)) / 100;
	const totalFeesUyu = base + feeIvaUyu;
	const netUsd = (priceUyu - totalFeesUyu) / fx;
	const costIvaUsd = costUsd * (1 + ivaPct / 100);
	const profitUsd = netUsd - costIvaUsd;
	return {
		priceUyu,
		commissionPct: c,
		commissionUyu,
		fixedUyu,
		shippingUyu,
		feeIvaUyu,
		totalFeesUyu,
		netUsd,
		costIvaUsd,
		profitUsd,
		profitPct: costIvaUsd > 0 ? (profitUsd / costIvaUsd) * 100 : 0,
		commissionSource: hasC ? 'api' : 'fallback',
		shippingSource: shipSource,
	};
}

// Precio minimo (entero, hacia arriba) que deja una ganancia neta >= profitPct sobre el costo
// con IVA. El cargo fijo y el envio dependen del precio (escalones), asi que se resuelve la
// formula cerrada en cada escalon y se queda con el menor precio que realmente cumple.
export function mlProfitPrice(
	costUsd: number,
	ivaPct: number,
	profitPct: number,
	fx: number,
	currency: 'USD' | 'UYU',
	fees: MlFeeData,
	s: MlProfitSettings,
): number {
	const costIva = costUsd * (1 + ivaPct / 100);
	const target = costIva * (1 + profitPct / 100); // USD netos que tienen que quedar
	const k = 1 + (s.fee_iva_percent || 0) / 100;
	const probe = mlBreakdownAt(1, 'UYU', costUsd, ivaPct, fx, fees, s);
	const c = probe.commissionPct;
	const { ship } = effectiveShipping(fees, s);
	const denom = 1 - (c * k) / 100;
	if (denom <= 0) throw new Error('ml_commission_too_high');
	const ok = (P: number) => mlBreakdownAt(P, currency, costUsd, ivaPct, fx, fees, s).netUsd >= target - 1e-9;
	const toUnits = (pu: number) => Math.ceil((currency === 'USD' ? pu / fx : pu) - 1e-9);

	const edges = new Set<number>([0, s.free_shipping_from_uyu]);
	for (const b of s.fixed_fee_bands ?? []) if (b.below_uyu !== null && b.below_uyu !== undefined) edges.add(Number(b.below_uyu));
	const candidates: number[] = [];
	for (const lo of [...edges].filter(e => e >= 0).sort((a, b) => a - b)) {
		const f = fixedFeeFor(s.fixed_fee_bands, lo);
		const sh = lo >= s.free_shipping_from_uyu ? ship : 0;
		const pu = (target * fx + (f + sh) * k) / denom; // la formula del cliente, en pesos
		candidates.push(toUnits(pu));
		if (lo > 0) candidates.push(toUnits(lo));
	}
	const valid = candidates.filter(P => P > 0 && ok(P));
	if (valid.length) return Math.min(...valid);
	// Red de seguridad (no deberia pasar): subir de a 1 hasta que cumpla.
	let P = Math.max(1, ...candidates);
	for (let i = 0; i < 100000 && !ok(P); i++) P++;
	return P;
}

export interface MlPriceContext {
	costUsd: number;
	fx: number;
	categoryId?: string | null;
	subcategoryId?: string | null;
	markupOverride?: number | null; // products.ml_margin_override_percent (modo markup)
	profitOverride?: number | null; // products.ml_profit_override_percent (modo profit)
	floorUsd?: number | null; // piso PVP (USD con IVA)
	fees?: MlFeeData;
	fallbackMarkup?: number; // ml_markup_percent legado, si no hay tramos
}

export interface MlPriceOut {
	price: number;
	currency: 'USD' | 'UYU';
	mode: 'markup' | 'profit';
	pct: number; // recargo % (markup) o ganancia % objetivo (profit)
	pctSource: 'manual' | 'subcategory' | 'category' | 'tier';
	floorApplied: boolean;
	breakdown: MlCostBreakdown; // costos de ML y ganancia real al precio final
}

export function computeMlPrice(cfg: MlPricingCfg | null | undefined, ctx: MlPriceContext): MlPriceOut {
	const iva = num(cfg?.iva_percent, 22);
	const threshold = num(cfg?.usd_threshold, 100);
	const mode: 'markup' | 'profit' = cfg?.mode === 'profit' ? 'profit' : 'markup';
	const profit = normalizeProfitSettings(cfg?.profit);
	const cost = Number(ctx.costUsd);
	const fx = Number(ctx.fx);
	const fees = ctx.fees ?? {};
	const currency: 'USD' | 'UYU' = cost > threshold ? 'USD' : 'UYU';
	const ivaCost = cost * (1 + iva / 100);

	const tiers = mode === 'profit' ? profit.tiers : tiersOf(cfg?.tiers);
	const catOv = mode === 'profit' ? profit.category_overrides : numMap(cfg?.category_overrides);
	const subOv = mode === 'profit' ? profit.subcategory_overrides : numMap(cfg?.subcategory_overrides);
	const override = mode === 'profit' ? ctx.profitOverride : ctx.markupOverride;
	const hasOv = override !== null && override !== undefined && !isNaN(Number(override));
	const pct = pickTierPct(tiers, ivaCost, ctx.categoryId, ctx.subcategoryId, catOv, subOv, override, num(ctx.fallbackMarkup, 30));
	const pctSource: MlPriceOut['pctSource'] = hasOv
		? 'manual'
		: ctx.subcategoryId && subOv[ctx.subcategoryId] != null
			? 'subcategory'
			: ctx.categoryId && catOv[ctx.categoryId] != null
				? 'category'
				: 'tier';

	let price: number;
	if (mode === 'profit') {
		price = mlProfitPrice(cost, iva, pct, fx, currency, fees, profit);
	} else {
		const withIva = cost * (1 + pct / 100) * (1 + iva / 100);
		price = currency === 'USD' ? Math.ceil(withIva) : Math.ceil(withIva * fx);
	}
	let floorApplied = false;
	const floor = Number(ctx.floorUsd);
	if (floor > 0) {
		const fp = currency === 'USD' ? Math.ceil(floor) : Math.ceil(floor * fx);
		if (fp > price) { price = fp; floorApplied = true; }
	}
	return { price, currency, mode, pct, pctSource, floorApplied, breakdown: mlBreakdownAt(price, currency, cost, iva, fx, fees, profit) };
}
