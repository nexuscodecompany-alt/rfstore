/**
 * Descuento por sumar productos, tal como lo calculó el servidor
 * (rf_cart_lines): sólo lo que se sumó desde las recomendaciones lleva el %,
 * y nunca el producto principal (lo que el cliente eligió desde la tienda). Cada ítem del carrito ya trae `price` (con descuento) y `listPrice`
 * (sin descuento), así que acá sólo se suma para MOSTRARLO. El cobro lo
 * recalcula siempre el servidor.
 */
export interface BundleLine {
	price: number;
	quantity: number;
	listPrice?: number;
	extraDiscountPercent?: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export const bundleSummary = (items: BundleLine[]) => {
	let listSubtotal = 0;
	let subtotal = 0;
	let pct = 0;
	for (const i of items) {
		const list = i.listPrice && i.listPrice > 0 ? i.listPrice : i.price;
		listSubtotal += list * i.quantity;
		subtotal += i.price * i.quantity;
		if ((i.extraDiscountPercent ?? 0) > pct) pct = i.extraDiscountPercent ?? 0;
	}
	const bundleUsd = r2(Math.max(0, listSubtotal - subtotal));
	return {
		/** Suma a precio de lista (sin descuento por sumar). */
		listSubtotal: r2(listSubtotal),
		/** Suma con el descuento por sumar productos. */
		subtotal: r2(subtotal),
		bundleUsd,
		/** % configurado (para el texto "Descuento por sumar productos (5%)"). */
		bundlePct: bundleUsd > 0 ? Number(pct.toFixed(1)) : 0,
	};
};
