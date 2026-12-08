/* ======================================================================= */
/*  Google Tag Manager — eventos al dataLayer (pedido del cliente 08/12/2026) */
/*                                                                          */
/*  GTM (GTM-KGSMNJGP) se carga en index.html. Acá sólo se EMPUJAN datos;    */
/*  qué se hace con ellos (GA4, Ads, etc.) se configura en el contenedor.    */
/*                                                                          */
/*  Eventos:                                                                 */
/*    cupon_aplicado      -> apply_coupon devolvió valid:true [checkout]     */
/*    adicional_agregado  -> se sumó algo desde "Sumá a tu compra"           */
/*    purchase            -> compra confirmada (formato estándar GA4)        */
/*    sign_up             -> alta de cuenta (mismo momento que Meta)         */
/*                                                                          */
/*  Seguridad / privacidad:                                                  */
/*   - Son sólo informativos: el total y los descuentos los calcula SIEMPRE  */
/*     el servidor; tocar el dataLayer no cambia nada de lo que se cobra.    */
/*   - Cero datos personales (ni nombre, ni mail, ni teléfono).              */
/*   - Los cupones PERSONALES (bienvenida, reseña, carrito abandonado) son   */
/*     de un solo uso y están atados a un mail: de esos sólo se manda el     */
/*     TIPO, nunca el código. El código sólo viaja en cupones de campaña.    */
/* ======================================================================= */

declare global {
	interface Window {
		dataLayer?: unknown[];
	}
}

export type CouponKind = 'bienvenida' | 'resena' | 'carrito_abandonado' | 'otro';

/**
 * Tipo de cupón según cómo lo genera el servidor:
 *  BIENVENIDA-xxxx  (signup promo, coupons.kind='welcome')
 *  RESENA-xxxx      (premio por reseña, kind='review')
 *  VOLVE-xxxx       (recuperación de carrito, edge abandoned-cart-recovery)
 * Todo lo demás es un cupón de campaña cargado a mano en el panel.
 */
export const couponKind = (code: string | null | undefined): CouponKind | '' => {
	const c = (code ?? '').trim().toUpperCase();
	if (!c) return '';
	if (c.startsWith('BIENVENIDA-')) return 'bienvenida';
	if (c.startsWith('RESENA-')) return 'resena';
	if (c.startsWith('VOLVE-')) return 'carrito_abandonado';
	return 'otro';
};

/** Código que se puede mandar: el de campaña tal cual; los personales, enmascarados. */
const publicCouponCode = (code: string | null | undefined): string => {
	const c = (code ?? '').trim().toUpperCase();
	const kind = couponKind(c);
	if (!kind) return '';
	return kind === 'otro' ? c : kind.toUpperCase();
};

const round2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

const push = (data: Record<string, unknown>): void => {
	if (typeof window === 'undefined') return;
	try {
		window.dataLayer = window.dataLayer || [];
		window.dataLayer.push(data);
	} catch {
		/* nunca romper la tienda por analítica */
	}
};

/** sessionStorage "una vez por clave" (tolerante a modo privado). */
const once = (key: string): boolean => {
	try {
		if (sessionStorage.getItem(key)) return false;
		sessionStorage.setItem(key, '1');
	} catch {
		/* sin sessionStorage seguimos: peor caso, un evento duplicado */
	}
	return true;
};

/**
 * 1) Cupón aplicado con éxito. El checkout revalida el cupón solo (al cambiar
 * el medio de pago o el carrito): se manda UNA vez por código y sesión.
 */
export const dlCouponApplied = (p: {
	code: string | null | undefined;
	discountUsd: number;
	cartValueUsd: number;
	freeShipping?: boolean;
}): void => {
	const kind = couponKind(p.code);
	if (!kind) return;
	if (!once(`dl_coupon_${(p.code ?? '').toUpperCase()}`)) return;
	push({
		event: 'cupon_aplicado',
		coupon_code: publicCouponCode(p.code),
		coupon_type: kind,
		discount_usd: round2(p.discountUsd),
		cart_value_usd: round2(p.cartValueUsd),
		free_shipping: p.freeShipping === true,
		currency: 'USD',
	});
};

/** 2) Producto sumado desde "Sumá a tu compra". */
export const dlExtraAdded = (p: {
	variantId: string;
	productId?: string | null;
	name: string;
	discountPercent: number;
	priceUsd: number;
	origin?: string | null;
}): void =>
	push({
		event: 'adicional_agregado',
		item_id: p.variantId,
		product_id: p.productId ?? undefined,
		item_name: p.name,
		discount_percent: Number(p.discountPercent) || 0,
		price_usd: round2(p.priceUsd),
		extra_origin: p.origin ?? undefined,
		currency: 'USD',
	});

/**
 * 3) Compra — evento estándar GA4 `purchase` (GA lo reconoce sin configurar
 * nada extra). Deduplicado por orden: refrescar la página de gracias no suma.
 */
export const dlPurchase = (p: {
	orderId: string | number;
	valueUsd: number;
	shippingUsd?: number;
	discountUsd?: number;
	couponCode?: string | null;
	paymentMethod?: string | null;
	items: { id: string; name: string; price: number; quantity: number; isExtra?: boolean }[];
}): void => {
	if (!once(`dl_purchase_${p.orderId}`)) return;
	const kind = couponKind(p.couponCode);
	// GA4 recomienda limpiar el ecommerce anterior antes de un evento nuevo.
	push({ ecommerce: null });
	push({
		event: 'purchase',
		coupon: publicCouponCode(p.couponCode),
		coupon_type: kind || 'ninguno',
		payment_type: p.paymentMethod ?? undefined,
		ecommerce: {
			transaction_id: String(p.orderId),
			value: round2(p.valueUsd),
			currency: 'USD',
			shipping: round2(p.shippingUsd),
			discount: round2(p.discountUsd),
			coupon: publicCouponCode(p.couponCode),
			items: p.items.map(i => ({
				item_id: i.id,
				item_name: i.name,
				price: round2(i.price),
				quantity: Number(i.quantity) || 1,
				item_category5: i.isExtra ? 'adicional' : undefined,
			})),
		},
	});
};

/** 4) Alta de cuenta (estándar GA4). */
export const dlSignUp = (method = 'registro_web'): void => push({ event: 'sign_up', method });
