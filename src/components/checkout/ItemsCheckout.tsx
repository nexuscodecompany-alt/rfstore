import { HiOutlineTrash } from 'react-icons/hi';
import { formatMoney } from '../../helpers';
import { useCartStore } from '../../store/cart.store';
import { useCheckoutShippingStore } from '../../store/checkoutShipping.store';
import { CheckoutExtras } from './CheckoutExtras';
import { bundleSummary } from '../../helpers/bundleDiscount';

export const ItemsCheckout = () => {
	const cartItems = useCartStore(state => state.items);
	const totalAmount = useCartStore(state => state.totalAmount);
	const removeItem = useCartStore(state => state.removeItem);
	const shippingLabel = useCheckoutShippingStore(s => s.shippingLabel);
	const discountUsd = useCheckoutShippingStore(s => s.discountUsd);
	const couponCode = useCheckoutShippingStore(s => s.couponCode);
	const grandTotalUsd = useCheckoutShippingStore(s => s.grandTotalUsd);
	const couponActive = useCheckoutShippingStore(s => s.couponActive) === true;
	// Con cupón, los productos van a precio de lista (no se acumulan).
	const bundle = bundleSummary(cartItems);
	const bundleUsd = couponActive ? 0 : bundle.bundleUsd;

	// Total real a pagar: lo calcula el formulario (subtotal + envío - descuento).
	// Si todavía no se calculó (flujo cotización), caemos al subtotal del carrito.
	const total = grandTotalUsd ?? (couponActive ? bundle.listSubtotal : totalAmount);

	return (
		<div>
			<ul className='space-y-5'>
				{cartItems.map(item => (
					<li
						key={item.variantId}
						className='flex justify-between items-center gap-5'
					>
						<div className='flex relative border border-stone-300 bg-stone-200 rounded-md'>
							<img
								src={item.image}
								alt={item.name}
								className='w-20 h-20 object-contain'
							/>
							<span className='w-5 h-5 rounded-full bg-gray-500 text-white flex items-center justify-center text-xs absolute -right-1 -top-2 font-medium'>
								{item.quantity}
							</span>
						</div>

						<div className='flex-1 space-y-3'>
							<div className='flex justify-between'>
								<p className='font-semibold'>{item.name}</p>
								<div className='flex items-start gap-2'>
									{!couponActive && (item.extraDiscountPercent ?? 0) > 0 && item.listPrice ? (
										<div className='mt-1 text-right'>
											<p className='text-[11px] text-gray-400 line-through'>
												{formatMoney(item.listPrice)}
											</p>
											<p className='text-sm font-semibold text-emerald-700'>
												{formatMoney(item.price)}
											</p>
											<p className='text-[10px] font-semibold text-emerald-700'>
												-{Number((item.extraDiscountPercent ?? 0).toFixed(1))}% por sumarlo
											</p>
										</div>
									) : (
										<p className='text-sm font-medium text-gray-600 mt-1'>
											{formatMoney(couponActive ? item.listPrice ?? item.price : item.price)}
										</p>
									)}
									<button
										type='button'
										onClick={() => removeItem(item.variantId)}
										className='p-1 text-gray-400 hover:text-red-600 transition-colors'
										aria-label={`Quitar ${item.name} del carrito`}
										title='Quitar del carrito'
									>
										<HiOutlineTrash size={18} />
									</button>
								</div>
							</div>
						</div>
					</li>
				))}
			</ul>

			<div className='mt-4 space-y-3 px-1'>
				<div className='flex justify-between text-sm text-gray-600'>
					<p>Subtotal</p>
					<p>{formatMoney(bundle.listSubtotal)}</p>
				</div>
				{bundleUsd > 0 && (
					<div className='flex justify-between text-sm text-emerald-700'>
						<p>Descuento por sumar productos ({bundle.bundlePct}%)</p>
						<p>- {formatMoney(bundleUsd)}</p>
					</div>
				)}
				<div className='flex justify-between text-sm text-gray-600'>
					<p>Envío</p>
					<p className='uppercase'>{shippingLabel}</p>
				</div>
				{discountUsd > 0 && (
					<div className='flex justify-between text-sm text-emerald-700'>
						<p>Descuento{couponCode ? ` (${couponCode})` : ''}</p>
						<p>- {formatMoney(discountUsd)}</p>
					</div>
				)}
				<div className='flex justify-between font-semibold text-lg border-t border-gray-200 pt-3'>
					<p>Total:</p>
					<p>{formatMoney(total)}</p>
				</div>
			</div>

			{/* Venta cruzada, JUSTO debajo del total: el cliente ya vio lo que va a
			    pagar y todavía no eligió cómo. Agregar acá actualiza el total de
			    arriba en el momento. */}
			<div className='mt-6'>
				<CheckoutExtras limit={4} />
			</div>
		</div>
	);
};
