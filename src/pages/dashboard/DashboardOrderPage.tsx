import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { IoChevronBack } from 'react-icons/io5';
import {
	HiOutlineMapPin,
	HiOutlineUser,
	HiOutlineTruck,
	HiOutlineCreditCard,
	HiOutlineArrowTopRightOnSquare,
	HiOutlinePhone,
	HiOutlineEnvelope,
	HiOutlineClipboardDocument,
	HiOutlineIdentification,
} from 'react-icons/hi2';
import { formatCI } from '../../helpers/documents';
import { FaWhatsapp } from 'react-icons/fa';
import { useNavigate, useParams } from 'react-router-dom';
import { useOrderAdmin } from '../../hooks';
import { OrderInvoicePanel } from '../../components/dashboard/orders/OrderInvoicePanel';
import { DeriShipmentPanel } from '../../components/dashboard/orders/DeriShipmentPanel';
import {
	updateOrderMlCosts,
	updatePackMlCosts,
	sendPaymentInstructionsEmail,
	getPaymentProofSignedUrl,
	confirmManualPayment,
	refundPlacetopay,
	resendPlacetopayRefundNotice,
	notifyOrderCancelled,
} from '../../actions';
import { Loader } from '../../components/shared/Loader';
import { supabase } from '../../supabase/client';
import {
	formatPriceCurrency,
	formatMoney,
	formatDateTime,
	orderStatusBadge,
	orderStatusLabel,
	formatPhoneUy,
	normalizePhoneUy,
	whatsappLink,
} from '../../helpers';

/* Método de pago en criollo, para no tener que adivinar mirando la orden. */
const PAYMENT_METHOD_LABEL: Record<string, string> = {
	mercadopago: 'Mercado Pago',
	transfer: 'Transferencia bancaria',
	deposit: 'Depósito en redes (Abitab / Redpagos)',
	hybrid: 'Pago combinado (tarjeta + transferencia)',
	placetopay: 'Tarjeta (Getnet / Placetopay)',
};
const PAYMENT_STATUS_LABEL: Record<string, string> = {
	paid: 'Pagado',
	pending: 'Pendiente de pago',
	rejected: 'Rechazado',
	refunded: 'Reintegrado',
	not_required: 'Sin cobro',
};
const paymentStatusClass = (s: string | null) =>
	s === 'paid'
		? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
		: s === 'rejected'
		? 'bg-rose-50 text-rose-700 ring-rose-200'
		: 'bg-amber-50 text-amber-800 ring-amber-200';

// fx_rate (pesos por USD) cuando la orden se cobró en pesos vía ML; 1 en otro caso.
const orderFx = (o: { channel?: string | null; mlCurrency?: string | null; fxRate?: number }) =>
	o.channel === 'ml' && o.mlCurrency === 'UYU' && (o.fxRate ?? 0) > 0 ? (o.fxRate as number) : 1;

// El costo CDR se compra CON IVA (22%): el precio CDR es sin IVA y RF paga el IVA
// al comprar. La ganancia real usa costo × 1.22.
const CDR_IVA_FACTOR = 1.22;
const costWithIva = (cost: number) => cost * CDR_IVA_FACTOR;

export const DashboardOrderPage = () => {
	const navigate = useNavigate();
	const { id } = useParams<{ id: string }>();

	const { data: order, isLoading, isError } = useOrderAdmin(Number(id));
	const queryClient = useQueryClient();

	// Costos/comisiones de ML cargados a mano. El admin los ve y los ingresa en la
	// moneda real de la venta (pesos en ML/UYU); internamente se guardan en USD.
	const [commission, setCommission] = useState(0);
	const [shipping, setShipping] = useState(0);
	const [other, setOther] = useState(0);
	useEffect(() => {
		if (order) {
			const fx = orderFx(order);
			setCommission(Math.round(order.mlCommissionUsd * fx * 100) / 100);
			setShipping(Math.round(order.mlShippingCostUsd * fx * 100) / 100);
			setOther(Math.round(order.mlOtherCostsUsd * fx * 100) / 100);
		}
	}, [order]);

	// Comprobante de pago: bucket privado, se abre con URL firmada temporal.
	const openProof = async (path: string) => {
		try {
			const url = await getPaymentProofSignedUrl(path);
			window.open(url, '_blank', 'noopener');
		} catch (e) {
			toast.error((e as Error).message || 'No se pudo abrir el comprobante');
		}
	};

	// Reenvío manual del mail con los datos de pago (transferencia / depósito).
	const { mutate: resendPaymentEmail, isPending: resendingEmail } = useMutation({
		mutationFn: () => sendPaymentInstructionsEmail(Number(id)),
		onSuccess: res =>
			toast.success(`Mail enviado a ${res.sent_to ?? 'el cliente'}`),
		onError: (e: Error) => toast.error(e.message),
	});

	// Aprobar / rechazar un pago manual (transferencia o depósito). La edge marca
	// la orden pagada y dispara el mail de confirmación al cliente; al rechazar
	// cancela y devuelve el stock.
	const { mutate: confirmPayment, isPending: confirmingPayment } = useMutation({
		mutationFn: (action: 'approve' | 'reject') =>
			confirmManualPayment(Number(id), action),
		onSuccess: (_res, action) => {
			toast.success(
				action === 'approve'
					? 'Pago confirmado — se le avisó al cliente'
					: 'Pago rechazado y stock devuelto'
			);
			// Rechazar = el pedido queda cancelado: se le avisa al cliente.
			if (action === 'reject') {
				notifyOrderCancelled(Number(id))
					.then(r => {
						if (r.sent) toast.success(`Le avisamos al cliente (${r.to}).`);
					})
					.catch(e => toast.error(`No se pudo avisar al cliente: ${(e as Error).message}`));
			}
			queryClient.invalidateQueries({ queryKey: ['order', 'admin', Number(id)] });
			queryClient.invalidateQueries({ queryKey: ['orders'] });
			queryClient.invalidateQueries({ queryKey: ['pending_payments'] });
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const { mutate: saveCosts, isPending: savingCosts } = useMutation({
		mutationFn: () => {
			const fx = order ? orderFx(order) : 1;
			// Guardamos en USD: lo ingresado (moneda nativa) / fx de la orden.
			const costsUsd = {
				commission: commission / fx,
				shipping: shipping / fx,
				other: other / fx,
			};
			// Si es una venta ML unificada (pack con varias órdenes), guardamos los
			// costos una sola vez para todo el pack.
			const packIds = order?.packOrderIds ?? [];
			return packIds.length > 1
				? updatePackMlCosts(packIds, costsUsd)
				: updateOrderMlCosts(Number(id), costsUsd);
		},
		onSuccess: () => {
			toast.success('Costos guardados');
			queryClient.invalidateQueries({ queryKey: ['order', 'admin', Number(id)] });
		},
		onError: (e: Error) => toast.error(e.message),
	});

	if (isLoading) return <Loader />;

	if (isError || !order) {
		return (
			<div className='mx-auto max-w-md rounded-2xl border border-ink-200 bg-white p-8 text-center shadow-soft'>
				<p className='text-lg font-semibold text-ink-900'>
					No se pudo cargar el pedido
				</p>
				<p className='mt-1 text-sm text-ink-500'>
					Es posible que el pedido #{id} no exista o haya sido eliminado.
				</p>
				<button
					onClick={() => navigate('/dashboard/ordenes')}
					className='mt-5 inline-flex items-center gap-2 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white transition-all hover:bg-brand-700'
				>
					<IoChevronBack size={16} />
					Volver a órdenes
				</button>
			</div>
		);
	}

	// Moneda real de la venta: pesos para ML/UYU, dólares para web. Todo se calcula
	// internamente en USD y se convierte al mostrar con el fx de la orden.
	const fx = orderFx(order);
	const cur: 'USD' | 'UYU' = fx !== 1 ? 'UYU' : 'USD';
	const isUyu = cur === 'UYU';
	// Recibe un valor en USD (interno) y lo muestra en la moneda de la orden.
	const money = (usd: number) => formatPriceCurrency(usd * fx, cur);

	// Margen vs costo CDR (registrado al momento de la venta en cost_usd). Todo USD.
	const itemsRevenue = order.orderItems.reduce(
		(s, i) => s + i.price * i.quantity,
		0
	);
	const hasCost = order.orderItems.some(i => i.cost != null);
	const totalCost = order.orderItems.reduce(
		(s, i) => s + costWithIva(i.cost ?? 0) * i.quantity,
		0
	);
	// El cupón se lo descontamos al cliente: sale de nuestra ganancia.
	const discount = order.discountUsd ?? 0;
	const margin = itemsRevenue - discount - totalCost;
	const marginPct = totalCost > 0 ? (margin / totalCost) * 100 : null;
	// Inputs de costos ML están en moneda nativa; pasamos a USD para la ganancia real.
	const mlCostsTotalUsd = (commission + shipping + other) / fx;
	const realProfit = margin - mlCostsTotalUsd;
	// Pago que confirma el admin a mano: transferencia, depósito, y el combinado
	// (donde lo que confirma es la PARTE que llegó por transferencia).
	const isManualPayment =
		order.paymentMethod === 'transfer' ||
		order.paymentMethod === 'deposit' ||
		order.paymentMethod === 'hybrid';
	// Total que se muestra: para ML/UYU el monto exacto en pesos que pagó el comprador.
	const displayTotal = isUyu && order.totalOriginal != null ? order.totalOriginal : order.totalAmount * fx;
	// Chat de WhatsApp con el saludo y el número de pedido ya escritos (null si el
	// teléfono no sirve o no está).
	const firstName = order.customer.full_name?.trim().split(/\s+/)[0] ?? '';
	const waLink = whatsappLink(
		order.customer.phone,
		`Hola${firstName ? ` ${firstName}` : ''}! Te escribo de RF STORE por tu pedido #${order.id}.`
	);

	return (
		<div className='space-y-6'>
			{/* Encabezado */}
			<div className='flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between'>
				<div className='flex items-center gap-3'>
					<button
						className='grid h-10 w-10 place-items-center rounded-full border border-ink-200 text-ink-600 transition-all hover:bg-ink-100'
						onClick={() => navigate('/dashboard/ordenes')}
						aria-label='Volver'
					>
						<IoChevronBack size={18} />
					</button>
					<div>
						<h1 className='text-2xl font-bold text-ink-900'>
							Pedido #{order.id}
						</h1>
						<p className='text-sm text-ink-500'>
							{formatDateTime(order.created_at)}
						</p>
					</div>
				</div>
				<div className='flex w-fit items-center gap-2'>
					{order.channel === 'ml' && (
						<span
							className='inline-flex items-center rounded-full bg-yellow-400 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-stone-900'
							title={order.ml_order_id ? `Orden ML ${order.ml_order_id}` : 'Venta de Mercado Libre'}
						>
							Mercado Libre
						</span>
					)}
					<span
						className={`inline-flex items-center rounded-full px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wide ${orderStatusBadge(
							order.status
						)}`}
					>
						{orderStatusLabel(order.status)}
					</span>
				</div>
			</div>

			{(order.packOrderIds?.length ?? 0) > 1 && (
				<div className='flex items-start gap-3 rounded-xl border border-yellow-300 bg-yellow-50/70 p-4'>
					<span className='text-xl'>🛒</span>
					<div className='text-sm'>
						<p className='font-semibold text-yellow-900'>
							Venta unificada de Mercado Libre ({order.packOrderIds!.length} pedidos)
						</p>
						<p className='text-yellow-800'>
							El comprador llevó varios productos en un mismo carrito y ML los partió
							en {order.packOrderIds!.length} pedidos. Acá los ves juntos como una sola
							venta: cargá la <b>comisión y el envío una sola vez</b> para todo el pack.
						</p>
					</div>
				</div>
			)}

			{/* La orden dice "Concretado" pero el pago sigue pendiente: pasa cuando el
			    admin cambia el estado a mano sin confirmar el cobro. Son dos cosas
			    distintas (estado del pedido / estado del pago) y así queda a la vista. */}
			{isManualPayment &&
				order.paymentStatus !== 'paid' &&
				order.status === 'Concretado' && (
					<div className='flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50/70 p-4'>
						<span className='text-xl'>⚠️</span>
						<div className='text-sm'>
							<p className='font-semibold text-amber-900'>
								La orden está Concretada pero el pago figura pendiente
							</p>
							<p className='text-amber-800'>
								Si ya te entró la plata, tocá <b>“Confirmar que ya pagó”</b> acá
								abajo: recién ahí queda registrada como cobrada y le llega el mail
								de confirmación al cliente.
							</p>
						</div>
					</div>
				)}

			{(order.paymentMethod === 'mercadopago' || order.paymentMethod === 'placetopay') &&
				order.paymentStatus !== 'paid' && order.paymentStatus !== 'refunded' && (
				<div className='flex items-start gap-3 rounded-xl border border-dashed border-amber-300 bg-amber-50/70 p-4'>
					<span className='text-xl'>🛒</span>
					<div className='text-sm'>
						<p className='font-semibold text-amber-900'>
							Checkout sin pagar — no es una venta
						</p>
						<p className='text-amber-800'>
							Esta persona llegó al pago de{' '}
							{order.paymentMethod === 'placetopay' ? 'Getnet' : 'Mercado Pago'} pero{' '}
							<b>no completó el pago</b>.
							Queda como registro para seguimiento; no se cobró ni se debe despachar.
						</p>
					</div>
				</div>
			)}

			<div className='grid grid-cols-1 gap-6 lg:grid-cols-3'>
				{/* Productos */}
				<div className='lg:col-span-2'>
					<div className='overflow-hidden rounded-2xl border border-ink-200/70 bg-white shadow-soft'>
						<div className='border-b border-ink-100 px-5 py-4'>
							<h2 className='font-bold text-ink-900'>
								Productos ({order.orderItems.length})
							</h2>
						</div>
						<ul className='divide-y divide-ink-100'>
							{order.orderItems.map((item, index) => (
								<li
									key={index}
									className='flex items-center gap-4 px-5 py-4'
								>
									<a
										href={item.productSlug ? `/producto/${item.productSlug}` : undefined}
										target='_blank'
										rel='noopener noreferrer'
										className={`h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-ink-100 bg-ink-50 ${
											item.productSlug ? 'transition hover:border-brand-300' : 'pointer-events-none'
										}`}
										title={item.productSlug ? 'Ver el producto en la tienda' : undefined}
									>
										{item.productImage && (
											<img
												src={item.productImage}
												alt={item.productName}
												className='h-full w-full object-contain'
											/>
										)}
									</a>
									<div className='min-w-0 flex-1'>
										{/* Link a la ficha real: con dos productos que se llaman igual,
										    es la forma de saber cuál compró el cliente. */}
										{item.productSlug ? (
											<a
												href={`/producto/${item.productSlug}`}
												target='_blank'
												rel='noopener noreferrer'
												className='flex items-center gap-1 truncate font-medium text-ink-800 hover:text-brand-600 hover:underline'
												title='Ver el producto en la tienda'
											>
												<span className='truncate'>{item.productName}</span>
												<HiOutlineArrowTopRightOnSquare className='shrink-0 text-ink-400' size={14} />
											</a>
										) : (
											<h3 className='truncate font-medium text-ink-800'>
												{item.productName}
											</h3>
										)}
										{item.isExtra && (
											<span className='mt-0.5 inline-flex items-center rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-700'>
												Extra del checkout
											</span>
										)}
										<p className='text-xs text-ink-500'>
											{[item.color_name, item.storage]
												.filter(Boolean)
												.join(' / ')}
										</p>
										{/* Código CDR: dos productos pueden llamarse igual y salir lo
										    mismo; el código es lo único que los distingue. */}
										{item.productCode && (
											<p className='mt-0.5 font-mono text-[11px] text-ink-400'>
												Cód. {item.productCode}
											</p>
										)}
										<p className='mt-1 text-sm text-ink-600'>
											{money(item.price)} × {item.quantity}
										</p>
										{item.cost != null && (
											<p className='mt-0.5 text-xs text-emerald-700'>
												Costo CDR c/IVA {money(costWithIva(item.cost))} · Margen{' '}
												{money((item.price - costWithIva(item.cost)) * item.quantity)}
												{item.cost > 0 &&
													` (${Math.round(((item.price - costWithIva(item.cost)) / costWithIva(item.cost)) * 100)}%)`}
											</p>
										)}
									</div>
									<p className='shrink-0 font-semibold text-ink-900'>
										{money(item.price * item.quantity)}
									</p>
								</li>
							))}
						</ul>
					</div>
				</div>

				{/* Resumen + cliente + dirección */}
				<div className='space-y-6'>
					<div className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
						<h2 className='mb-4 font-bold text-ink-900'>Resumen</h2>
						<div className='space-y-2.5 text-sm text-ink-600'>
							<div className='flex justify-between'>
								<span>Subtotal</span>
								<span>{discount > 0 || order.shippingCostUsd > 0 ? money(itemsRevenue) : formatPriceCurrency(displayTotal, cur)}</span>
							</div>
							{discount > 0 && (
								<div className='flex justify-between text-emerald-700'>
									<span>Cupón{order.couponCode ? ` ${order.couponCode}` : ''}</span>
									<span>−{money(discount)}</span>
								</div>
							)}
							<div className='flex justify-between'>
								<span>Envío</span>
								<span>{money(order.shippingCostUsd ?? 0)}</span>
							</div>
							<div className='mt-2 flex justify-between border-t border-ink-100 pt-3 text-base font-bold text-ink-900'>
								<span>Total</span>
								<span>{formatPriceCurrency(displayTotal, cur)}</span>
							</div>
							<div className='mt-2 space-y-1.5 border-t border-ink-100 pt-3'>
								{hasCost && (
									<>
										<div className='flex justify-between text-ink-500'>
											<span>Costo CDR c/IVA</span>
											<span>{money(totalCost)}</span>
										</div>
										<div className='flex justify-between text-ink-600'>
											<span>Ganancia bruta</span>
											<span>
												{money(margin)}
												{marginPct != null && ` (${Math.round(marginPct)}%)`}
											</span>
										</div>
									</>
								)}

								{/* Costos/comisiones de Mercado Libre (cargados a mano, en la moneda de la venta) */}
								<div className='mt-2 space-y-2 border-t border-ink-100 pt-3'>
									<p className='text-xs font-semibold uppercase tracking-wider text-ink-500'>
										Costos Mercado Libre ({isUyu ? 'pesos' : 'USD'})
									</p>
									<CostInput label='Comisión ML' value={commission} onChange={setCommission} currency={cur} />
									<CostInput label='Envío (Mercado Envíos)' value={shipping} onChange={setShipping} currency={cur} />
									<CostInput label='Otros costos' value={other} onChange={setOther} currency={cur} />
									<button
										onClick={() => saveCosts()}
										disabled={savingCosts}
										className='w-full rounded-md bg-stone-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50'
									>
										{savingCosts ? 'Guardando…' : 'Guardar costos'}
									</button>
								</div>

								{hasCost && (
									<div className='mt-2 flex justify-between border-t border-ink-100 pt-3 text-base font-bold text-emerald-700'>
										<span>Ganancia real</span>
										<span>{money(realProfit)}</span>
									</div>
								)}
							</div>
						</div>
					</div>

					<OrderInvoicePanel orderId={order.id} channel={order.channel} />

					<DeriShipmentPanel orderId={order.id} channel={order.channel} paymentStatus={order.paymentStatus} />

					{/* Factura con RUT: los datos que hay que poner en el comprobante. */}
					{order.invoice && (
						<div className='rounded-2xl border-2 border-violet-300 bg-violet-50/60 p-5 shadow-soft'>
							<h2 className='mb-3 flex items-center gap-2 font-bold text-violet-900'>
								🧾 Pide factura con RUT
							</h2>
							<div className='space-y-1.5 text-sm'>
								{(
									[
										['RUT', order.invoice.rut],
										['Razón social', order.invoice.businessName],
										['Nombre comercial', order.invoice.tradeName],
										['Domicilio fiscal', order.invoice.address],
										[
											'Localidad',
											[order.invoice.city, order.invoice.state]
												.filter(Boolean)
												.join(', ') || null,
										],
										['Enviar factura a', order.invoice.email],
									] as [string, string | null][]
								)
									.filter(([, v]) => v)
									.map(([label, value]) => (
										<div key={label} className='flex justify-between gap-3'>
											<span className='text-violet-700'>{label}</span>
											<span className='text-right font-semibold text-ink-900'>
												{value}
											</span>
										</div>
									))}
							</div>
						</div>
					)}

					{/* Pago: método + estado. Antes no figuraba en ningún lado y había
					    que adivinar si el pedido era por transferencia o depósito. */}
					{order.channel !== 'ml' && (
						<div className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
							<h2 className='mb-3 flex items-center gap-2 font-bold text-ink-900'>
								<HiOutlineCreditCard className='text-brand-600' size={18} />
								Pago
							</h2>
							<div className='space-y-2 text-sm'>
								<div className='flex items-center justify-between gap-3'>
									<span className='text-ink-500'>Método</span>
									<span className='text-right font-semibold text-ink-800'>
										{order.paymentMethod
											? PAYMENT_METHOD_LABEL[order.paymentMethod] ?? order.paymentMethod
											: 'Cotización (sin pago online)'}
									</span>
								</div>
								<div className='flex items-center justify-between gap-3'>
									<span className='text-ink-500'>Estado</span>
									<span
										className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${paymentStatusClass(
											order.paymentStatus
										)}`}
									>
										{order.paymentStatus
											? PAYMENT_STATUS_LABEL[order.paymentStatus] ?? order.paymentStatus
											: '—'}
									</span>
								</div>
								{order.paidAt && (
									<div className='flex items-center justify-between gap-3'>
										<span className='text-ink-500'>Pagado el</span>
										<span className='text-ink-700'>{formatDateTime(order.paidAt)}</span>
									</div>
								)}

								{/* Pago combinado: qué parte entró y qué parte falta. Es lo
								    primero que necesita saber quien va a despachar. */}
								{order.paymentMethod === 'hybrid' && order.paymentSplit && (
									<div className='mt-2 rounded-lg border border-ink-200 bg-ink-50/70 p-3'>
										<p className='mb-2 text-xs font-bold uppercase tracking-wide text-ink-600'>
											Pago en dos partes
										</p>
										{(
											[
												[
													order.paymentSplit.card === 'placetopay' ? 'Tarjeta (Getnet)' : 'MercadoPago',
													Number(order.paymentSplit.mercadopago) || 0,
													order.paidMpUsd > 0,
												],
												['Transferencia', Number(order.paymentSplit.transfer) || 0, order.paidTransferUsd > 0],
											] as [string, number, boolean][]
										).map(([label, monto, cobrado]) => (
											<div
												key={label}
												className='flex items-center justify-between gap-3 py-1'
											>
												<span className='text-ink-600'>{label}</span>
												<span className='flex items-center gap-2'>
													<span className='tabular-nums text-ink-800'>
														{formatMoney(monto)}
													</span>
													<span
														className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
															cobrado
																? 'bg-emerald-100 text-emerald-700'
																: 'bg-amber-100 text-amber-700'
														}`}
													>
														{cobrado ? 'cobrado' : 'falta'}
													</span>
												</span>
											</div>
										))}
										{order.paymentStatus !== 'paid' && (
											<p className='mt-2 border-t border-ink-200 pt-2 text-[12px] font-semibold text-amber-700'>
												No despachar: falta cobrar{' '}
												{formatMoney(
													Math.max(
														0,
														order.totalAmount - order.paidMpUsd - order.paidTransferUsd
													)
												)}
												.
											</p>
										)}
									</div>
								)}
								{order.paymentMethod === 'placetopay' && (
									<PlacetopayPaymentInfo orderId={order.id} paymentStatus={order.paymentStatus} />
								)}
								{/* Combinado con la parte de tarjeta por Getnet: el comprobante de esa parte. */}
								{order.paymentMethod === 'hybrid' && order.paymentSplit?.card === 'placetopay' && (
									<PlacetopayPaymentInfo orderId={order.id} paymentStatus={order.paymentStatus} hybrid />
								)}
								<div className='flex items-center justify-between gap-3'>
									<span className='text-ink-500'>Comprobante</span>
									{order.paymentProofUrl ? (
										// El archivo vive en un bucket privado: se abre con URL firmada.
										<button
											onClick={() => openProof(order.paymentProofUrl!)}
											className='font-semibold text-brand-600 hover:underline'
										>
											Ver comprobante
										</button>
									) : (
										<span className='text-ink-700'>Sin subir</span>
									)}
								</div>
							</div>

							{/* Confirmar el pago manual desde la propia orden. Antes esto sólo
							    existía en /dashboard/pagos y nadie lo encontraba: se cambiaba el
							    estado de la orden a mano y el pago quedaba "pendiente" para
							    siempre (y el cliente nunca recibía el mail de pago confirmado). */}
							{isManualPayment && (
								<div className='mt-4 space-y-2 border-t border-ink-100 pt-3'>
									{order.paymentStatus === 'paid' ? (
										<p className='rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700'>
											✓ Pago confirmado. Ya se le avisó al cliente por mail.
										</p>
									) : (
										<>
											<button
												onClick={() => {
													if (
														window.confirm(
															`¿Confirmás que recibiste el pago del pedido #${order.id}?\n\nSe marca como pagado y se le manda el mail de confirmación al cliente.`
														)
													)
														confirmPayment('approve');
												}}
												disabled={confirmingPayment}
												className='w-full rounded-lg bg-emerald-600 px-3 py-2.5 text-xs font-bold text-white transition hover:bg-emerald-700 disabled:opacity-50'
											>
												{confirmingPayment ? 'Confirmando…' : '✓ Confirmar que ya pagó'}
											</button>
											<button
												onClick={() => {
													if (
														window.confirm(
															`¿Rechazar el pago del pedido #${order.id}?\n\nLa orden queda cancelada y se devuelve el stock.`
														)
													)
														confirmPayment('reject');
												}}
												disabled={confirmingPayment}
												className='w-full rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50'
											>
												Rechazar el pago
											</button>
											<p className='text-[11px] text-ink-400'>
												Confirmalo recién cuando veas la plata acreditada.
											</p>
										</>
									)}
								</div>
							)}

							{isManualPayment && (
								<div className='mt-4 border-t border-ink-100 pt-3'>
									<button
										onClick={() => resendPaymentEmail()}
										disabled={resendingEmail}
										className='w-full rounded-lg border border-ink-200 px-3 py-2 text-xs font-semibold text-ink-700 transition hover:bg-ink-50 disabled:opacity-50'
									>
										{resendingEmail
											? 'Enviando…'
											: 'Reenviar mail con los datos de pago'}
									</button>
									<p className='mt-1.5 text-[11px] text-ink-400'>
										Le llega al cliente con dónde pagar y cómo mandar el comprobante.
									</p>
								</div>
							)}
						</div>
					)}

					{/* Cliente: nombre + vías de contacto. El teléfono se pide en el
					    checkout pero no se veía en ningún lado, así que había que ir a
					    buscarlo a la base para poder escribirle. */}
					<div className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
						<h2 className='mb-3 flex items-center gap-2 font-bold text-ink-900'>
							<HiOutlineUser className='text-brand-600' size={18} />
							Cliente
						</h2>
						<p className='text-sm font-medium text-ink-800'>
							{order.customer.full_name ||
								(order.channel === 'ml'
									? 'Comprador de Mercado Libre'
									: 'Sin nombre')}
						</p>

						<div className='mt-3 space-y-2'>
							{order.customer.phone ? (
								<ContactRow
									icon={<HiOutlinePhone size={15} />}
									// tel: sólo si el número es válido; si no, se muestra tal cual.
									href={
										normalizePhoneUy(order.customer.phone)
											? `tel:+${normalizePhoneUy(order.customer.phone)}`
											: undefined
									}
									text={formatPhoneUy(order.customer.phone)}
									copyValue={order.customer.phone}
								/>
							) : (
								order.channel !== 'ml' && (
									<p className='text-xs text-ink-400'>Sin teléfono registrado</p>
								)
							)}

							{order.customer.email && (
								<ContactRow
									icon={<HiOutlineEnvelope size={15} />}
									href={`mailto:${order.customer.email}`}
									text={order.customer.email}
									copyValue={order.customer.email}
								/>
							)}

							{order.customer.document_ci ? (
								<ContactRow
									icon={<HiOutlineIdentification size={15} />}
									text={`CI ${formatCI(order.customer.document_ci)}`}
									copyValue={order.customer.document_ci}
								/>
							) : (
								order.channel !== 'ml' && (
									<p className='text-xs text-ink-400'>Sin cédula registrada</p>
								)
							)}
						</div>

						{/* Botón directo al chat, con el saludo y el número de pedido ya escritos. */}
						{waLink && (
							<a
								href={waLink}
								target='_blank'
								rel='noopener noreferrer'
								className='mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-[#25D366] px-3 py-2.5 text-sm font-bold text-white transition hover:bg-[#1fb855]'
							>
								<FaWhatsapp size={18} />
								Escribir por WhatsApp
							</a>
						)}
						{order.channel === 'ml' && (
							<p className='mt-3 text-[11px] text-ink-400'>
								En Mercado Libre los datos del comprador no se comparten: la
								comunicación va por la mensajería de ML.
							</p>
						)}
					</div>

					<div className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
						<h2 className='mb-3 flex items-center gap-2 font-bold text-ink-900'>
							<HiOutlineMapPin className='text-brand-600' size={18} />
							Dirección de envío
						</h2>
						<div className='space-y-0.5 text-sm text-ink-600'>
							{order.address?.addressLine1 ? (
								<>
									<p>{order.address?.addressLine1}</p>
									{order.address?.addressLine2 && (
										<p>{order.address?.addressLine2}</p>
									)}
									<p>
										{[order.address?.city, order.address?.state]
											.filter(Boolean)
											.join(', ')}
									</p>
									{order.address?.postalCode && (
										<p>CP {order.address?.postalCode}</p>
									)}
									<p>{order.address?.country}</p>
								</>
							) : (
								<p className='text-ink-400'>
									{order.channel === 'ml'
										? 'Envío gestionado por Mercado Envíos (ML).'
										: 'Sin dirección registrada (cotización).'}
								</p>
							)}
						</div>

						{/* Modalidad de envío: a domicilio (cobrar) vs DAC (no cobrar) */}
						{order.channel !== 'ml' && order.shippingZone && (
							<div className='mt-3 border-t border-ink-100 pt-3'>
								{order.shippingZone === 'interior' ? (
									<div className='flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800'>
										<HiOutlineTruck className='mt-0.5 shrink-0' size={14} />
										<span>
											<b>Interior · DAC.</b> El cliente paga el envío en la agencia
											al retirar. <b>No se le cobró envío.</b>
										</span>
									</div>
								) : (
									<div className='flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-800'>
										<HiOutlineTruck className='mt-0.5 shrink-0' size={14} />
										<span>
											<b>
												{order.shippingZone === 'metropolitana'
													? 'Zona metropolitana · agencia'
													: order.shippingZone === 'canelones'
													? 'Canelones · a domicilio'
													: 'Montevideo · a domicilio'}
											</b>
											{order.shippingBarrio ? ` (${order.shippingBarrio})` : ''}.{' '}
											Envío{' '}
											{order.shippingCostUsd > 0
												? `cobrado: ${money(order.shippingCostUsd)}`
												: 'gratis (por monto de compra o cupón).'}
										</span>
									</div>
								)}
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
};

/* Fila de contacto (teléfono / mail): el dato clickeable + copiar al portapapeles,
   para pegarlo en la agenda o en el remito sin tipearlo. */
const ContactRow = ({
	icon,
	href,
	text,
	copyValue,
}: {
	icon: React.ReactNode;
	href?: string;
	text: string;
	copyValue: string;
}) => (
	<div className='flex items-center gap-2 text-sm'>
		<span className='shrink-0 text-ink-400'>{icon}</span>
		{href ? (
			<a href={href} className='truncate text-brand-600 hover:underline' title={text}>
				{text}
			</a>
		) : (
			<span className='truncate text-ink-700' title={text}>
				{text}
			</span>
		)}
		<button
			type='button'
			onClick={() => {
				navigator.clipboard
					.writeText(copyValue)
					.then(() => toast.success('Copiado'))
					.catch(() => toast.error('No se pudo copiar'));
			}}
			className='ml-auto shrink-0 rounded p-1 text-ink-400 transition hover:bg-ink-100 hover:text-ink-700'
			title='Copiar'
			aria-label={`Copiar ${text}`}
		>
			<HiOutlineClipboardDocument size={15} />
		</button>
	</div>
);

const CostInput = ({
	label,
	value,
	onChange,
	currency,
}: {
	label: string;
	value: number;
	onChange: (n: number) => void;
	currency: 'USD' | 'UYU';
}) => (
	<div className='flex items-center justify-between gap-2'>
		<span className='text-sm text-ink-600'>{label}</span>
		<div className='flex items-center gap-1'>
			<span className='text-xs text-ink-400'>{currency === 'UYU' ? '$' : 'USD'}</span>
			<input
				type='number'
				value={value}
				onChange={e => onChange(Number(e.target.value) || 0)}
				className='w-24 rounded border border-ink-200 px-2 py-1 text-sm text-right'
			/>
		</div>
	</div>
);

/* ---------------------------------------------------------------------- */
/*  Pago con tarjeta (Getnet / Placetopay): datos de la transacción y       */
/*  reembolso total.                                                       */
/* ---------------------------------------------------------------------- */
interface PtpSessionRow {
	request_id: number;
	status: string;
	message: string | null;
	internal_reference: number | null;
	authorization_code: string | null;
	receipt: string | null;
	payment_method_name: string | null;
	issuer_name: string | null;
	last_digits: string | null;
	currency: string;
	amount: number;
	paid_amount: number | null;
	amount_mismatch: boolean;
	refunded: boolean;
	refund_status: string | null;
	refund_message: string | null;
	created_at: string;
}

const PlacetopayPaymentInfo = ({
	orderId,
	paymentStatus,
	hybrid = false,
}: {
	orderId: number;
	paymentStatus: string | null;
	/** Pago combinado: Getnet cobró sólo la parte con tarjeta. */
	hybrid?: boolean;
}) => {
	const queryClient = useQueryClient();
	const { data: rows = [] } = useQuery({
		queryKey: ['placetopay_sessions', orderId],
		queryFn: async (): Promise<PtpSessionRow[]> => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const { data, error } = await (supabase as any)
				.from('placetopay_sessions')
				.select(
					'request_id, status, message, internal_reference, authorization_code, receipt, payment_method_name, issuer_name, last_digits, currency, amount, paid_amount, amount_mismatch, refunded, refund_status, refund_message, created_at'
				)
				.eq('order_id', orderId)
				.order('created_at', { ascending: false });
			if (error) throw new Error(error.message);
			return (data ?? []) as PtpSessionRow[];
		},
	});
	const refund = useMutation({
		mutationFn: () => refundPlacetopay(orderId),
		onSuccess: res => {
			toast.success(
				res.mail?.sent
					? `Reembolso hecho en Getnet. Le avisamos al cliente (${res.mail.to}).`
					: 'Reembolso hecho en Getnet. OJO: el mail al cliente no salió; reenvialo desde acá.'
			);
			queryClient.invalidateQueries({ queryKey: ['placetopay_sessions', orderId] });
			queryClient.invalidateQueries({ queryKey: ['order', 'admin'] });
			queryClient.invalidateQueries({ queryKey: ['orders', 'admin'] });
		},
		onError: (e: Error) => toast.error(e.message),
	});
	const resend = useMutation({
		mutationFn: () => resendPlacetopayRefundNotice(orderId),
		onSuccess: res => toast.success(`Aviso de reembolso enviado a ${res.mail?.to ?? 'el cliente'}`),
		onError: (e: Error) => toast.error(e.message),
	});

	const s = rows[0];
	if (!s) {
		return (
			<p className='mt-2 text-xs text-ink-500'>Sin sesión de pago en Getnet.</p>
		);
	}
	const Row = ({ label, value }: { label: string; value: string | null | undefined }) =>
		value ? (
			<div className='flex items-center justify-between gap-3 py-0.5'>
				<span className='text-ink-500'>{label}</span>
				<span className='text-right text-ink-800'>{value}</span>
			</div>
		) : null;

	return (
		<div className='mt-2 space-y-1 rounded-lg border border-ink-200 bg-ink-50/70 p-3 text-sm'>
			<p className='mb-1 text-xs font-bold uppercase tracking-wide text-ink-600'>
				{hybrid ? 'Parte con tarjeta (Getnet)' : 'Pago con tarjeta (Getnet)'}
			</p>
			<Row label='Sesión' value={`#${s.request_id} · ${s.status}`} />
			<Row label='Tarjeta' value={s.payment_method_name ? `${s.payment_method_name}${s.last_digits ? ` ···${s.last_digits}` : ''}` : null} />
			<Row label='Banco' value={s.issuer_name} />
			<Row label='Autorización' value={s.authorization_code} />
			<Row label='Recibo' value={s.receipt} />
			<Row label='Ref. interna' value={s.internal_reference != null ? String(s.internal_reference) : null} />
			<Row label='Monto' value={`${s.currency} ${Number(s.paid_amount ?? s.amount).toLocaleString('es-UY')}`} />
			<Row label='Mensaje' value={s.message} />
			{s.amount_mismatch && (
				<p className='text-[12px] font-semibold text-red-700'>
					⚠ Getnet cobró un monto distinto al del pedido: no se marcó pagado. Revisalo en el panel de Getnet.
				</p>
			)}
			{s.refunded ? (
				<div className='flex flex-wrap items-center justify-between gap-2'>
					<p className='text-[12px] font-semibold text-emerald-700'>Reembolsado ✓ {s.refund_message ?? ''}</p>
					{paymentStatus === 'refunded' && (
						<button
							type='button'
							disabled={resend.isPending}
							onClick={() => resend.mutate()}
							className='text-[12px] font-semibold text-brand-600 hover:underline disabled:opacity-60'
						>
							{resend.isPending ? 'Enviando…' : 'Reenviar aviso al cliente'}
						</button>
					)}
				</div>
			) : (
				s.refund_status && (
					<p className='text-[12px] text-red-700'>Último intento de reembolso: {s.refund_status} {s.refund_message ?? ''}</p>
				)
			)}
			{hybrid && s.status === 'APPROVED' && !s.refunded && (
				<p className='mt-1 text-[12px] text-ink-500'>
					Pago combinado: si hay que devolver la parte con tarjeta, hacelo desde el panel de Getnet
					(la transferencia se devuelve aparte).
				</p>
			)}
			{!hybrid && paymentStatus === 'paid' && s.status === 'APPROVED' && !s.refunded && (
				<button
					type='button'
					disabled={refund.isPending}
					onClick={() => {
						if (
							window.confirm(
								`¿Reembolsar el TOTAL del pedido #${orderId} a la tarjeta del cliente?

Se hace en Getnet y no se puede deshacer. El estado del pedido y el stock los seguís manejando vos (por ejemplo, pasarlo a Cancelado).`
							)
						)
							refund.mutate();
					}}
					className='mt-2 rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60'
				>
					{refund.isPending ? 'Reembolsando…' : 'Reembolsar a la tarjeta'}
				</button>
			)}
		</div>
	);
};
