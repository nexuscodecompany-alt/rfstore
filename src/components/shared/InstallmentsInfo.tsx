import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../supabase/client';
import { formatMoney } from '../../helpers';

/**
 * Cuotas debajo del precio ("12 cuotas de USD 60,58 con Mercado Pago" /
 * "18 cuotas de USD 40,39 con Santander"). Pedido del dueño 07/12/2026.
 *
 * Se configura en app_settings.installments_display (sin tocar código): si no
 * existe, valen estos planes. `enabled: false` en un plan lo oculta.
 */
export interface InstallmentPlan {
	key: 'mercadopago' | 'santander' | string;
	enabled: boolean;
	/** cantidad de cuotas */
	n: number;
	/** texto de la marca que se muestra en el sello */
	label: string;
}

const DEFAULT_PLANS: InstallmentPlan[] = [
	{ key: 'mercadopago', enabled: true, n: 12, label: 'Mercado Pago' },
	{ key: 'santander', enabled: true, n: 18, label: 'Santander' },
];

export const useInstallmentPlans = () =>
	useQuery({
		queryKey: ['app_setting', 'installments_display'],
		queryFn: async (): Promise<InstallmentPlan[]> => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const { data } = await (supabase as any)
				.from('app_settings')
				.select('value')
				.eq('key', 'installments_display')
				.maybeSingle();
			const plans = (data?.value as { plans?: InstallmentPlan[] } | null)?.plans;
			return (Array.isArray(plans) && plans.length > 0 ? plans : DEFAULT_PLANS).filter(
				p => p.enabled !== false && Number(p.n) > 1
			);
		},
		staleTime: 10 * 60_000,
	});

/** Sello de la marca (texto con sus colores; se puede cambiar por el logo oficial). */
const Sello = ({ plan }: { plan: InstallmentPlan }) =>
	plan.key === 'mercadopago' ? (
		<span className='inline-flex items-center rounded-full bg-[#00b1ea] px-2 py-0.5 text-[10px] font-bold tracking-tight text-white'>
			{plan.label}
		</span>
	) : plan.key === 'santander' ? (
		<span className='inline-flex items-center rounded-full bg-[#ec0000] px-2 py-0.5 text-[10px] font-bold tracking-tight text-white'>
			{plan.label}
		</span>
	) : (
		<span className='inline-flex items-center rounded-full bg-ink-800 px-2 py-0.5 text-[10px] font-bold text-white'>
			{plan.label}
		</span>
	);

/**
 * `full`: una línea por plan (página del producto).
 * `compact`: sólo el plan con más cuotas, en una línea chica (tarjetas del catálogo).
 */
export const InstallmentsInfo = ({ price, variant = 'full' }: { price: number; variant?: 'full' | 'compact' }) => {
	const { data: plans = [] } = useInstallmentPlans();
	if (!(price > 0) || plans.length === 0) return null;

	if (variant === 'compact') {
		const best = [...plans].sort((a, b) => b.n - a.n)[0];
		return (
			<p className='flex flex-wrap items-center gap-1 text-[11px] text-ink-600'>
				<span>
					{best.n} cuotas de <b className='text-ink-800'>{formatMoney(price / best.n)}</b>
				</span>
				<Sello plan={best} />
			</p>
		);
	}

	return (
		<div className='space-y-1.5'>
			{plans.map(p => (
				<p key={p.key} className='flex flex-wrap items-center gap-1.5 text-sm text-ink-700'>
					<span>
						{p.n} cuotas de <b className='text-ink-900'>{formatMoney(price / p.n)}</b> con
					</span>
					<Sello plan={p} />
				</p>
			))}
		</div>
	);
};
