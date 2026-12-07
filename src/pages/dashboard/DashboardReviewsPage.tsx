import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
	HiOutlineStar,
	HiStar,
	HiOutlineCheck,
	HiOutlineXMark,
	HiOutlineTrash,
	HiOutlinePaperAirplane,
	HiOutlineShieldCheck,
	HiPlay,
} from 'react-icons/hi2';
import { Link } from 'react-router-dom';
import {
	getAdminReviews,
	updateReview,
	deleteReview,
	getReviewRequestStats,
	invokeReviewRequest,
	reviewMediaUrl,
	REVIEWS_CONFIG_DEFAULTS,
	type AdminReview,
	type ReviewStatus,
	type ReviewsConfig,
} from '../../actions/reviews';
import { getAppSettings, updateAppSetting } from '../../actions';
import { Loader } from '../../components/shared/Loader';
import { NumInput } from '../../components/dashboard/NumInput';
import { ReviewRequestsSection } from '../../components/dashboard/ReviewRequestsSection';

/**
 * Reseñas de clientes: moderación + configuración del mail automático.
 *
 * Nada se muestra en la home sin aprobación. Las destacadas van primero; el
 * resto aprobado aparece si tiene al menos `min_rating_home` estrellas.
 */

type Tab = 'moderar' | 'pedidos' | 'config';
type Filtro = ReviewStatus | 'all';

const FILTROS: [Filtro, string][] = [
	['pending', 'Pendientes'],
	['approved', 'Aprobadas'],
	['rejected', 'Rechazadas'],
	['all', 'Todas'],
];

const statusBadge: Record<ReviewStatus, string> = {
	pending: 'bg-amber-100 text-amber-800',
	approved: 'bg-emerald-100 text-emerald-800',
	rejected: 'bg-rose-100 text-rose-800',
};
const statusLabel: Record<ReviewStatus, string> = {
	pending: 'Pendiente',
	approved: 'Aprobada',
	rejected: 'Rechazada',
};

const fecha = (iso: string) =>
	new Date(iso).toLocaleDateString('es-UY', { day: '2-digit', month: 'short', year: 'numeric' });

export const DashboardReviewsPage = () => {
	const [tab, setTab] = useState<Tab>('moderar');

	return (
		<div className='max-w-5xl space-y-6'>
			<div>
				<h1 className='flex items-center gap-2 text-2xl font-bold text-ink-900'>
					<HiOutlineStar className='text-brand-600' /> Reseñas
				</h1>
				<p className='text-sm text-ink-500'>
					Lo que dejan los clientes desde el mail que les llega a los días de comprar.
					Nada aparece en la home hasta que lo aprobás.
				</p>
			</div>

			<div className='flex gap-1 border-b border-ink-200'>
				{(
					[
						['moderar', 'Moderar'],
						['pedidos', 'Pedidos de reseña'],
						['config', 'Mail automático'],
					] as [Tab, string][]
				).map(([key, label]) => (
					<button
						key={key}
						onClick={() => setTab(key)}
						className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors ${
							tab === key
								? 'border-brand-600 text-brand-700'
								: 'border-transparent text-ink-500 hover:text-ink-800'
						}`}
					>
						{label}
					</button>
				))}
			</div>

			{tab === 'moderar' ? <ModerationSection /> : tab === 'pedidos' ? <ReviewRequestsSection /> : <ConfigSection />}
		</div>
	);
};

/* ------------------------------------------------------------------ */
/* Moderación                                                          */
/* ------------------------------------------------------------------ */

const ModerationSection = () => {
	const qc = useQueryClient();
	const [filtro, setFiltro] = useState<Filtro>('pending');
	const { data: reviews = [], isLoading } = useQuery({
		queryKey: ['admin-reviews', filtro],
		queryFn: () => getAdminReviews(filtro),
	});

	const invalidate = () => {
		qc.invalidateQueries({ queryKey: ['admin-reviews'] });
		qc.invalidateQueries({ queryKey: ['public-reviews'] });
	};

	const { mutate: patch, isPending: patching } = useMutation({
		mutationFn: ({ id, data }: { id: string; data: Parameters<typeof updateReview>[1] }) =>
			updateReview(id, data),
		onSuccess: invalidate,
		onError: (e: Error) => toast.error(e.message),
	});

	const { mutate: remove } = useMutation({
		mutationFn: (r: AdminReview) => deleteReview(r),
		onSuccess: () => {
			toast.success('Reseña eliminada');
			invalidate();
		},
		onError: (e: Error) => toast.error(e.message),
	});

	return (
		<div className='space-y-4'>
			<div className='flex flex-wrap gap-2'>
				{FILTROS.map(([key, label]) => (
					<button
						key={key}
						onClick={() => setFiltro(key)}
						className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
							filtro === key ? 'bg-ink-900 text-white' : 'bg-white text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50'
						}`}
					>
						{label}
					</button>
				))}
			</div>

			{isLoading ? (
				<Loader />
			) : reviews.length === 0 ? (
				<div className='rounded-2xl border border-ink-200 bg-white p-8 text-center text-sm text-ink-400'>
					{filtro === 'pending' ? 'No hay reseñas esperando revisión.' : 'No hay reseñas en esta lista.'}
				</div>
			) : (
				<div className='space-y-3'>
					{reviews.map(r => (
						<div key={r.id} className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
							<div className='flex flex-wrap items-start justify-between gap-3'>
								<div className='space-y-1'>
									<div className='flex items-center gap-2'>
										<div className='flex'>
											{[1, 2, 3, 4, 5].map(n => (
												<HiStar key={n} size={18} className={n <= r.rating ? 'text-amber-400' : 'text-ink-200'} />
											))}
										</div>
										<span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusBadge[r.status]}`}>
											{statusLabel[r.status]}
										</span>
										{r.featured && (
											<span className='rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-semibold text-brand-700'>
												Destacada
											</span>
										)}
									</div>
									<p className='text-sm font-semibold text-ink-900'>
										{r.author_name}
										<span className='font-normal text-ink-400'>
											{' '}· {r.customer?.email ?? 'sin mail'} · {fecha(r.created_at)}
										</span>
									</p>
									<p className='text-xs text-ink-500'>
										<Link to={`/dashboard/ordenes/${r.order_id}`} className='hover:underline'>
											Pedido #{r.order_id}
										</Link>
										{r.product?.name && <> · {r.product.name}</>}
									</p>
								</div>

								<div className='flex flex-wrap gap-2'>
									{r.status !== 'approved' && (
										<button
											disabled={patching}
											onClick={() => patch({ id: r.id, data: { status: 'approved' } })}
											className='flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60'
										>
											<HiOutlineCheck size={14} /> Aprobar
										</button>
									)}
									{r.status !== 'rejected' && (
										<button
											disabled={patching}
											onClick={() => patch({ id: r.id, data: { status: 'rejected', featured: false } })}
											className='flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50 disabled:opacity-60'
										>
											<HiOutlineXMark size={14} /> Rechazar
										</button>
									)}
									<button
										disabled={patching || r.status !== 'approved'}
										title={r.status !== 'approved' ? 'Primero aprobala' : undefined}
										onClick={() => patch({ id: r.id, data: { featured: !r.featured } })}
										className='flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-40'
									>
										<HiOutlineStar size={14} /> {r.featured ? 'Quitar de destacadas' : 'Destacar en la home'}
									</button>
									<button
										onClick={() => {
											if (window.confirm('¿Eliminar esta reseña y sus archivos? No se puede deshacer.')) remove(r);
										}}
										className='flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-ink-500 ring-1 ring-ink-200 hover:bg-ink-50'
									>
										<HiOutlineTrash size={14} /> Eliminar
									</button>
								</div>
							</div>

							{r.comment ? (
								<p className='mt-3 whitespace-pre-line text-sm text-ink-700'>{r.comment}</p>
							) : (
								<p className='mt-3 text-sm italic text-ink-400'>Sin comentario (sólo estrellas).</p>
							)}

							{r.media.length > 0 && (
								<div className='mt-3 flex flex-wrap gap-2'>
									{r.media.map(m => (
										<a
											key={m.path}
											href={reviewMediaUrl(m.path)}
											target='_blank'
											rel='noreferrer'
											className='relative h-24 w-24 overflow-hidden rounded-lg bg-ink-100'
										>
											{m.type === 'image' ? (
												<img src={reviewMediaUrl(m.path)} alt='' loading='lazy' className='h-full w-full object-cover' />
											) : (
												<>
													<video
														src={`${reviewMediaUrl(m.path)}#t=0.1`}
														preload='metadata'
														muted
														className='h-full w-full object-cover'
													/>
													<span className='absolute inset-0 flex items-center justify-center bg-black/25'>
														<HiPlay className='text-white' size={24} />
													</span>
												</>
											)}
										</a>
									))}
								</div>
							)}

							{r.featured && (
								<label className='mt-3 flex items-center gap-2 text-xs text-ink-500'>
									Orden entre destacadas
									<input
										type='number'
										className='w-20 rounded-lg border border-ink-200 p-1 text-xs'
										defaultValue={r.position ?? ''}
										placeholder='—'
										onBlur={e => {
											const v = e.target.value === '' ? null : Number(e.target.value);
											if (v !== r.position) patch({ id: r.id, data: { position: v } });
										}}
									/>
									<span>(menor = primero)</span>
								</label>
							)}
						</div>
					))}
				</div>
			)}
		</div>
	);
};

/* ------------------------------------------------------------------ */
/* Configuración del mail                                              */
/* ------------------------------------------------------------------ */

const KEY = 'reviews_config';

const ConfigSection = () => {
	const qc = useQueryClient();
	const { data: settings, isLoading } = useQuery({ queryKey: ['app_settings'], queryFn: getAppSettings });
	const { data: stats } = useQuery({ queryKey: ['review-request-stats'], queryFn: getReviewRequestStats });

	const [cfg, setCfg] = useState<ReviewsConfig>(REVIEWS_CONFIG_DEFAULTS);
	const [excluidos, setExcluidos] = useState('');
	const [previewTo, setPreviewTo] = useState('');
	const [dryResult, setDryResult] = useState<string | null>(null);

	useEffect(() => {
		if (!settings) return;
		const v = settings.get(KEY) as Partial<ReviewsConfig> | undefined;
		if (!v) return;
		const merged = { ...REVIEWS_CONFIG_DEFAULTS, ...v };
		setCfg(merged);
		setExcluidos((merged.exclude_emails ?? []).join(', '));
	}, [settings]);

	const { mutate: guardar, isPending } = useMutation({
		mutationFn: async (next: ReviewsConfig) => {
			if (next.days_after < 1) throw new Error('Los días después de la compra tienen que ser al menos 1.');
			await updateAppSetting(KEY, next);
			return next;
		},
		onSuccess: next => {
			setCfg(next);
			toast.success('Configuración guardada');
			qc.invalidateQueries({ queryKey: ['app_settings'] });
			qc.invalidateQueries({ queryKey: ['public-reviews'] });
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const onSave = () => {
		const next: ReviewsConfig = {
			...cfg,
			exclude_emails: excluidos.split(',').map(x => x.trim().toLowerCase()).filter(Boolean),
		};
		// Al encender por primera vez, la fecha de corte es AHORA: las compras
		// viejas no reciben el mail.
		if (next.enabled && !next.start_from) next.start_from = new Date().toISOString();
		guardar(next);
	};

	const { mutate: preview, isPending: sendingPreview } = useMutation({
		mutationFn: () => {
			const to = previewTo.trim();
			if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('Escribí un mail válido');
			return invokeReviewRequest({ preview: true, to });
		},
		onSuccess: () => toast.success('Mail de prueba enviado'),
		onError: (e: Error) => toast.error(e.message),
	});

	const { mutate: dryRun, isPending: runningDry } = useMutation({
		mutationFn: () =>
			invokeReviewRequest<{ evaluados?: number; resultados?: { would_send?: boolean }[]; skipped?: string }>({
				dry_run: true,
				force: true,
			}),
		onSuccess: r => {
			if (r.skipped) setDryResult(r.skipped);
			else {
				const saldrian = (r.resultados ?? []).filter(x => x.would_send).length;
				setDryResult(
					`Hoy saldrían ${saldrian} mail${saldrian === 1 ? '' : 's'} (de ${r.evaluados ?? 0} compras evaluadas). No se envió nada.`
				);
			}
		},
		onError: (e: Error) => toast.error(e.message),
	});

	if (isLoading) return <Loader />;

	const startFromDate = cfg.start_from ? new Date(cfg.start_from).toLocaleDateString('en-CA') : '';

	return (
		<div className='space-y-4'>
			<div
				className={`flex items-start gap-3 rounded-xl border p-4 ${
					cfg.enabled ? 'border-emerald-300 bg-emerald-50' : 'border-ink-200 bg-ink-50'
				}`}
			>
				{cfg.enabled ? (
					<HiOutlinePaperAirplane className='mt-0.5 shrink-0 text-emerald-600' size={20} />
				) : (
					<HiOutlineShieldCheck className='mt-0.5 shrink-0 text-ink-400' size={20} />
				)}
				<div>
					<p className='font-bold text-ink-900'>
						{cfg.enabled ? 'Encendido: se envían mails a clientes reales' : 'Apagado — no sale ningún mail'}
					</p>
					<p className='text-[13px] text-ink-600'>
						Corre una vez por día a las 10:00. Le escribe a cada compra cobrada (web o venta
						manual con mail; no Mercado Libre) a los {cfg.days_after} días, una sola vez por pedido.
					</p>
				</div>
			</div>

			{stats && (
				<div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
					{[
						['Mails enviados', stats.sent],
						['Abrieron el link', stats.opened],
						['Dejaron reseña', stats.submitted],
						['Fallidos', stats.failed],
					].map(([label, n]) => (
						<div key={label as string} className='rounded-xl border border-ink-200/70 bg-white p-3'>
							<p className='text-[11px] uppercase tracking-wide text-ink-400'>{label}</p>
							<p className='text-xl font-bold text-ink-900'>{n}</p>
						</div>
					))}
				</div>
			)}

			<div className='space-y-4 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
				<label className='flex cursor-pointer items-start gap-3'>
					<input
						type='checkbox'
						checked={cfg.enabled}
						onChange={e => setCfg(c => ({ ...c, enabled: e.target.checked }))}
						className='mt-1 h-4 w-4'
					/>
					<span>
						<span className='block text-sm font-semibold text-ink-800'>Enviar el mail automático</span>
						<span className='block text-[12px] text-ink-500'>
							Al encenderlo por primera vez, la fecha de corte queda en hoy: las compras anteriores no
							reciben nada.
						</span>
					</span>
				</label>

				<div className='grid grid-cols-1 gap-4 sm:grid-cols-3'>
					<Campo label='Días después de la compra'>
						<NumInput
							className='w-full rounded-lg border border-ink-200 p-2 text-sm'
							value={cfg.days_after}
							min={1}
							onChange={n => setCfg(c => ({ ...c, days_after: n }))}
						/>
					</Campo>
					<Campo
						label='Sólo compras desde'
						hint='Fecha de corte. Vacía + encendido = hoy. Las compras de antes no reciben el mail.'
					>
						<input
							type='date'
							className='w-full rounded-lg border border-ink-200 p-2 text-sm'
							value={startFromDate}
							onChange={e =>
								setCfg(c => ({
									...c,
									start_from: e.target.value ? new Date(`${e.target.value}T00:00:00-03:00`).toISOString() : null,
								}))
							}
						/>
					</Campo>
					<Campo label='Máximo por día'>
						<NumInput
							className='w-full rounded-lg border border-ink-200 p-2 text-sm'
							value={cfg.max_per_run}
							min={1}
							onChange={n => setCfg(c => ({ ...c, max_per_run: n }))}
						/>
					</Campo>
					<Campo label='Mínimo de estrellas para la home' hint='Las destacadas se muestran igual.'>
						<NumInput
							className='w-full rounded-lg border border-ink-200 p-2 text-sm'
							value={cfg.min_rating_home}
							min={1}
							onChange={n => setCfg(c => ({ ...c, min_rating_home: Math.min(Math.max(n, 1), 5) }))}
						/>
					</Campo>
					<Campo label='Reseñas en la home (máx.)'>
						<NumInput
							className='w-full rounded-lg border border-ink-200 p-2 text-sm'
							value={cfg.home_limit}
							min={1}
							onChange={n => setCfg(c => ({ ...c, home_limit: Math.min(n, 50) }))}
						/>
					</Campo>
					<Campo label='No repetir al mismo cliente (días)' hint='Si compró varias veces seguidas, recibe un solo mail.'>
						<NumInput
							className='w-full rounded-lg border border-ink-200 p-2 text-sm'
							value={cfg.dedupe_days}
							min={0}
							onChange={n => setCfg(c => ({ ...c, dedupe_days: n }))}
						/>
					</Campo>
				</div>

				<div className='rounded-xl border border-emerald-200 bg-emerald-50/50 p-4'>
					<label className='flex items-center gap-2 text-sm font-semibold text-ink-900'>
						<input
							type='checkbox'
							checked={cfg.reward_enabled}
							onChange={e => setCfg(c => ({ ...c, reward_enabled: e.target.checked }))}
							className='h-4 w-4 accent-brand-600'
						/>
						Regalar un cupón por la primera reseña
					</label>
					<p className='mt-1 text-xs text-ink-500'>
						Se emite apenas el cliente envía la reseña (sólo la primera vez), se lo mostramos en la pantalla y se lo
						mandamos por mail. Personal, de un solo uso, con cualquier medio de pago y no acumulable. El mail de
						reseña ya lo anuncia.
					</p>
					{cfg.reward_enabled && (
						<div className='mt-3 grid grid-cols-2 gap-4 sm:max-w-md'>
							<Campo label='Descuento (%)'>
								<NumInput
									className='w-full rounded-lg border border-ink-200 p-2 text-sm'
									value={cfg.reward_percent}
									min={1}
									onChange={n => setCfg(c => ({ ...c, reward_percent: Math.min(Math.max(n, 1), 90) }))}
								/>
							</Campo>
							<Campo label='Vence a los (días)'>
								<NumInput
									className='w-full rounded-lg border border-ink-200 p-2 text-sm'
									value={cfg.reward_valid_days}
									min={1}
									onChange={n => setCfg(c => ({ ...c, reward_valid_days: Math.min(Math.max(n, 1), 365) }))}
								/>
							</Campo>
						</div>
					)}
				</div>

				<Campo label='Mails excluidos' hint='Separados por coma. Útil para cuentas de prueba.'>
					<input
						className='w-full rounded-lg border border-ink-200 p-2 text-sm'
						value={excluidos}
						onChange={e => setExcluidos(e.target.value)}
						placeholder='prueba@rfstore.uy'
					/>
				</Campo>

				<div className='flex justify-end'>
					<button
						onClick={onSave}
						disabled={isPending}
						className='rounded-full bg-brand-600 px-6 py-2.5 text-sm font-semibold text-white shadow-soft transition-all hover:bg-brand-700 disabled:opacity-60'
					>
						{isPending ? 'Guardando…' : 'Guardar'}
					</button>
				</div>
			</div>

			<div className='space-y-3 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
				<h3 className='font-bold text-ink-900'>Probar</h3>
				<div className='flex flex-col gap-2 sm:flex-row'>
					<input
						type='email'
						className='flex-1 rounded-lg border border-ink-200 p-2 text-sm'
						placeholder='tumail@gmail.com'
						value={previewTo}
						onChange={e => setPreviewTo(e.target.value)}
					/>
					<button
						onClick={() => preview()}
						disabled={sendingPreview}
						className='rounded-full bg-ink-900 px-5 py-2 text-sm font-semibold text-white disabled:opacity-60'
					>
						{sendingPreview ? 'Enviando…' : 'Enviar mail de prueba'}
					</button>
				</div>
				<p className='text-[12px] text-ink-500'>
					Manda un ejemplo con productos inventados. No toca pedidos ni reseñas; el link del ejemplo no
					sirve para dejar una reseña.
				</p>
				<div className='flex flex-wrap items-center gap-3 border-t border-ink-100 pt-3'>
					<button
						onClick={() => dryRun()}
						disabled={runningDry}
						className='rounded-full bg-white px-5 py-2 text-sm font-semibold text-ink-700 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-60'
					>
						{runningDry ? 'Calculando…' : '¿A quién le escribiría hoy?'}
					</button>
					{dryResult && <p className='text-[13px] text-ink-600'>{dryResult}</p>}
				</div>
				<p className='text-[12px] text-ink-500'>
					Usa la configuración GUARDADA. Si la fecha de corte está vacía, no le escribe a nadie.
				</p>
			</div>
		</div>
	);
};

const Campo = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
	<label className='block'>
		<span className='mb-1 block text-[13px] font-semibold text-ink-700'>{label}</span>
		{children}
		{hint && <span className='mt-1 block text-[11px] text-ink-500'>{hint}</span>}
	</label>
);
