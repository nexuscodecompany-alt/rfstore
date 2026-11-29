import { useMemo, useState } from 'react';
import {
	HiOutlineBanknotes,
	HiOutlineClipboardDocumentList,
	HiOutlineReceiptPercent,
	HiOutlineArrowTrendingUp,
	HiOutlineArrowTrendingDown,
	HiOutlineArrowPath,
	HiOutlineCalendarDays,
	HiOutlineChevronLeft,
	HiOutlineChevronRight,
} from 'react-icons/hi2';
import { useDashboardMetrics } from '../../hooks/dashboard/useDashboardMetrics';
import { useUsdUyuRate } from '../../hooks';
import { formatPrice, formatMoneyCur } from '../../helpers';
import type { TopProduct, DashboardOverview } from '../../actions/dashboard';
import { AbandonedCartsSection } from '../../components/dashboard/AbandonedCartsSection';

/* ---------- helpers de fecha ---------- */
// Fecha local, NO UTC: con toISOString() a partir de las 21:00 de Uruguay el día
// ya salta al siguiente, y eso corría el 1º de mes un día antes de tiempo.
const toISODate = (d: Date) =>
	`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const presetRange = (days: number) => {
	const to = new Date();
	const from = new Date();
	from.setDate(from.getDate() - (days - 1));
	return { from: toISODate(from), to: toISODate(to) };
};

// Mes en curso: del 1º al día de hoy. Es el filtro por DEFECTO del dashboard, así
// cuando arranca un mes nuevo ya se ve el panorama del mes sin tocar el filtro.
const monthRange = () => {
	const now = new Date();
	return {
		from: toISODate(new Date(now.getFullYear(), now.getMonth(), 1)),
		to: toISODate(now),
	};
};

// Mes entero a partir de un año/mes (mes 0-11). Si es el mes en curso corta en
// hoy, igual que "Este mes"; los meses pasados van del 1º al último día.
const fullMonthRange = (year: number, month: number) => {
	const now = new Date();
	const isCurrent = year === now.getFullYear() && month === now.getMonth();
	return {
		from: toISODate(new Date(year, month, 1)),
		to: toISODate(isCurrent ? now : new Date(year, month + 1, 0)),
	};
};

const monthLabel = (year: number, month: number) => {
	const s = new Date(year, month, 1).toLocaleDateString('es-UY', {
		month: 'long',
		year: 'numeric',
	});
	return s.charAt(0).toUpperCase() + s.slice(1);
};

const num = (n: number) => Number(n || 0).toLocaleString('es-UY');

const pct = (n: number) =>
	`${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

const deltaPercent = (current: number, prev: number): number | null => {
	if (!prev || prev === 0) return current > 0 ? 100 : null;
	return ((current - prev) / prev) * 100;
};

/* ---------- subcomponentes ---------- */
interface StatCardProps {
	icon: React.ReactNode;
	label: string;
	value: string;
	sub?: string;
	delta?: number | null;
	tone?: 'brand' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate';
}

const toneStyles: Record<string, string> = {
	brand: 'bg-brand-50 text-brand-600',
	emerald: 'bg-emerald-50 text-emerald-600',
	amber: 'bg-amber-50 text-amber-600',
	rose: 'bg-rose-50 text-rose-600',
	violet: 'bg-violet-50 text-violet-600',
	slate: 'bg-ink-100 text-ink-600',
};

const StatCard = ({
	icon,
	label,
	value,
	sub,
	delta,
	tone = 'brand',
}: StatCardProps) => (
	<div className='group relative rounded-2xl border border-ink-200/70 bg-white p-4 sm:p-5 shadow-soft transition-all hover:shadow-card-hover hover:-translate-y-0.5'>
		<div className='flex items-start justify-between gap-3'>
			<div className='min-w-0'>
				<p className='text-xs font-medium uppercase tracking-wider text-ink-500'>
					{label}
				</p>
				<p className='mt-1.5 text-xl sm:text-2xl font-bold text-ink-900 truncate'>
					{value}
				</p>
				{sub && <p className='mt-1 text-xs text-ink-500'>{sub}</p>}
			</div>
			<div
				className={`shrink-0 grid place-items-center w-10 h-10 rounded-xl ${toneStyles[tone]}`}
			>
				{icon}
			</div>
		</div>
		{delta !== undefined && delta !== null && (
			<div className='mt-3 flex items-center gap-1 text-xs font-semibold'>
				<span
					className={`inline-flex items-center gap-0.5 ${
						delta >= 0 ? 'text-emerald-600' : 'text-rose-600'
					}`}
				>
					{delta >= 0 ? (
						<HiOutlineArrowTrendingUp size={14} />
					) : (
						<HiOutlineArrowTrendingDown size={14} />
					)}
					{pct(delta)}
				</span>
				<span className='text-ink-400 font-normal'>vs período anterior</span>
			</div>
		)}
	</div>
);

// Tarjeta de ganancia NETA real por moneda, con su desglose completo.
const NetProfitCard = ({
	label,
	currency,
	orders,
	revenue,
	cost,
	commission,
	shipping,
	other,
	discount = 0,
}: {
	label: string;
	currency: 'UYU' | 'USD';
	orders: number;
	revenue: number;
	cost: number;
	commission: number;
	shipping: number;
	other: number;
	// Cupones: ya vienen restados de `revenue` (es lo que pagó el cliente);
	// se muestran aparte para que se vea que cuentan.
	discount?: number;
}) => {
	const gross = revenue - cost;
	const net = gross - commission - shipping - other;
	const netPct = revenue > 0 ? (net / revenue) * 100 : 0;
	const Line = ({
		label,
		value,
		minus,
	}: {
		label: string;
		value: number;
		minus?: boolean;
	}) =>
		value > 0 || !minus ? (
			<div className='flex justify-between'>
				<span className='text-ink-500'>{label}</span>
				<span className={minus ? 'text-rose-600' : 'font-medium text-ink-700'}>
					{minus ? '− ' : ''}
					{formatMoneyCur(value, currency)}
				</span>
			</div>
		) : null;
	return (
		<div className='rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/80 to-white p-5 shadow-soft'>
			<div className='flex items-center justify-between'>
				<span className='text-sm font-semibold text-ink-700'>{label}</span>
				<span className='text-xs text-ink-400'>{num(orders)} ventas</span>
			</div>
			<p className='mt-1 text-3xl font-extrabold text-emerald-600'>
				{formatMoneyCur(revenue, currency)}
			</p>
			<p className='text-xs text-ink-500'>
				vendido · ganancia neta {formatMoneyCur(net, currency)}
				{revenue > 0 ? ` (${netPct.toFixed(1)}% sobre venta)` : ''}
			</p>
			<div className='mt-4 space-y-1 border-t border-emerald-100 pt-3 text-xs'>
				{discount > 0 && (
					<>
						<Line label='Vendido a precio de lista' value={revenue + discount} />
						<Line label='Cupones de descuento' value={discount} minus />
					</>
				)}
				<Line label={discount > 0 ? 'Cobrado (con cupones)' : 'Vendido'} value={revenue} />
				<Line label='Costo CDR (con IVA 22%)' value={cost} minus />
				<div className='flex justify-between text-ink-400'>
					<span>= Ganancia bruta (antes de comisión y envío)</span>
					<span>{formatMoneyCur(gross, currency)}</span>
				</div>
				<Line label='Comisión Mercado Libre' value={commission} minus />
				<Line label='Envíos' value={shipping} minus />
				<Line label='Otros costos' value={other} minus />
				<div className='mt-1 flex justify-between border-t border-emerald-100 pt-2 font-bold text-emerald-700'>
					<span>= Ganancia neta real</span>
					<span>{formatMoneyCur(net, currency)}</span>
				</div>
			</div>
		</div>
	);
};

// Suma pesos + dólares en UN total (en pesos), convirtiendo los USD al dólar BROU
// (fuente única de toda la web: edge function get-fx-rate).
const CombinedTotalCard = ({
	o,
	rate,
}: {
	o: DashboardOverview;
	rate: number;
}) => {
	const uyuNet =
		o.uyu_revenue - o.uyu_cost - o.uyu_commission - o.uyu_shipping - o.uyu_other;
	const usdNet =
		o.usd_revenue - o.usd_cost - o.usd_commission - o.usd_shipping - o.usd_other;
	const canConvert = rate > 0;
	const totalNet = uyuNet + (canConvert ? usdNet * rate : 0);
	const totalRev = o.uyu_revenue + (canConvert ? o.usd_revenue * rate : 0);
	const pct = totalRev > 0 ? (totalNet / totalRev) * 100 : 0;
	const hasUsd = o.usd_orders > 0;
	return (
		<div className='rounded-2xl bg-gradient-to-br from-emerald-600 to-emerald-700 p-5 text-white shadow-card-hover'>
			<div className='flex items-center justify-between'>
				<span className='text-sm font-semibold'>
					Total vendido (todo convertido a pesos)
				</span>
				<span className='text-xs text-emerald-100'>
					{num(o.uyu_orders + o.usd_orders)} ventas
				</span>
			</div>
			<p className='mt-1 text-4xl font-extrabold tracking-tight'>
				{formatMoneyCur(totalRev, 'UYU')}
			</p>
			<p className='text-xs text-emerald-100'>
				ganancia neta {formatMoneyCur(totalNet, 'UYU')}
				{totalRev > 0 ? ` · ${pct.toFixed(1)}% sobre venta` : ''}
			</p>
			{hasUsd && (
				<p className='mt-2 border-t border-white/20 pt-2 text-xs text-emerald-50'>
					{canConvert
						? `Incluye ${formatMoneyCur(usdNet, 'USD')} de ganancia en dólares, convertidos al dólar BROU de hoy ($U ${rate.toFixed(2)} por US$).`
						: 'No se pudo traer el dólar BROU — mostrando solo pesos por ahora.'}
				</p>
			)}
		</div>
	);
};

// Corte por forma de pago (ingreso en USD interno).
const paymentLabels: Record<string, string> = {
	mp: 'Mercado Pago',
	transfer: 'Transferencia',
	deposit: 'Depósito',
	placetopay: 'Tarjeta (Getnet)',
	ml: 'Mercado Libre',
	manual: 'Manual',
	otro: 'Otro',
};
const PaymentBreakdown = ({
	items,
}: {
	items: { method: string; count: number; revenue_usd: number }[];
}) => {
	if (!items.length)
		return (
			<p className='py-4 text-center text-sm text-ink-400'>
				Sin ventas pagadas en el período.
			</p>
		);
	const total = items.reduce((s, i) => s + Number(i.revenue_usd), 0) || 1;
	return (
		<div className='grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5'>
			{items.map(i => {
				const share = (Number(i.revenue_usd) / total) * 100;
				return (
					<div
						key={i.method}
						className='rounded-xl border border-ink-100 bg-ink-50/40 p-3'
					>
						<p className='text-xs font-medium text-ink-500'>
							{paymentLabels[i.method] ?? i.method}
						</p>
						<p className='mt-0.5 text-lg font-bold text-ink-900'>
							{formatPrice(Number(i.revenue_usd))}
						</p>
						<p className='text-xs text-ink-400'>
							{num(i.count)} ventas · {share.toFixed(0)}%
						</p>
					</div>
				);
			})}
		</div>
	);
};

/**
 * Separador de grupo. El panel tenía todas las tarjetas seguidas y no se sabía
 * dónde terminaba un tema y empezaba otro: ahora Ganancia / Ventas / Clientes /
 * Catálogo se leen como bloques distintos.
 */
const GroupTitle = ({ title, hint }: { title: string; hint: string }) => (
	<div className='flex items-baseline gap-3 border-b border-ink-200 pb-2 pt-2'>
		<h2 className='text-lg font-bold text-ink-900'>{title}</h2>
		<p className='hidden text-xs text-ink-500 sm:block'>{hint}</p>
	</div>
);

const SectionCard = ({
	title,
	action,
	children,
}: {
	title: string;
	action?: React.ReactNode;
	children: React.ReactNode;
}) => (
	<div className='rounded-2xl border border-ink-200/70 bg-white shadow-soft'>
		<div className='flex items-center justify-between gap-3 border-b border-ink-100 px-5 py-4'>
			<h3 className='font-bold text-ink-900'>{title}</h3>
			{action}
		</div>
		<div className='p-5'>{children}</div>
	</div>
);

const ProductList = ({
	items,
	empty,
}: {
	items: TopProduct[];
	empty: string;
}) => {
	if (!items.length)
		return <p className='py-8 text-center text-sm text-ink-400'>{empty}</p>;

	return (
		<ul className='divide-y divide-ink-100'>
			{items.map((p, i) => (
				<li
					key={p.product_id}
					className='flex items-center gap-3 py-3 first:pt-0 last:pb-0'
				>
					<span className='grid w-6 shrink-0 place-items-center text-xs font-bold text-ink-400'>
						{i + 1}
					</span>
					<div className='h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-ink-100 bg-ink-50'>
						{p.image ? (
							<img
								src={p.image}
								alt={p.name}
								className='h-full w-full object-contain'
							/>
						) : null}
					</div>
					<div className='min-w-0 flex-1'>
						<p className='truncate text-sm font-medium text-ink-800'>
							{p.name}
						</p>
						<p className='text-xs text-ink-500'>
							{num(p.units)} u. · {formatPrice(Number(p.revenue))}
						</p>
					</div>
				</li>
			))}
		</ul>
	);
};

/* ---------- mini gráfico de barras (sin dependencias) ---------- */
const SalesChart = ({
	data,
}: {
	data: { day: string; orders: number; amount: number }[];
}) => {
	const max = Math.max(1, ...data.map(d => Number(d.amount)));
	// Mostramos como máximo ~31 barras para no saturar
	const points = data.length > 45 ? data.filter((_, i) => i % 2 === 0) : data;

	return (
		<div className='flex h-44 items-end gap-1'>
			{points.map(d => {
				const amount = Number(d.amount);
				const h = (amount / max) * 100;
				const label = new Date(d.day + 'T00:00:00').toLocaleDateString(
					'es-UY',
					{ day: '2-digit', month: '2-digit' }
				);
				return (
					<div
						key={d.day}
						className='group relative flex flex-1 flex-col items-center justify-end'
						title={`${label}: ${d.orders} órdenes · ${formatPrice(amount)}`}
					>
						<div
							className='w-full rounded-t bg-gradient-to-t from-brand-600 to-brand-400 transition-all hover:from-brand-700 hover:to-brand-500'
							style={{ height: `${Math.max(amount > 0 ? 4 : 0, h)}%` }}
						/>
					</div>
				);
			})}
		</div>
	);
};

/* ---------- página ---------- */
export const DashboardHomePage = () => {
	const [range, setRange] = useState(() => monthRange());
	const [activePreset, setActivePreset] = useState<string | null>('month');

	// Las fechas van como "YYYY-MM-DD": los bordes del día (y la zona horaria de
	// Uruguay) los resuelve getDashboardData, así queda en un solo lugar.
	const { data, isLoading, isError, refetch, isFetching } =
		useDashboardMetrics(range.from, range.to);

	// Dólar BROU para combinar pesos + dólares en un solo total (en pesos).
	const { data: fx } = useUsdUyuRate();
	const usdRate = fx?.rate ?? 0;

	const o = data?.overview;

	// Conversión = de las órdenes que se generaron en el período, cuántas se
	// cobraron. Antes usaba `concretado_count`, que cuenta el estado
	// "Concretado" — un estado que las ventas de Mercado Libre nunca usan, así
	// que con 65 ventas de ML en el mes el número daba 10% y no significaba nada.
	const conversion = useMemo(() => {
		if (!o || !o.orders_in_period) return 0;
		return (o.paid_orders_in_period / o.orders_in_period) * 100;
	}, [o]);

	const presets = [
		{ id: 'month', label: 'Este mes', range: monthRange },
		{ id: '7', label: '7 días', range: () => presetRange(7) },
		{ id: '30', label: '30 días', range: () => presetRange(30) },
		{ id: '90', label: '90 días', range: () => presetRange(90) },
		{ id: '365', label: '1 año', range: () => presetRange(365) },
	];

	const applyPreset = (preset: (typeof presets)[number]) => {
		setActivePreset(preset.id);
		setRange(preset.range());
	};

	// Navegador de meses (‹ Septiembre 2026 ›): parte del mes de la fecha "hasta"
	// del rango que esté elegido, así también sirve después de un preset o de
	// fechas a mano. No deja avanzar más allá del mes en curso.
	const [navYear, navMonth] = range.to.split('-').map(Number);
	const navMonthIdx = navMonth - 1;
	const now = new Date();
	const isCurrentMonth =
		navYear === now.getFullYear() && navMonthIdx === now.getMonth();
	const isWholeMonth =
		activePreset === 'month' || activePreset === 'month-nav';
	const shiftMonth = (delta: number) => {
		const d = new Date(navYear, navMonthIdx + delta, 1);
		const isNowMonth =
			d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
		setActivePreset(isNowMonth ? 'month' : 'month-nav');
		setRange(fullMonthRange(d.getFullYear(), d.getMonth()));
	};

	return (
		<div className='space-y-6'>
			{/* Encabezado */}
			<div className='flex flex-col gap-1'>
				<h1 className='text-2xl font-bold text-ink-900'>Dashboard</h1>
				<p className='text-sm text-ink-500'>
					Qué está pasando en la tienda en el período seleccionado.
				</p>
			</div>

			{/* Filtros de fecha */}
			<div className='flex flex-col gap-3 rounded-2xl border border-ink-200/70 bg-white p-4 shadow-soft lg:flex-row lg:items-center lg:justify-between'>
				<div className='flex flex-wrap items-center gap-2'>
					<div
						className={`flex items-center rounded-full border transition-all ${
							isWholeMonth
								? 'border-brand-600 bg-brand-50'
								: 'border-ink-200 bg-white'
						}`}
					>
						<button
							onClick={() => shiftMonth(-1)}
							className='grid h-8 w-8 place-items-center rounded-full text-ink-500 transition-all hover:bg-ink-100 hover:text-brand-600'
							title='Mes anterior'
							aria-label='Mes anterior'
						>
							<HiOutlineChevronLeft size={16} />
						</button>
						<button
							onClick={() => shiftMonth(0)}
							className={`min-w-[9.5rem] px-1 text-center text-sm font-semibold ${
								isWholeMonth ? 'text-brand-700' : 'text-ink-600'
							}`}
							title='Ver el mes entero'
						>
							{monthLabel(navYear, navMonthIdx)}
						</button>
						<button
							onClick={() => shiftMonth(1)}
							disabled={isCurrentMonth}
							className='grid h-8 w-8 place-items-center rounded-full text-ink-500 transition-all hover:bg-ink-100 hover:text-brand-600 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent'
							title='Mes siguiente'
							aria-label='Mes siguiente'
						>
							<HiOutlineChevronRight size={16} />
						</button>
					</div>
					{presets.map(p => (
						<button
							key={p.id}
							onClick={() => applyPreset(p)}
							className={`rounded-full px-4 py-1.5 text-sm font-medium transition-all ${
								activePreset === p.id
									? 'bg-brand-600 text-white shadow-soft'
									: 'bg-ink-100 text-ink-600 hover:bg-ink-200'
							}`}
						>
							{p.label}
						</button>
					))}
				</div>

				<div className='flex flex-wrap items-center gap-2'>
					<div className='flex items-center gap-2 rounded-lg border border-ink-200 px-3 py-1.5'>
						<HiOutlineCalendarDays className='text-ink-400' size={18} />
						<input
							type='date'
							value={range.from}
							max={range.to}
							onChange={e => {
								setActivePreset(null);
								setRange(r => ({ ...r, from: e.target.value }));
							}}
							className='bg-transparent text-sm text-ink-700 focus:outline-none'
						/>
						<span className='text-ink-300'>—</span>
						<input
							type='date'
							value={range.to}
							min={range.from}
							max={toISODate(new Date())}
							onChange={e => {
								setActivePreset(null);
								setRange(r => ({ ...r, to: e.target.value }));
							}}
							className='bg-transparent text-sm text-ink-700 focus:outline-none'
						/>
					</div>
					<button
						onClick={() => refetch()}
						className='grid h-9 w-9 place-items-center rounded-lg border border-ink-200 text-ink-500 transition-all hover:bg-ink-50 hover:text-brand-600'
						title='Actualizar'
					>
						<HiOutlineArrowPath
							size={18}
							className={isFetching ? 'animate-spin' : ''}
						/>
					</button>
				</div>
			</div>

			{isError && (
				<div className='rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700'>
					Ocurrió un error al cargar las métricas. Probá actualizar.
				</div>
			)}

			{isLoading || !o ? (
				<MetricsSkeleton />
			) : (
				<>
					{/* ===== GANANCIA primero: neta real + desglose, por moneda ===== */}
					<section className='space-y-3'>
						<div className='text-center'>
							<h2 className='text-lg font-bold text-ink-900'>
								Ventas y ganancia
							</h2>
							<p className='text-xs text-ink-500'>
								Neta real = venta − cupones − costo − comisiones − envíos − otros.
							</p>
						</div>

						{/* Total combinado (pesos + dólares al dólar BROU) */}
						<CombinedTotalCard o={o} rate={usdRate} />

						{/* Detalle por moneda real de venta */}
						<div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
							<NetProfitCard
								label='En pesos (UYU)'
								currency='UYU'
								orders={o.uyu_orders}
								revenue={o.uyu_revenue}
								cost={o.uyu_cost}
								commission={o.uyu_commission}
								shipping={o.uyu_shipping}
								other={o.uyu_other}
								discount={o.uyu_discount ?? 0}
							/>
							<NetProfitCard
								label='En dólares (USD)'
								currency='USD'
								orders={o.usd_orders}
								revenue={o.usd_revenue}
								cost={o.usd_cost}
								commission={o.usd_commission}
								shipping={o.usd_shipping}
								other={o.usd_other}
								discount={o.usd_discount ?? 0}
							/>
						</div>
					</section>

					{/* ===== Forma de pago ===== */}
					<SectionCard title='Ventas por forma de pago'>
						<PaymentBreakdown items={o.payment_breakdown ?? []} />
					</SectionCard>

					{/* ===== VENTAS: el volumen y cómo viene contra el período anterior ===== */}
					<GroupTitle
						title='Ventas'
						hint='Cuánto entró, cuántos pedidos y qué proporción se llegó a cobrar.'
					/>

					{/* ===== KPIs clave ===== */}
					<div className='grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4'>
						<StatCard
							icon={<HiOutlineBanknotes size={20} />}
							label='Ingresos (pagado)'
							value={formatPrice(o.paid_revenue_period)}
							sub={`${num(o.paid_orders_in_period)} pagadas`}
							delta={deltaPercent(
								o.paid_revenue_period,
								o.prev_paid_revenue_period
							)}
							tone='emerald'
						/>
						<StatCard
							icon={<HiOutlineClipboardDocumentList size={20} />}
							label='Órdenes'
							value={num(o.orders_in_period)}
							delta={deltaPercent(
								o.orders_in_period,
								o.prev_orders_in_period
							)}
							tone='violet'
						/>
						<StatCard
							icon={<HiOutlineReceiptPercent size={20} />}
							label='Ticket prom. (cotiz.)'
							value={formatPrice(o.avg_order_value)}
							tone='slate'
						/>
						<StatCard
							icon={<HiOutlineArrowTrendingUp size={20} />}
							label='Conversión'
							value={`${conversion.toFixed(1)}%`}
							sub={`${num(o.paid_orders_in_period)} de ${num(o.orders_in_period)} se cobraron`}
							tone='emerald'
						/>
					</div>

					{/* Gráfico + estados */}
					<div className='grid grid-cols-1 gap-4 lg:grid-cols-3'>
						<div className='lg:col-span-2'>
							<SectionCard
								title='Órdenes por día'
								action={
									<span className='text-sm font-semibold text-ink-500'>
										Cotizado: {formatPrice(o.revenue_period)}
									</span>
								}
							>
								{data && data.timeseries.length > 0 ? (
									<SalesChart data={data.timeseries} />
								) : (
									<p className='py-12 text-center text-sm text-ink-400'>
										Sin datos en el período.
									</p>
								)}
							</SectionCard>
						</div>

						<SectionCard title='Órdenes por estado'>
							{data && data.overview.status_breakdown.length > 0 ? (
								<ul className='space-y-3'>
									{data.overview.status_breakdown.map(s => {
										const total = data.overview.orders_in_period || 1;
										const w = (s.count / total) * 100;
										return (
											<li key={s.status}>
												<div className='mb-1 flex items-center justify-between text-sm'>
													<span className='font-medium text-ink-700'>
														{s.status}
													</span>
													<span className='text-ink-500'>
														{num(s.count)}
													</span>
												</div>
												<div className='h-2 overflow-hidden rounded-full bg-ink-100'>
													<div
														className='h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-600'
														style={{ width: `${w}%` }}
													/>
												</div>
											</li>
										);
									})}
								</ul>
							) : (
								<p className='py-8 text-center text-sm text-ink-400'>
									Sin órdenes en el período.
								</p>
							)}
						</SectionCard>
					</div>

					{/* ===== CLIENTES: quién se fue sin comprar y qué pasó después ===== */}
					<GroupTitle
						title='Clientes'
						hint='El recorrido de la gente que llegó al pago, complete o no la compra.'
					/>
					<AbandonedCartsSection from={range.from} to={range.to} />

					{/* ===== CATÁLOGO ===== */}
					<GroupTitle
						title='Catálogo'
						hint='Qué se vende, qué no se mueve y cómo está compuesto el stock.'
					/>

					{/* Más / menos vendidos + marcas */}
					<div className='grid grid-cols-1 gap-4 lg:grid-cols-3'>
						<SectionCard title='Más vendidos'>
							<ProductList
								items={data?.topProducts ?? []}
								empty='Aún no hay ventas en el período.'
							/>
						</SectionCard>
						<SectionCard title='Menos vendidos'>
							<ProductList
								items={data?.bottomProducts ?? []}
								empty='Aún no hay ventas en el período.'
							/>
						</SectionCard>
						<SectionCard title='Marcas con más catálogo'>
							{data && data.topBrands.length > 0 ? (
								<ul className='space-y-3'>
									{data.topBrands.map(b => {
										const max = Math.max(
											1,
											...data.topBrands.map(x => x.products)
										);
										const w = (b.products / max) * 100;
										return (
											<li key={b.name}>
												<div className='mb-1 flex items-center justify-between text-sm'>
													<span className='truncate font-medium text-ink-700'>
														{b.name}
													</span>
													<span className='text-ink-500'>
														{num(b.products)}
													</span>
												</div>
												<div className='h-2 overflow-hidden rounded-full bg-ink-100'>
													<div
														className='h-full rounded-full bg-gradient-to-r from-violet-500 to-violet-600'
														style={{ width: `${w}%` }}
													/>
												</div>
											</li>
										);
									})}
								</ul>
							) : (
								<p className='py-8 text-center text-sm text-ink-400'>
									Sin datos.
								</p>
							)}
						</SectionCard>
					</div>

					{/* ===== Catálogo (secundario, compacto) ===== */}
					<div>
						<h3 className='mb-2 text-xs font-semibold uppercase tracking-wider text-ink-400'>
							Catálogo y clientes
						</h3>
						<div className='grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6'>
							<MiniStat label='Clientes nuevos' value={num(o.customers_new_period)} sub={`${num(o.customers_total)} total`} />
							<MiniStat label='Productos' value={num(o.products_total)} sub={`${num(o.products_local)} propios`} />
							<MiniStat label='Unid. en stock' value={num(o.stock_units)} />
							<MiniStat label='Sin stock' value={num(o.variants_out_of_stock)} tone='rose' />
							<MiniStat label='Bajo stock' value={num(o.variants_low_stock)} tone='amber' />
							<MiniStat label='Marcas · Cat.' value={`${num(o.brands_total)} · ${num(o.categories_total)}`} />
						</div>
					</div>
				</>
			)}
		</div>
	);
};

const MiniStat = ({
	label,
	value,
	sub,
	tone,
}: {
	label: string;
	value: string;
	sub?: string;
	tone?: 'rose' | 'amber';
}) => (
	<div className='rounded-xl border border-ink-200/70 bg-white p-3 shadow-soft'>
		<p className='text-[11px] font-medium text-ink-500'>{label}</p>
		<p
			className={`mt-0.5 text-lg font-bold ${
				tone === 'rose'
					? 'text-rose-600'
					: tone === 'amber'
					? 'text-amber-600'
					: 'text-ink-900'
			}`}
		>
			{value}
		</p>
		{sub && <p className='text-[11px] text-ink-400'>{sub}</p>}
	</div>
);

/* ---------- skeleton ---------- */
const MetricsSkeleton = () => (
	<div className='space-y-4'>
		<div className='grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4'>
			{Array.from({ length: 12 }).map((_, i) => (
				<div
					key={i}
					className='h-28 animate-pulse rounded-2xl border border-ink-200/70 bg-ink-100/60'
				/>
			))}
		</div>
		<div className='grid grid-cols-1 gap-4 lg:grid-cols-3'>
			<div className='h-64 animate-pulse rounded-2xl bg-ink-100/60 lg:col-span-2' />
			<div className='h-64 animate-pulse rounded-2xl bg-ink-100/60' />
		</div>
	</div>
);
