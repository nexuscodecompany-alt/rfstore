import { LuMinus, LuPlus } from 'react-icons/lu';
import toast from 'react-hot-toast';
import { formatMoney, formatPrice } from '../../helpers';
import { useCartStore } from '../../store/cart.store';

export interface ICartItem {
	variantId: string;
	productId: string;
	name: string;
	color: string;
	storage: string;
	price: number;
	quantity: number;
	image: string;
	source?: 'local' | 'cdr';
	externalCode?: string | null;
	/**
	 * Producto manual habilitado para compra online. Los items guardados en el
	 * carrito ANTES de esta función no lo traen (undefined = por consulta), así
	 * que un carrito viejo nunca pasa a pagarse online por accidente.
	 */
	onlinePayment?: boolean;
	stock?: number;
	/**
	 * Entró como "extra del checkout" (venta cruzada), no porque el cliente lo
	 * haya buscado. Es dato de atribución: viaja hasta order_items.is_extra para
	 * poder medir cuánto factura el módulo. Si el panel le puso descuento a los
	 * extras, el servidor lo aplica SÓLO si el producto es de verdad un extra de
	 * lo que hay en el carrito (rf_cart_lines); el navegador no decide precios.
	 */
	isExtra?: boolean;
	/** Qué regla lo trajo: los del producto o los de la categoría. */
	extraSource?: 'product' | 'category';
	/**
	 * Precio de lista y % de descuento de extra, tal como los calculó el
	 * servidor (get_cart_prices_v2 / get_checkout_extras). Sólo para mostrar el
	 * tachado: lo que se cobra lo vuelve a calcular el servidor al crear la orden.
	 */
	listPrice?: number;
	extraDiscountPercent?: number;
}

interface Props {
	item: ICartItem;
}

export const CartItem = ({ item }: Props) => {
	const removeItem = useCartStore(state => state.removeItem);
	const updateQuantity = useCartStore(state => state.updateQuantity);

	const maxStock = item.stock ?? Infinity;
	const atMax = item.quantity >= maxStock;

	const increment = () => {
		if (atMax) {
			toast.error(
				maxStock === 1
					? 'Solo queda 1 disponible'
					: `Solo quedan ${maxStock} disponibles`,
				{ position: 'bottom-right' }
			);
			return;
		}
		updateQuantity(item.variantId, item.quantity + 1);
	};

	const decrement = () => {
		if (item.quantity > 1) {
			updateQuantity(item.variantId, item.quantity - 1);
		}
	};

	return (
		<li className='flex justify-between items-center gap-5'>
			<div className='flex'>
				<img
					src={item.image}
					alt={item.name}
					className='w-20 h-20 object-contain'
				/>
			</div>

			<div className='flex-1 space-y-3'>
				<div className='flex justify-between'>
					<p className='font-semibold'>{item.name}</p>
					<div className='mt-1 text-right'>
						{(item.extraDiscountPercent ?? 0) > 0 && item.listPrice ? (
							<>
								<p className='text-[11px] text-gray-400 line-through'>
									{formatMoney(item.listPrice)}
								</p>
								<p className='text-sm font-semibold text-emerald-700'>
									{formatMoney(item.price)}
								</p>
								<p className='text-[10px] font-semibold text-emerald-700'>
									-{Number((item.extraDiscountPercent ?? 0).toFixed(1))}% por sumarlo
								</p>
							</>
						) : (
							<p className='text-sm font-medium text-gray-600'>
								{formatPrice(item.price)}
							</p>
						)}
					</div>
				</div>

				<div className='flex gap-4'>
					<div className='flex items-center gap-5 px-2 py-1 border border-slate-200 w-fit rounded-full'>
						<button
							onClick={decrement}
							disabled={item.quantity === 1}
						>
							<LuMinus size={15} />
						</button>
						<span className='text-slate-500 text-sm'>
							{item.quantity}
						</span>
						<button onClick={increment} disabled={atMax}>
							<LuPlus size={15} />
						</button>
					</div>

					<button
						className='underline font-medium text-[10px]'
						onClick={() => removeItem(item.variantId)}
					>
						Eliminar
					</button>
				</div>
			</div>
		</li>
	);
};
