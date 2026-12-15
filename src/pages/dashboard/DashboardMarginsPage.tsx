import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DashboardPricingPage } from './DashboardPricingPage';
import { MlPricingRulesSection } from '../../components/dashboard/MlPricingRulesSection';
import { MlProfitPricingSection } from '../../components/dashboard/MlProfitPricingSection';
import { CompareAtSection } from '../../components/dashboard/CompareAtSection';
import { getPricingConfig } from '../../actions/pricing';
import { getMlPricingConfig } from '../../actions/ml-pricing';
import { useUsdUyuRate } from '../../hooks';
import {
	salePrice,
	formatPrice,
	mlPriceForProduct,
	DEFAULT_PRICING,
	DEFAULT_ML_PRICING,
} from '../../helpers';

export const DashboardMarginsPage = () => {
	const [tab, setTab] = useState<'rf' | 'ml'>('rf');
	const [cost, setCost] = useState('100');

	const { data: rfCfg } = useQuery({ queryKey: ['pricing_config'], queryFn: getPricingConfig });
	const { data: mlCfg } = useQuery({ queryKey: ['ml_pricing_config'], queryFn: getMlPricingConfig });

	const c = Number(cost) || 0;
	const rf = salePrice(c, rfCfg ?? DEFAULT_PRICING);
	// Precio ML en USD (para comparar contra RF en la misma moneda), aunque el
	// listing real vaya en pesos: costo × (1 + margen) × (1 + IVA).
	const mlCfgEff = mlCfg ?? DEFAULT_ML_PRICING;
	const fx = useUsdUyuRate().data?.rate ?? 0;
	// Misma formula que las publicaciones (modo recargo o ganancia neta, con costos de respaldo).
	const mlOut = mlPriceForProduct(mlCfgEff, fx > 0 ? fx : 40, { cost: c });
	const mlUsd = mlOut?.usd ?? 0;

	const tabCls = (active: boolean) =>
		`px-4 py-2 text-sm font-semibold border-b-2 -mb-px transition-colors ${
			active ? 'border-brand-600 text-brand-700' : 'border-transparent text-ink-500 hover:text-ink-800'
		}`;

	return (
		<div className='space-y-6'>
			<div>
				<h1 className='text-2xl font-bold text-ink-900'>Márgenes</h1>
				<p className='text-sm text-ink-500'>
					Configurá los márgenes de la web (RF) y de Mercado Libre por separado. Cada canal tiene sus propias reglas.
				</p>
			</div>

			{/* Comparador: mismo costo CDR, márgenes distintos */}
			<div className='rounded-2xl border border-brand-200 bg-brand-50/40 p-4'>
				<h2 className='text-sm font-bold mb-2 text-ink-900'>Comparar por costo CDR</h2>
				<div className='flex flex-wrap items-end gap-5'>
					<label className='flex flex-col gap-1 text-xs text-ink-500'>
						Costo CDR (USD)
						<input
							type='number'
							value={cost}
							onChange={e => setCost(e.target.value)}
							className='w-32 rounded-lg border border-ink-200 px-3 py-2 text-sm'
						/>
					</label>
					<div className='text-sm text-ink-600'>
						Precio RF (web): <span className='text-lg font-bold text-emerald-700'>{formatPrice(rf)}</span>
					</div>
					<div className='text-sm text-ink-600'>
						Precio ML: <span className='text-lg font-bold text-blue-700'>{formatPrice(mlUsd)}</span>
						{mlOut && (
							<span className='ml-1 text-xs text-ink-500'>
								(queda neto USD {mlOut.breakdown.profitUsd.toFixed(2)} · {mlOut.breakdown.profitPct.toFixed(1)} %)
							</span>
						)}
					</div>
				</div>
				<p className='text-[11px] text-ink-400 mt-2'>
					Mismo costo, márgenes distintos en cada canal. Ambos en USD para comparar (en ML el listing puede ir en pesos al BROU). El de ML usa el tramo base (sin override de categoría).
				</p>
			</div>

			{/* Tabs */}
			<div className='flex gap-1 border-b border-ink-200'>
				<button onClick={() => setTab('rf')} className={tabCls(tab === 'rf')}>RF (web)</button>
				<button onClick={() => setTab('ml')} className={tabCls(tab === 'ml')}>Mercado Libre</button>
			</div>

			<div className='space-y-6'>
				{tab === 'rf' ? (
					<>
						<DashboardPricingPage embedded />
						{/* Sólo aplica a la web: ML tiene sus propias reglas. */}
						<CompareAtSection />
					</>
				) : (
					mlCfg?.mode === 'profit' ? (
						<>
							{/* Activo desde el 15/12/2026: la ganancia limpia pone los precios de ML. */}
							<MlProfitPricingSection />
							<details className='rounded-lg border border-gray-200 bg-white p-4'>
								<summary className='cursor-pointer text-sm font-semibold text-gray-500'>
									Márgenes anteriores por recargo (ya no se usan)
								</summary>
								<div className='mt-4'>
									<MlPricingRulesSection />
								</div>
							</details>
						</>
					) : (
						<>
							<MlPricingRulesSection />
							{/* Modo nuevo en vista previa hasta que se active (mode='profit'). */}
							<MlProfitPricingSection />
						</>
					)
				)}
			</div>
		</div>
	);
};
