import { supabase } from '../supabase/client';

/**
 * Promo de registro: "registrate y tenés X% en tu primera compra".
 *
 * La config vive en app_settings.signup_promo (lectura pública: no hay nada
 * secreto). El cupón lo emite el servidor (claim_signup_coupon): personal, de un
 * solo uso, sólo para cuentas creadas desde que se prendió la promo y sólo si
 * el cliente todavía no compró. apply_coupon vuelve a chequear "primera compra".
 */

export type PromoPaymentMethod = 'transfer' | 'deposit' | 'mercadopago' | 'placetopay';

export interface SignupPromoConfig {
	enabled: boolean;
	percent: number;
	/** Compra mínima (subtotal de productos, USD). 0 = sin mínimo. */
	min_order_usd: number;
	/** Tope del descuento en USD. 0 = sin tope. */
	max_discount_usd: number;
	delay_seconds: number;
	valid_days: number;
	payment_methods: PromoPaymentMethod[];
	/** ISO. Sólo las cuentas creadas desde acá reciben cupón. */
	start_from: string | null;
	title: string;
	text: string;
}

export const DEFAULT_SIGNUP_PROMO: SignupPromoConfig = {
	enabled: false,
	percent: 5,
	min_order_usd: 100,
	max_discount_usd: 30,
	delay_seconds: 10,
	valid_days: 7,
	payment_methods: ['transfer'],
	start_from: null,
	title: '¡Tu primera compra tiene premio!',
	text: 'Suscribite y recibí hasta USD 30 de descuento en tu primera compra.',
};

export const getSignupPromoConfig = async (): Promise<SignupPromoConfig> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase as any)
		.from('app_settings')
		.select('value')
		.eq('key', 'signup_promo')
		.maybeSingle();
	if (error) throw new Error(error.message);
	return { ...DEFAULT_SIGNUP_PROMO, ...(data?.value ?? {}) };
};

export const saveSignupPromoConfig = async (cfg: SignupPromoConfig): Promise<void> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { error } = await (supabase as any)
		.from('app_settings')
		.upsert({ key: 'signup_promo', value: cfg, updated_at: new Date().toISOString() });
	if (error) throw new Error(error.message);
};

export interface WelcomeCoupon {
	code: string;
	percent: number;
	expires_at: string | null;
	payment_methods: PromoPaymentMethod[] | null;
	min_order_usd?: number | null;
	max_discount_usd?: number | null;
}

/** Emite (o devuelve) el cupón del usuario recién registrado. Best-effort. */
export const claimSignupCoupon = async (): Promise<WelcomeCoupon | null> => {
	try {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const { data, error } = await (supabase as any).rpc('claim_signup_coupon');
		if (error || !data?.ok) return null;
		return {
			code: data.code,
			percent: Number(data.percent) || 0,
			expires_at: data.expires_at ?? null,
			payment_methods: data.payment_methods ?? null,
			min_order_usd: data.min_order_usd != null ? Number(data.min_order_usd) : null,
			max_discount_usd: data.max_discount_usd != null ? Number(data.max_discount_usd) : null,
		};
	} catch {
		return null;
	}
};

/** Cupón de bienvenida vigente del usuario logueado (para sugerirlo en el checkout). */
export const getMyWelcomeCoupon = async (): Promise<WelcomeCoupon | null> => {
	try {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const { data, error } = await (supabase as any).rpc('get_my_welcome_coupon');
		if (error || !data) return null;
		return {
			code: data.code,
			percent: Number(data.percent) || 0,
			expires_at: data.expires_at ?? null,
			payment_methods: data.payment_methods ?? null,
			min_order_usd: data.min_order_usd != null ? Number(data.min_order_usd) : null,
			max_discount_usd: data.max_discount_usd != null ? Number(data.max_discount_usd) : null,
		};
	} catch {
		return null;
	}
};

const METHOD_LABEL: Record<PromoPaymentMethod, string> = {
	transfer: 'transferencia bancaria',
	deposit: 'depósito en redes de cobranza',
	mercadopago: 'MercadoPago',
	placetopay: 'tarjeta',
};

/** "pagando por transferencia bancaria" o '' si vale con cualquier medio. */
export const promoMethodsLabel = (methods: PromoPaymentMethod[] | null | undefined): string => {
	if (!methods || methods.length === 0) return '';
	const all: PromoPaymentMethod[] = ['transfer', 'deposit', 'mercadopago', 'placetopay'];
	if (all.every(m => methods.includes(m))) return '';
	return 'pagando por ' + methods.map(m => METHOD_LABEL[m] ?? m).join(' o ');
};

/** Se guarda al registrarse para mostrarle el código al cliente una vez. */
export const WELCOME_COUPON_STORAGE = 'rf_welcome_coupon_new';

/** "Compras desde USD 100. Hasta USD 30. Válido por 7 días. No acumulable." */
export const promoConditionsText = (c: {
	min_order_usd?: number | null;
	max_discount_usd?: number | null;
	valid_days?: number | null;
	payment_methods?: PromoPaymentMethod[] | null;
}, opts: { includeMax?: boolean } = {}): string => {
	const parts: string[] = [];
	if (c.min_order_usd && c.min_order_usd > 0) parts.push(`Compras desde USD ${c.min_order_usd}.`);
	if (opts.includeMax !== false && c.max_discount_usd && c.max_discount_usd > 0) parts.push(`Descuento máximo USD ${c.max_discount_usd}.`);
	if (c.valid_days && c.valid_days > 0) parts.push(`Válido por ${c.valid_days} ${c.valid_days === 1 ? 'día' : 'días'}.`);
	const m = promoMethodsLabel(c.payment_methods);
	if (m) parts.push(`Sólo ${m}.`);
	parts.push('No acumulable.');
	return parts.join(' ');
};
