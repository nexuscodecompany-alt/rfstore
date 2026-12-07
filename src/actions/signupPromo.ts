import { supabase } from '../supabase/client';
import { getCartAnonId } from '../hooks/useCartTracking';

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
	/** Validez del cupón en horas (desde que lo pide). 0 = no vence. Pisa a valid_days. */
	valid_hours?: number;
	/** Config vieja (días). */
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
	valid_hours: 0,
	valid_days: 0,
	payment_methods: ['transfer', 'deposit', 'mercadopago', 'placetopay'],
	start_from: null,
	title: '¡Tu primera compra tiene premio!',
	text: 'Dejanos tu mail y te damos hasta USD 30 de descuento en tu primera compra.',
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

/** Horas de validez de la config (valid_hours, o la vieja en días). */
export const promoValidHours = (c: Pick<SignupPromoConfig, 'valid_hours' | 'valid_days'>): number =>
	c.valid_hours != null ? Math.max(0, Number(c.valid_hours) || 0) : Math.max(0, Number(c.valid_days) || 0) * 24;

/** Último cupón pedido desde el popup (para la cuenta regresiva y el checkout). */
export const CLAIMED_COUPON_STORAGE = 'rf_welcome_coupon_claimed';

export const readClaimedCoupon = (): WelcomeCoupon | null => {
	try {
		const raw = localStorage.getItem(CLAIMED_COUPON_STORAGE);
		if (!raw) return null;
		const c = JSON.parse(raw) as WelcomeCoupon;
		if (c.expires_at && new Date(c.expires_at).getTime() <= Date.now()) return null;
		return c;
	} catch {
		return null;
	}
};

/** Ya se usó en una compra: que el checkout no lo vuelva a sugerir. */
export const forgetClaimedCoupon = (code: string | null | undefined) => {
	try {
		const c = readClaimedCoupon();
		if (code && c && c.code.toUpperCase() === code.toUpperCase()) localStorage.removeItem(CLAIMED_COUPON_STORAGE);
	} catch {
		/* sin localStorage */
	}
};

/**
 * Popup sin registro: el visitante deja el mail y el servidor le emite el
 * cupón (y se lo manda por mail). Devuelve el cupón o el motivo del rechazo.
 */
export const claimWelcomeByEmail = async (
	email: string
): Promise<{ ok: true; coupon: WelcomeCoupon; mailed: boolean } | { ok: false; error: string }> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase as any).functions.invoke('signup-promo-claim', {
		// anon_id: el mismo id del carrito de visitante, para asociarle este mail
		// (así le llega el aviso de carrito abandonado sin tener cuenta).
		body: { email, anon_id: getCartAnonId() },
	});
	if (error || !data) return { ok: false, error: 'No pudimos generar tu cupón. Probá de nuevo.' };
	if (!data.ok) return { ok: false, error: data.error ?? 'No pudimos generar tu cupón.' };
	const coupon: WelcomeCoupon = {
		code: data.code,
		percent: Number(data.percent) || 0,
		expires_at: data.expires_at ?? null,
		payment_methods: data.payment_methods ?? null,
		min_order_usd: data.min_order_usd ?? null,
		max_discount_usd: data.max_discount_usd ?? null,
	};
	try {
		localStorage.setItem(CLAIMED_COUPON_STORAGE, JSON.stringify(coupon));
	} catch {
		/* nada */
	}
	return { ok: true, coupon, mailed: !!data.mailed };
};

/**
 * Cupón de bienvenida vigente para sugerir en el checkout: el de la cuenta (o
 * el pedido con su mail) y, si no, el que pidió desde el popup en este
 * navegador (apply_coupon igual valida que sea su primera compra).
 */
export const getMyWelcomeCoupon = async (): Promise<WelcomeCoupon | null> => {
	try {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const { data, error } = await (supabase as any).rpc('get_my_welcome_coupon');
		if (error || !data) return readClaimedCoupon();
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

/** "Compras desde USD 100. Hasta USD 30. Válido por 24 horas. No acumulable." */
export const promoConditionsText = (c: {
	min_order_usd?: number | null;
	max_discount_usd?: number | null;
	valid_hours?: number | null;
	valid_days?: number | null;
	payment_methods?: PromoPaymentMethod[] | null;
}, opts: { includeMax?: boolean } = {}): string => {
	const parts: string[] = [];
	if (c.min_order_usd && c.min_order_usd > 0) parts.push(`Compras desde USD ${c.min_order_usd}.`);
	if (opts.includeMax !== false && c.max_discount_usd && c.max_discount_usd > 0) parts.push(`Descuento máximo USD ${c.max_discount_usd}.`);
	// valid_hours definido (aunque sea 0 = no vence) manda sobre la config vieja en días.
	const horas = c.valid_hours != null ? Math.max(0, c.valid_hours) : c.valid_days && c.valid_days > 0 ? c.valid_days * 24 : 0;
	if (horas > 0) {
		parts.push(
			horas % 24 === 0 && horas > 24
				? `Válido por ${horas / 24} días.`
				: `Válido por ${horas} ${horas === 1 ? 'hora' : 'horas'}.`
		);
	}
	const m = promoMethodsLabel(c.payment_methods);
	if (m) parts.push(`Sólo ${m}.`);
	parts.push('No acumulable.');
	return parts.join(' ');
};
