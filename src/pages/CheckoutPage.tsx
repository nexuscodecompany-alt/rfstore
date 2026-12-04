import { Link } from 'react-router-dom';
import { useCartStore } from '../store/cart.store';
import { FormCheckout } from '../components/checkout/FormCheckout';
import { CdrCheckoutForm } from '../components/checkout/CdrCheckoutForm';
import { ItemsCheckout } from '../components/checkout/ItemsCheckout';
import { ScrollToTop } from '../components/shared/ScrollToTop';
import { useUser, usePaymentsEnabled } from '../hooks';
import { canBuyOnline } from '../helpers';
import { Loader } from '../components/shared/Loader';
import { useEffect, useRef } from 'react';
import { trackInitiateCheckout } from '../lib/pixel';
import { getCartPrices } from '../actions';
import toast from 'react-hot-toast';

export const CheckoutPage = () => {
	const totalItems = useCartStore(state => state.totalItemsInCart);
	const cartItems = useCartStore(state => state.items);
	const totalAmount = useCartStore(state => state.totalAmount);
	const { enabled: paymentsEnabled } = usePaymentsEnabled();
	// "Comprable online" ya no es sólo CDR: también los manuales que el admin
	// habilitó con pago online. El checkout con pasarela sólo aparece si TODO el
	// carrito lo es; si se mezcla con productos por consulta, va a cotización.
	const isOnline = (i: (typeof cartItems)[number]) =>
		canBuyOnline(
			{ source: i.source, online_payment: i.onlinePayment },
			paymentsEnabled
		);
	const allOnline = cartItems.length > 0 && cartItems.every(isOnline);
	const anyOnline = cartItems.some(isOnline);
	const mixed = anyOnline && !allOnline;

	const { isLoading } = useUser();

	// Meta Pixel: InitiateCheckout una sola vez al entrar con carrito cargado.
	const checkoutTracked = useRef(false);
	useEffect(() => {
		if (checkoutTracked.current || cartItems.length === 0) return;
		checkoutTracked.current = true;
		trackInitiateCheckout(
			cartItems.map(i => ({
				// content_id = id del producto (igual que en el feed del catálogo).
				id: i.productId,
				quantity: i.quantity,
				price: i.price,
			})),
			totalAmount
		);
	}, [cartItems, totalAmount]);

	// Precios al día: el carrito guarda el precio del momento en que se agregó
	// cada producto. Al entrar se reemplaza por el que va a cobrar el servidor,
	// así el total, el envío gratis (desde USD 150) y lo cobrado coinciden.
	const applyServerPrices = useCartStore(state => state.applyServerPrices);
	// Se recalcula cada vez que cambia QUÉ hay en el carrito (no la cantidad):
	// sacar el producto principal le quita el descuento a su extra, y sumar un
	// extra desde el checkout se lo da.
	const syncedKey = useRef('');
	const cartKey = cartItems
		.map(i => `${i.variantId}:${i.isExtra ? 1 : 0}`)
		.sort()
		.join('|');
	useEffect(() => {
		if (cartItems.length === 0 || syncedKey.current === cartKey) return;
		const firstSync = syncedKey.current === '';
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
				const changed = before.filter(
					i => prices[i.id] && prices[i.id].price > 0 && Math.abs(prices[i.id].price - i.price) >= 0.01
				);
				applyServerPrices(prices);
				// El aviso sólo al entrar: después los cambios los provoca el
				// mismo cliente (agrega o saca un extra) y ya los ve en pantalla.
				if (firstSync && changed.length > 0) {
					toast(
						`Actualizamos el precio de ${changed.length === 1 ? changed[0].name : `${changed.length} productos`} de tu carrito.`,
						{ icon: 'ℹ️' }
					);
				}
			})
			// Si falla, se sigue con el precio guardado: el servidor igual cobra el real.
			.catch(e => console.warn('get_cart_prices:', e));
	}, [cartItems, cartKey, applyServerPrices]);

	if (isLoading) return <Loader />;

	return (
		<div
			style={{
				minHeight: 'calc(100vh - 100px',
			}}
		>
			<ScrollToTop />
			<header className='h-[100px] bg-white text-black flex items-center justify-center flex-col px-10 border-b border-slate-200'>
				<Link to='/' className='self-center md:self-start'>
					<img
						src='/img/img-docs/logoblancorf.jpg'
						alt='Logo de RF Store'
						className='h-14 w-auto'
					/>
				</Link>
			</header>

			<main className='relative flex w-full h-full'>
				{totalItems === 0 ? (
					<div
						className='flex flex-col items-center justify-center w-full gap-5'
						style={{
							height: 'calc(100vh - 100px)',
						}}
					>
						<p className='text-sm font-medium tracking-tight'>Su carro esta vacío</p>
						<Link
							to='/tienda'
							className='py-4 text-xs font-semibold tracking-widest text-white uppercase bg-black rounded-full px-7'
						>
							Empezar a comprar
						</Link>
					</div>
				) : (
					<>
						<div className='w-full md:w-[50%] p-10'>
							{mixed && (
								<div className='bg-yellow-50 border border-yellow-300 p-3 rounded mb-4 text-sm'>
									Tu carrito mezcla productos con pago online y productos por
									consulta. Por ahora generamos cotización por WhatsApp para
									todos. Para pagar online, dejá solo productos marcados como
									"Pago online".
								</div>
							)}
							{allOnline ? <CdrCheckoutForm /> : <FormCheckout />}
						</div>

						<div
							className='bg-stone-100 w-[50%] sticky top-0 right-0 p-10 hidden md:block'
							style={{
								minHeight: 'calc(100vh - 100px)',
							}}
						>
							<ItemsCheckout />
						</div>
					</>
				)}
			</main>
		</div>
	);
};
