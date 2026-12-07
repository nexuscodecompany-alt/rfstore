import { useNavigate, useParams } from 'react-router-dom';
import { useOrder } from '../hooks';
import { Loader } from '../components/shared/Loader';
import { IoChevronBack } from 'react-icons/io5';
import { formatDateLong, formatPrice } from '../helpers';
import { useQuery } from '@tanstack/react-query';
import { HiOutlineTruck } from 'react-icons/hi2';
import { deriStatusClass, getOrderTracking } from '../actions/deri';

/** Seguimiento del envío (Deri): sólo aparece cuando el envío ya se generó. */
const OrderTracking = ({ orderId }: { orderId: number }) => {
	const { data: t } = useQuery({
		queryKey: ['order-tracking', orderId],
		queryFn: () => getOrderTracking(orderId),
	});
	if (!t?.tracking_url) return null;
	const fecha = (s: string | null) =>
		s ? new Date(s).toLocaleDateString('es-UY', { weekday: 'short', day: 'numeric', month: 'short' }) : null;
	const desde = fecha(t.delivery_start);
	const hasta = fecha(t.delivery_end);
	return (
		<div className='mt-8 flex flex-col gap-3 rounded-2xl border border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between'>
			<div className='flex items-start gap-3'>
				<HiOutlineTruck size={26} className='mt-0.5 shrink-0' />
				<div>
					<p className='font-semibold'>
						Seguimiento del envío{' '}
						{t.status_name && (
							<span className={`ml-1 rounded-full px-2 py-0.5 text-xs font-semibold ${deriStatusClass(t.status_id)}`}>
								{t.status_name}
							</span>
						)}
					</p>
					{desde && hasta && (
						<p className='text-sm text-slate-600'>
							Entrega prevista: {desde === hasta ? desde : `entre ${desde} y ${hasta}`}
						</p>
					)}
					{t.tracking_code && <p className='text-xs text-slate-500'>Código: {t.tracking_code}</p>}
				</div>
			</div>
			<a
				href={t.tracking_url}
				target='_blank'
				rel='noreferrer'
				className='rounded-full bg-black px-5 py-2 text-center text-sm font-semibold text-white hover:bg-stone-800'
			>
				Seguir mi envío
			</a>
		</div>
	);
};

const tableHeaders = ['Producto', 'Cantidad', 'Total'];

export const OrderUserPage = () => {
	const { id } = useParams<{ id: string }>();

	const { data: order, isLoading } = useOrder(Number(id!));

	const navigate = useNavigate();

	if (isLoading || !order) return <Loader />;

	return (
		<div>
			<div className='flex flex-col justify-between items-center gap-5 md:flex-row md:gap-0'>
				<button
					className='border rounded-full py-2 border-slate-200 px-5 flex items-center justify-center gap-2 text-xs font-medium uppercase tracking-widest hover:bg-stone-100 transition-all'
					onClick={() => navigate(-1)}
				>
					<IoChevronBack size={16} />
					Volver a los pedidos
				</button>
				<div className='flex flex-col items-center gap-1.5'>
					<h1 className='text-3xl font-bold'>Pedido #{id}</h1>
					<p className='text-sm'>
						{formatDateLong(order.created_at)}
					</p>
				</div>
				<div></div>
				<div></div>
			</div>

			<OrderTracking orderId={Number(id)} />

			<div className='flex flex-col mt-10 mb-5 gap-10 overflow-x-auto'>
				<table className='text-sm w-full caption-bottom'>
					<thead>
						<tr>
							{tableHeaders.map((header, index) => (
								<th
									key={index}
									className='h-12 text-center uppercase tracking-wide text-stone-600 font-medium'
								>
									{header}
								</th>
							))}
						</tr>
					</thead>

					<tbody>
						{order.orderItems.map((product: any, index: number) => (
							<tr key={index} className='border-b border-gray-200'>
								<td className='p-4 font-medium tracking-tighter flex gap-3 items-center'>
									<img
										src={product.productImage}
										alt={product.productName}
										className='h-20 w-20 object-contain rounded-lg'
									/>
									<div className='space-y-2'>
										<h3>{product.productName}</h3>
										<p className='text-xs'>
											{product.color_name} / {product.storage}
										</p>
										<p className='text-sm'>
											{formatPrice(product.price)}
										</p>
									</div>
								</td>
								<td className='p-4 font-medium tracking-tighter text-center'>
									{product.quantity}
								</td>
								<td className='p-4 font-medium tracking-tighter text-center'>
									{formatPrice(product.price * product.quantity)}
								</td>
							</tr>
						))}
					</tbody>
				</table>

				<div className='flex flex-col gap-3 text-slate-600 text-sm self-end w-1/2'>
					<div className='flex justify-between'>
						<p>Subtotal</p>
						<p>{formatPrice(order.totalAmount)}</p>
					</div>
					<div className='flex justify-between'>
						<p>Envío (Standard)</p>
						<p>{formatPrice(0)}</p>
					</div>
					<div className='flex justify-between text-black font-semibold'>
						<p>Total</p>
						<p>{formatPrice(order.totalAmount)}</p>
					</div>
				</div>

				<div className='flex flex-col gap-3'>
					<h2 className='text-lg font-bold'>Dirección</h2>

					<div className='border border-stone-300 p-5 flex flex-col gap-5'>
						<div className='space-y-1'>
							<h3 className='font-medium'>Client:</h3>
							<p>{order.customer.full_name}</p>
						</div>

						<div className='flex flex-col gap-1 text-sm'>
							<h3 className='font-medium text-base'>Envío:</h3>
							<p>{order.address.addressLine1}</p>
							<p>
								{order.address.addressLine2 &&
									order.address.addressLine2}
							</p>
							<p>{order.address.city}</p>
							<p>{order.address.state}</p>
							<p>{order.address.postalCode}</p>
							<p>{order.address.country}</p>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
};
