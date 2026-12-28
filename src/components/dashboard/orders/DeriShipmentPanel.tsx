import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { HiOutlineTruck } from 'react-icons/hi2';
import {
	deriAction,
	deriStatusClass,
	getDeriShipment,
	type DeriShipOption,
	type DeriShipOptions,
} from '../../../actions/deri';

const fecha = (s: string | null | undefined) =>
	s ? new Date(s).toLocaleString('es-UY', { dateStyle: 'short', timeStyle: 'short' }) : '—';

const costo = (o: DeriShipOption) => {
	const p = o.slots[0]?.price ?? o.price;
	return p ? `${p.currency === 'UYU' ? '$' : p.currency} ${p.amount.toLocaleString('es-UY')}` : 'sin precio informado';
};
/** Común puede ir sin franja; Express y Flash sólo si hay horario vigente. */
const disponible = (o: DeriShipOption) => o.slots.length > 0 || o.external_id === 'COMMON';

/**
 * Envío en Deri (Gestión Post) de una orden web: estado, seguimiento y
 * acciones (crear/reintentar, marcar preparado, etiqueta, actualizar, cancelar).
 */
export const DeriShipmentPanel = ({
	orderId,
	channel,
	paymentStatus,
}: {
	orderId: number;
	channel?: string | null;
	paymentStatus?: string | null;
}) => {
	const qc = useQueryClient();
	const [busy, setBusy] = useState<string | null>(null);
	const [eligiendo, setEligiendo] = useState(false);
	const [tipo, setTipo] = useState<string | null>(null);
	// Las franjas cambian con la hora: se consultan cada vez que se abre el selector.
	const opciones = useQuery({
		queryKey: ['deri-options', orderId],
		queryFn: () => deriAction<DeriShipOptions>('options', { order_id: orderId }),
		enabled: eligiendo,
		staleTime: 0,
		retry: false,
		refetchOnWindowFocus: false,
	});
	const lista = opciones.data?.options ?? [];
	const elegido =
		lista.find(o => o.id === tipo && disponible(o)) ??
		lista.find(o => o.id === opciones.data?.default_id && disponible(o)) ??
		null;
	const { data: sh, isLoading } = useQuery({
		queryKey: ['deri-shipment', orderId],
		queryFn: () => getDeriShipment(orderId),
		enabled: channel === 'web',
	});

	const run = useMutation({
		mutationFn: async ({ action, type, shipmentTypeId }: { action: string; type?: string; shipmentTypeId?: string }) => {
			setBusy(action);
			return deriAction(action, { order_id: orderId, type, shipment_type_id: shipmentTypeId });
		},
		onSuccess: (res, { action }) => {
			qc.invalidateQueries({ queryKey: ['deri-shipment', orderId] });
			if (action === 'label') {
				if (res?.url) window.open(res.url, '_blank', 'noopener');
				else toast.error('Deri no devolvió la etiqueta');
				return;
			}
			if (action === 'create') setEligiendo(false);
			const msg: Record<string, string> = {
				create: 'Envío creado en Deri',
				refresh: 'Estado actualizado',
				prepare: 'Marcado como preparado',
				cancel: 'Envío cancelado en Deri',
			};
			toast.success(msg[action] ?? 'Listo');
		},
		onError: (e: Error) => {
			qc.invalidateQueries({ queryKey: ['deri-shipment', orderId] });
			toast.error(e.message);
		},
		onSettled: () => setBusy(null),
	});

	if (channel !== 'web') return null;

	const btn =
		'rounded-lg border border-ink-200 px-3 py-1.5 text-sm font-semibold text-ink-700 hover:bg-ink-50 disabled:opacity-50';
	const creado = sh?.state === 'created' && !!sh.deri_id;
	const pagado = paymentStatus === 'paid';

	return (
		<div className='space-y-3 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
			<div className='flex items-center justify-between gap-3'>
				<h2 className='flex items-center gap-2 font-bold text-ink-900'>
					<HiOutlineTruck size={20} /> Envío en Deri
				</h2>
				{sh?.status_name && (
					<span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${deriStatusClass(sh.status_id)}`}>
						{sh.status_name}
					</span>
				)}
			</div>

			{isLoading ? (
				<p className='text-sm text-ink-400'>Cargando…</p>
			) : !sh ? (
				<p className='text-sm text-ink-500'>
					{pagado
						? 'Todavía no se creó el envío. Si va por Gestión Post, generalo con el botón (en modo automático se crea solo en unos minutos).'
						: 'Se crea cuando la orden esté pagada.'}
				</p>
			) : (
				<dl className='grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2'>
					{sh.deri_id && (
						<div>
							<dt className='text-ink-500'>Código</dt>
							<dd className='font-mono'>{sh.deri_id}</dd>
						</div>
					)}
					{sh.operator_name && (
						<div>
							<dt className='text-ink-500'>Operador</dt>
							<dd>{sh.operator_name}</dd>
						</div>
					)}
					{sh.tracking_url && (
						<div className='sm:col-span-2'>
							<dt className='text-ink-500'>Seguimiento</dt>
							<dd>
								<a href={sh.tracking_url} target='_blank' rel='noreferrer' className='break-all text-brand-700 underline'>
									{sh.tracking_url}
								</a>
							</dd>
						</div>
					)}
					{(sh.delivery_start || sh.delivery_end) && (
						<div>
							<dt className='text-ink-500'>Entrega prevista</dt>
							<dd>
								{fecha(sh.delivery_start)} – {fecha(sh.delivery_end)}
							</dd>
						</div>
					)}
					{sh.status_at && (
						<div>
							<dt className='text-ink-500'>Último cambio</dt>
							<dd>{fecha(sh.status_at)}</dd>
						</div>
					)}
					{sh.state === 'failed' && (
						<div className='rounded-lg bg-rose-50 p-2 text-rose-800 sm:col-span-2'>
							<b>No se pudo crear</b> ({sh.attempts} intento{sh.attempts === 1 ? '' : 's'}, último {fecha(sh.last_attempt_at)}):{' '}
							{sh.last_error}
						</div>
					)}
					{sh.state === 'cancelled' && <p className='text-rose-700 sm:col-span-2'>Envío cancelado.</p>}
					{sh.customer_notified_at && (
						<p className='text-xs text-ink-500 sm:col-span-2'>
							Mail de seguimiento enviado al cliente el {fecha(sh.customer_notified_at)}.
						</p>
					)}
				</dl>
			)}

			{eligiendo && !creado && (
				<div className='space-y-3 rounded-xl border border-ink-200 p-3'>
					<p className='text-sm font-semibold text-ink-900'>Elegí el tipo de envío</p>
					{opciones.isFetching ? (
						<p className='text-sm text-ink-500'>Consultando opciones para esta dirección…</p>
					) : opciones.error ? (
						<p className='text-sm text-rose-700'>{(opciones.error as Error).message}</p>
					) : lista.length === 0 ? (
						<p className='text-sm text-rose-700'>Gestión Post no ofrece envíos para esta dirección.</p>
					) : (
						<div className='space-y-2'>
							{lista.map(o => (
								<label
									key={o.id}
									className={`flex items-start gap-2 rounded-lg border p-2 text-sm ${
										elegido?.id === o.id ? 'border-brand-600 bg-brand-50' : 'border-ink-200'
									} ${disponible(o) ? 'cursor-pointer' : 'opacity-50'}`}
								>
									<input
										type='radio'
										name={`deri-tipo-${orderId}`}
										className='mt-1 accent-brand-600'
										disabled={!disponible(o) || !!busy}
										checked={elegido?.id === o.id}
										onChange={() => setTipo(o.id)}
									/>
									<span className='flex-1'>
										<b>{o.name}</b>
										{o.description && <span className='block text-xs text-ink-500'>{o.description}</span>}
										<span className='block text-xs text-ink-500'>
											{o.slots[0]
												? `Horario: ${fecha(o.slots[0].start)} – ${fecha(o.slots[0].end)}`
												: disponible(o)
													? 'Sin horario fijo'
													: 'No disponible en este momento'}
										</span>
									</span>
									<span className='font-semibold'>{costo(o)}</span>
								</label>
							))}
							<p className='text-xs text-ink-500'>Es lo que cobra Gestión Post; no cambia lo que pagó el cliente.</p>
						</div>
					)}
					<div className='flex flex-wrap gap-2'>
						<button
							className='rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50'
							disabled={!!busy || opciones.isFetching || !elegido}
							onClick={() => elegido && run.mutate({ action: 'create', shipmentTypeId: elegido.id })}
						>
							{busy === 'create' ? 'Creando…' : elegido ? `Crear envío ${elegido.name}` : 'Crear envío'}
						</button>
						<button className={btn} disabled={!!busy} onClick={() => setEligiendo(false)}>
							Volver
						</button>
					</div>
				</div>
			)}

			<div className='flex flex-wrap gap-2'>
				{!eligiendo && !creado && pagado && sh?.state !== 'cancelled' && (
					<button className={btn} disabled={!!busy} onClick={() => setEligiendo(true)}>
						{sh?.state === 'failed' ? 'Reintentar en Deri' : 'Crear envío en Deri'}
					</button>
				)}
				{creado && (
					<>
						{!sh.prepared && (
							<button className={btn} disabled={!!busy} onClick={() => run.mutate({ action: 'prepare' })}>
								{busy === 'prepare' ? 'Marcando…' : 'Marcar preparado'}
							</button>
						)}
						<button className={btn} disabled={!!busy} onClick={() => run.mutate({ action: 'label', type: 'A4' })}>
							{busy === 'label' ? 'Generando…' : 'Imprimir etiqueta (A4)'}
						</button>
						<button className={btn} disabled={!!busy} onClick={() => run.mutate({ action: 'label', type: 'A6' })}>
							Etiqueta 10×15
						</button>
						<button className={btn} disabled={!!busy} onClick={() => run.mutate({ action: 'refresh' })}>
							{busy === 'refresh' ? 'Actualizando…' : 'Actualizar estado'}
						</button>
						{sh.status_id !== 'FINISHED' && sh.status_id !== 'CANCELLED' && (
							<button
								className={`${btn} text-rose-700`}
								disabled={!!busy}
								onClick={() => {
									if (window.confirm(`¿Cancelar el envío del pedido #${orderId} en Deri?`)) run.mutate({ action: 'cancel' });
								}}
							>
								Cancelar envío
							</button>
						)}
					</>
				)}
			</div>
		</div>
	);
};
