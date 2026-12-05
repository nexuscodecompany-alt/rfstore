import { useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { getCartPrices } from '../actions/cartPrices';
import { useCartStore } from '../store/cart.store';

/**
 * Precios del carrito al día con el servidor (rf_cart_lines), que es quien
 * decide el descuento por sumar: cada producto agregado desde las
 * recomendaciones lleva 5% (o lo que se configure), salvo el más caro del
 * carrito, que siempre va a precio lleno. Por eso al sumar, sacar o cambiar cantidades hay que
 * recalcular TODO el carrito, no sólo lo que se agregó.
 *
 * Se usa en el carrito lateral y en el checkout, así lo que ve el cliente en
 * los dos lados es lo mismo que se le cobra.
 */
export const useCartPriceSync = ({ notifyOnFirstSync = false } = {}) => {
	const cartItems = useCartStore(state => state.items);
	const applyServerPrices = useCartStore(state => state.applyServerPrices);
	const syncedKey = useRef('');

	const cartKey = cartItems
		.map(i => `${i.variantId}:${i.isExtra ? 1 : 0}:${i.quantity}`)
		.sort()
		.join('|');

	useEffect(() => {
		if (cartItems.length === 0 || syncedKey.current === cartKey) return;
		const firstSync = syncedKey.current === '';
		// Cambios de cantidad seguidos (+ + +): una sola consulta.
		const t = setTimeout(() => {
			syncedKey.current = cartKey;
			const before = cartItems.map(i => ({ id: i.variantId, name: i.name, price: i.price }));
			getCartPrices(
				cartItems.map(i => ({
					variantId: i.variantId,
					quantity: i.quantity,
					isExtra: i.isExtra === true,
					extraSource: i.extraSource ?? null,
				}))
			)
				.then(prices => {
					// El carrito cambió mientras tanto: el próximo efecto recalcula.
					const nowKey = useCartStore
						.getState()
						.items.map(i => `${i.variantId}:${i.isExtra ? 1 : 0}:${i.quantity}`)
						.sort()
						.join('|');
					if (nowKey !== cartKey) return;
					const changed = before.filter(
						i => prices[i.id] && prices[i.id].price > 0 && Math.abs(prices[i.id].price - i.price) >= 0.01
					);
					applyServerPrices(prices);
					// El aviso sólo al entrar al checkout: después los cambios los
					// provoca el mismo cliente y ya los ve en pantalla.
					if (notifyOnFirstSync && firstSync && changed.length > 0) {
						toast(
							`Actualizamos el precio de ${changed.length === 1 ? changed[0].name : `${changed.length} productos`} de tu carrito.`,
							{ icon: 'ℹ️' }
						);
					}
				})
				// Si falla, se sigue con el precio guardado: el servidor igual cobra el real.
				.catch(e => console.warn('get_cart_prices:', e));
		}, firstSync ? 0 : 250);
		return () => clearTimeout(t);
		// cartItems entra por cartKey (sólo importa qué hay y cuánto).
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [cartKey, applyServerPrices, notifyOnFirstSync]);
};
