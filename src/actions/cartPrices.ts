import { supabase } from '../supabase/client';
import type { ServerPrice } from '../store/cart.store';

export interface CartPriceInput {
	variantId: string;
	quantity: number;
	isExtra?: boolean;
	extraSource?: 'product' | 'category' | null;
}

/**
 * Precio y stock actuales de las variantes del carrito, calculados por el
 * servidor con la misma fórmula con la que después cobra (rf_cart_lines:
 * rf_sale_price + descuento de extra si el producto es de verdad un extra de
 * lo que hay en el carrito).
 */
export const getCartPrices = async (
	items: CartPriceInput[]
): Promise<Record<string, ServerPrice>> => {
	if (items.length === 0) return {};
	const out: Record<string, ServerPrice> = {};
	const r2 = (n: unknown) => Math.round(Number(n) * 100) / 100;

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase as any).rpc('get_cart_prices_v2', {
		p_items: items.map(i => ({
			variant_id: i.variantId,
			quantity: i.quantity,
			is_extra: i.isExtra === true,
			extra_source: i.isExtra ? i.extraSource ?? null : null,
		})),
	});

	if (!error) {
		for (const row of (data ?? []) as {
			variant_id: string;
			price: number;
			list_price: number;
			discount_percent: number;
			stock: number;
		}[]) {
			out[row.variant_id] = {
				price: r2(row.price),
				stock: Number(row.stock) || 0,
				listPrice: r2(row.list_price),
				discountPercent: Number(row.discount_percent) || 0,
			};
		}
		return out;
	}

	// Respaldo: la versión vieja (sin descuento de extras).
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data: d1, error: e1 } = await (supabase as any).rpc('get_cart_prices', {
		p_variant_ids: items.map(i => i.variantId),
	});
	if (e1) throw new Error(e1.message);
	for (const row of (d1 ?? []) as { variant_id: string; price: number; stock: number }[]) {
		out[row.variant_id] = { price: r2(row.price), stock: Number(row.stock) || 0 };
	}
	return out;
};
