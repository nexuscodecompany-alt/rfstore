import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { supabase } from '../../supabase/client';
import { invokeReviewRequest } from '../../actions/reviews';

interface Row {
	id: number;
	paid_at: string | null;
	created_at: string;
	channel: string | null;
	customers: { full_name: string | null; email: string | null } | null;
	review_requests:
		| { status: string; sent_at: string | null; opened_at: string | null; submitted_at: string | null; error: string | null }
		| null;
}

type Filtro = 'todos' | 'enviados' | 'sin';

const fecha = (s: string | null) =>
	s ? new Date(s).toLocaleString('es-UY', { dateStyle: 'short', timeStyle: 'short' }) : '—';

/**
 * Pedidos de reseña: a quién se le mandó, si lo abrió y si respondió. Y para
 * mandárselo a mano a cualquier compra (sin esperar los días del automático).
 */
export const ReviewRequestsSection = () => {
	const qc = useQueryClient();
	const [filtro, setFiltro] = useState<Filtro>('todos');
	const [q, setQ] = useState('');
	const [busy, setBusy] = useState<number | null>(null);

	const { data: rows = [], isLoading } = useQuery({
		queryKey: ['review-requests-orders'],
		queryFn: async () => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const { data, error } = await (supabase as any)
				.from('orders')
				.select('id, paid_at, created_at, channel, customers(full_name, email), review_requests(status, sent_at, opened_at, submitted_at, error)')
				.eq('payment_status', 'paid')
				.neq('channel', 'ml')
				.order('paid_at', { ascending: false, nullsFirst: false })
				.limit(300);
			if (error) throw new Error(error.message);
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			return ((data ?? []) as any[]).map(r => ({
				...r,
				customers: Array.isArray(r.customers) ? r.customers[0] ?? null : r.customers,
				review_requests: Array.isArray(r.review_requests) ? r.review_requests[0] ?? null : r.review_requests,
			})) as Row[];
		},
	});

	const pedir = useMutation({
		mutationFn: async ({ id, resend }: { id: number; resend: boolean }) => {
			setBusy(id);
			return invokeReviewRequest<{ email?: string }>({ order_id: id, resend });
		},
		onSuccess: (r, { resend }) => {
			toast.success(`${resend ? 'Reenviado' : 'Pedido de reseña enviado'}${r?.email ? ` a ${r.email}` : ''}`);
			qc.invalidateQueries({ queryKey: ['review-requests-orders'] });
		},
		onError: (e: Error) => toast.error(e.message),
		onSettled: () => setBusy(null),
	});

	const visibles = useMemo(() => {
		const t = q.trim().toLowerCase();
		return rows.filter(r => {
			const enviado = r.review_requests?.status === 'sent';
			if (filtro === 'enviados' && !enviado) return false;
			if (filtro === 'sin' && enviado) return false;
			if (!t) return true;
			return (
				String(r.id).includes(t) ||
				(r.customers?.full_name ?? '').toLowerCase().includes(t) ||
				(r.customers?.email ?? '').toLowerCase().includes(t)
			);
		});
	}, [rows, filtro, q]);

	const enviados = rows.filter(r => r.review_requests?.status === 'sent').length;
	const respondidos = rows.filter(r => r.review_requests?.submitted_at).length;

	return (
		<div className='space-y-4'>
			<div className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
				<h2 className='font-bold text-ink-900'>Pedidos de reseña</h2>
				<p className='text-sm text-ink-500'>
					A quién se le pidió la reseña, si abrió el link y si respondió. Con el botón se la pedís a cualquier compra
					ahora mismo, sin esperar los días del mail automático (una vez por compra; después se puede reenviar).
				</p>
				<p className='mt-2 text-sm text-ink-700'>
					<b>{enviados}</b> enviados · <b>{respondidos}</b> respondieron
					{enviados > 0 && ` (${Math.round((respondidos / enviados) * 100)}%)`}
				</p>
			</div>

			<div className='flex flex-wrap items-center gap-2'>
				{(
					[
						['todos', 'Todas las compras'],
						['enviados', 'Ya se pidió'],
						['sin', 'Sin pedir'],
					] as [Filtro, string][]
				).map(([k, label]) => (
					<button
						key={k}
						onClick={() => setFiltro(k)}
						className={`rounded-full px-3 py-1.5 text-sm font-semibold ${
							filtro === k ? 'bg-ink-900 text-white' : 'bg-ink-100 text-ink-600 hover:bg-ink-200'
						}`}
					>
						{label}
					</button>
				))}
				<input
					value={q}
					onChange={e => setQ(e.target.value)}
					placeholder='Buscar por nombre, mail o nº de pedido'
					className='input-base ml-auto w-full sm:w-72'
				/>
			</div>

			<div className='overflow-x-auto rounded-2xl border border-ink-200/70 bg-white shadow-soft'>
				{isLoading ? (
					<p className='p-5 text-sm text-ink-400'>Cargando…</p>
				) : visibles.length === 0 ? (
					<p className='p-5 text-sm text-ink-400'>No hay compras para mostrar.</p>
				) : (
					<table className='w-full text-sm'>
						<thead className='bg-ink-50 text-left text-xs text-ink-500'>
							<tr>
								<th className='px-3 py-2 font-medium'>Pedido</th>
								<th className='px-3 py-2 font-medium'>Cliente</th>
								<th className='px-3 py-2 font-medium'>Compra</th>
								<th className='px-3 py-2 font-medium'>Pedido de reseña</th>
								<th className='px-3 py-2 font-medium'>Respondió</th>
								<th className='px-3 py-2' />
							</tr>
						</thead>
						<tbody>
							{visibles.map(r => {
								const rr = r.review_requests;
								const enviado = rr?.status === 'sent';
								const sinMail = !r.customers?.email;
								return (
									<tr key={r.id} className='border-t border-ink-100'>
										<td className='px-3 py-2'>
											<Link to={`/dashboard/ordenes/${r.id}`} className='font-semibold text-brand-700 hover:underline'>
												#{r.id}
											</Link>
										</td>
										<td className='px-3 py-2'>
											<div className='font-medium text-ink-800'>{r.customers?.full_name ?? '—'}</div>
											<div className='text-xs text-ink-500'>{r.customers?.email ?? 'sin mail'}</div>
										</td>
										<td className='px-3 py-2 text-ink-600'>{fecha(r.paid_at ?? r.created_at)}</td>
										<td className='px-3 py-2'>
											{enviado ? (
												<>
													<span className='text-emerald-700'>Enviado {fecha(rr!.sent_at)}</span>
													<div className='text-xs text-ink-500'>
														{rr!.opened_at ? `Abrió el link ${fecha(rr!.opened_at)}` : 'Todavía no abrió el link'}
													</div>
												</>
											) : rr?.status === 'failed' ? (
												<span className='text-rose-700' title={rr.error ?? ''}>Falló el envío</span>
											) : rr?.status === 'skipped' ? (
												<span className='text-ink-500'>Salteado (ya tenía uno reciente)</span>
											) : (
												<span className='text-ink-400'>—</span>
											)}
										</td>
										<td className='px-3 py-2'>
											{rr?.submitted_at ? (
												<span className='font-semibold text-emerald-700'>Sí · {fecha(rr.submitted_at)}</span>
											) : (
												<span className='text-ink-400'>—</span>
											)}
										</td>
										<td className='px-3 py-2 text-right'>
											{!rr?.submitted_at && (
												<button
													disabled={sinMail || busy === r.id}
													onClick={() => {
														if (enviado && !window.confirm(`¿Reenviar el pedido de reseña a ${r.customers?.email}?`)) return;
														pedir.mutate({ id: r.id, resend: enviado });
													}}
													className='whitespace-nowrap rounded-lg border border-ink-200 px-3 py-1.5 text-xs font-semibold text-ink-700 hover:bg-ink-50 disabled:opacity-40'
												>
													{busy === r.id ? 'Enviando…' : enviado ? 'Reenviar' : 'Pedir reseña'}
												</button>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				)}
			</div>
		</div>
	);
};
