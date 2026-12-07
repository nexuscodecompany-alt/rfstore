import { FiPlus } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { Link } from 'react-router-dom';
import { VariantProduct } from '../../interfaces';
import { canBuyOnline, compareAtFor, formatPrice, salePrice } from '../../helpers';
import { Tag } from '../shared/Tag';
import { useCartStore } from '../../store/cart.store';
import { useCompareAtConfig, usePaymentsEnabled, usePricingConfig } from '../../hooks';
import toast from 'react-hot-toast';
import { trackAddToCart } from '../../lib/pixel';
import { InstallmentsInfo } from '../shared/InstallmentsInfo';

const WHATSAPP_NUMBER = '59898732327';
const whatsappLinkFor = (productName: string) =>
	`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
		`Hola, me interesa el producto "${productName}". ¿Está disponible?`
	)}`;

interface Props {
	/** id del producto (products.id). Es el content_id que se manda a Meta. */
	id: string;
	img: string;
	name: string;
	price: number;
	slug: string;
	variants: VariantProduct[];
	brandName?: string;
	categoryName?: string;
	source?: 'local' | 'cdr';
	externalCode?: string | null;
	/** Producto manual habilitado para compra online desde el panel. */
	onlinePayment?: boolean;
	/**
	 * Margen manual del producto (products.margin_override_percent). Si viene,
	 * pisa el margen por tramo. Null/undefined = precio automático de siempre.
	 */
	marginOverride?: number | null;
	/** Piso PVP de la marca (products.web_price_floor_usd). */
	priceFloor?: number | null;
}

export const CardProduct = ({
	id,
	img,
	name,
	price,
	slug,
	variants,
	brandName,
	categoryName,
	source,
	externalCode,
	onlinePayment,
	marginOverride,
	priceFloor,
}: Props) => {
	const addItem = useCartStore(state => state.addItem);
	const { enabled: paymentsEnabled } = usePaymentsEnabled();
	const pricing = usePricingConfig();
	const compareAtCfg = useCompareAtConfig();

	const selectedVariant = variants[0];

	const displayPrice = variants.length
		? Math.min(...variants.map(v => salePrice(v.price, pricing, marginOverride, priceFloor)))
		: salePrice(price, pricing, marginOverride, priceFloor);

	// Precio "antes" tachado (sólo vidriera; no cambia lo que se cobra).
	const compareAt = compareAtFor(id, displayPrice, compareAtCfg);

	const stock = selectedVariant?.stock || 0;
	const isOutOfStock = stock === 0;
	const buyOnline = canBuyOnline(
		{ source, online_payment: onlinePayment },
		paymentsEnabled
	);

	const handleAddClick = (e: React.MouseEvent<HTMLButtonElement>) => {
		e.preventDefault();
		e.stopPropagation();

		if (selectedVariant && selectedVariant.stock > 0) {
			addItem({
				variantId: selectedVariant.id,
				productId: id,
				name,
				image: img,
				color: '',
				storage: '',
				price: salePrice(selectedVariant.price, pricing, marginOverride, priceFloor),
				quantity: 1,
				source: source ?? 'local',
				externalCode: externalCode ?? null,
				onlinePayment: onlinePayment === true,
				stock: selectedVariant.stock,
			});
			trackAddToCart({
				// content_id = id del producto (igual que en el feed del catálogo).
				id,
				name,
				price: salePrice(selectedVariant.price, pricing, marginOverride, priceFloor),
				quantity: 1,
			});
			toast.success('Producto añadido al carrito', {
				position: 'bottom-right',
			});
		} else {
			toast.error('Producto agotado', {
				position: 'bottom-right',
			});
		}
	};

	return (
		<div className='group relative flex flex-col bg-white border border-ink-200/70 rounded-xl overflow-hidden shadow-card hover:shadow-card-hover hover:-translate-y-1 hover:border-brand-200 transition-all duration-300'>
			{/* BADGES */}
			<div className='absolute top-3 left-3 z-10 flex flex-col gap-1.5'>
				{isOutOfStock && <Tag contentTag='agotado' />}
				{buyOnline && (
					<span className='bg-emerald-600 text-white text-[10px] font-semibold px-2 py-1 rounded-full uppercase tracking-wide'>
						Pago online
					</span>
				)}
			</div>

			{/* IMAGEN */}
			<Link
				to={`/producto/${slug}`}
				className='relative block aspect-square overflow-hidden bg-white'
			>
				<img
					src={img}
					alt={name}
					loading='lazy'
					className='relative h-full w-full object-contain p-3 transition-transform duration-500 ease-out group-hover:scale-105'
				/>
			</Link>

			{/* INFO */}
			<div className='flex flex-1 flex-col gap-2 p-4'>
				{(brandName || categoryName) && (
					<p className='line-clamp-1 text-[10px] font-semibold tracking-wider uppercase text-brand-700'>
						{brandName || ''}
						{brandName && categoryName ? ' · ' : ''}
						{categoryName || ''}
					</p>
				)}

				<Link to={`/producto/${slug}`}>
					<h3 className='text-sm font-semibold text-ink-900 line-clamp-2 min-h-[2.5rem] hover:text-brand-700 transition-colors'>
						{name}
					</h3>
				</Link>

				<div className='flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 pt-1'>
					{compareAt && (
						<span className='whitespace-nowrap text-xs text-ink-400 line-through'>
							{formatPrice(compareAt.before)}
						</span>
					)}
					<p className='whitespace-nowrap text-base font-bold text-ink-900'>
						{formatPrice(displayPrice)}
					</p>
					{compareAt && (
						<span className='rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white'>
							-{compareAt.percent}%
						</span>
					)}
					<span className='text-[10px] text-ink-500 font-medium'>
						IVA incluido
					</span>
				</div>
				{buyOnline && <InstallmentsInfo price={displayPrice} variant='compact' />}

				{/* CTA: agregar al carrito si se vende online, WhatsApp si es por consulta */}
				<div className='mt-auto pt-3'>
					{buyOnline ? (
						<button
							onClick={handleAddClick}
							disabled={isOutOfStock}
							className='w-full inline-flex items-center justify-center gap-1.5 whitespace-nowrap bg-ink-900 text-white text-xs font-semibold rounded-lg py-2.5 hover:bg-brand-600 transition-colors disabled:bg-ink-300 disabled:cursor-not-allowed'
						>
							<FiPlus size={16} className='shrink-0' />
							{isOutOfStock ? (
								'Agotado'
							) : (
								<>
									<span className='sm:hidden'>Agregar</span>
									<span className='hidden sm:inline'>Agregar al carrito</span>
								</>
							)}
						</button>
					) : (
						<a
							href={whatsappLinkFor(name)}
							target='_blank'
							rel='noopener noreferrer'
							onClick={e => e.stopPropagation()}
							className='w-full inline-flex items-center justify-center gap-1.5 whitespace-nowrap bg-[#25D366] text-white text-xs font-semibold rounded-lg py-2.5 hover:bg-[#1ebe5d] transition-colors'
						>
							<FaWhatsapp size={16} className='shrink-0' />
							<span className='sm:hidden'>Consultar</span>
							<span className='hidden sm:inline'>Consultar por WhatsApp</span>
						</a>
					)}
				</div>
			</div>
		</div>
	);
};
