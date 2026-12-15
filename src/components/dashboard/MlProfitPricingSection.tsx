import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { getMlPricingConfig, updateMlPricingConfig } from '../../actions/ml-pricing';
import {
	getMlFeesStatus,
	refreshMlFees,
	simulateMlPricing,
	type MlPricingSimulation,
} from '../../actions/ml';
import { useTaxonomiesAdmin, useUsdUyuRate } from '../../hooks';
import {
	DEFAULT_ML_PRICING,
	DEFAULT_ML_PROFIT,
	computeMlPrice,
	formatPriceCurrency,
	type MlFixedFeeBand,
	type MlPricingConfig,
	type MlProfitSettings,
	type PricingTier,
} from '../../helpers';
import { NumInput } from './NumInput';

const usd = (n: number) =>
	`USD ${new Intl.NumberFormat('es-UY', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(isFinite(n) ? n : 0)}`;
const uyu = (n: number) =>
	`$ ${new Intl.NumberFormat('es-UY', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(isFinite(n) ? n : 0)}`;
const pct = (n: number) => `${new Intl.NumberFormat('es-UY', { maximumFractionDigits: 2 }).format(isFinite(n) ? n : 0)} %`;

// VISTA PREVIA del precio ML por GANANCIA NETA (14/12/2026). Convive con la seccion de
// margenes actual (MlPricingRulesSection) sin reemplazarla: aca se puede probar todo
// (tramos, costos de ML, vista previa, simulacion) pero NO se guarda ni se aplica nada.
// Activarlo despues = poner ml_pricing_config.mode = 'profit' (las edge functions ya lo soportan).
export const MlProfitPricingSection = () => {
	const queryClient = useQueryClient();
	const { categories, subcategories } = useTaxonomiesAdmin();
	const { data, isLoading } = useQuery({ queryKey: ['ml_pricing_config'], queryFn: getMlPricingConfig });
	const fx = useUsdUyuRate().data?.rate ?? 0;
	const [cfg, setCfg] = useState<MlPricingConfig>(DEFAULT_ML_PRICING);
	const [previewCost, setPreviewCost] = useState('100');
	const previewCat = ''; // la prueba es sin categoria (las excepciones van en Opciones avanzadas)
	const previewSub = '';
	const [previewCommission, setPreviewCommission] = useState('14.5');
	const [previewShipping, setPreviewShipping] = useState('');
	const [newCat, setNewCat] = useState('');
	const [newSub, setNewSub] = useState('');
	const [simulation, setSimulation] = useState<MlPricingSimulation | null>(null);

	// Siempre en modo ganancia: es la vista previa del modo nuevo (no se guarda).
	useEffect(() => { if (data) setCfg({ ...data, mode: 'profit' }); }, [data]);

	const profit: MlProfitSettings = cfg.profit ?? DEFAULT_ML_PROFIT;
	const isLive = data?.mode === 'profit';
	const isProfit = true;

	const { data: feesStatus, refetch: refetchFees } = useQuery({
		queryKey: ['ml_fees_status'],
		queryFn: getMlFeesStatus,
		refetchInterval: 60_000,
	});

	// Guarda SOLO los valores del modo ganancia (cfg.profit) sin activarlo: se relee la
	// config viva y se le pisa únicamente 'profit', así el modo, los tramos de recargo, el
	// IVA y el umbral de producción quedan como están. Con mode='markup' estos valores no
	// mueven ningún precio (el reconciliador y los triggers solo los usan en mode='profit').
	const { mutate: saveProfit, isPending: savingProfit } = useMutation({
		mutationFn: async () => {
			const live = await getMlPricingConfig();
			await updateMlPricingConfig({ ...live, profit: cfg.profit ?? DEFAULT_ML_PROFIT });
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ['ml_pricing_config'] });
			toast.success(isLive ? 'Tramos guardados. Los precios de ML se actualizan solos en unos minutos.' : 'Tramos guardados. Todavía no se aplican: los precios de ML no cambiaron.');
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const { mutate: simulate, isPending: simulating } = useMutation({
		mutationFn: () => simulateMlPricing(cfg),
		onSuccess: (r) => {
			if (!r.ok || !r.simulation) return toast.error(`La simulación falló: ${r.error ?? 'desconocido'}`);
			setSimulation(r.simulation);
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const { mutate: refreshFees, isPending: refreshingFees } = useMutation({
		mutationFn: () => refreshMlFees({ limit: 150, probe_schedule: true }),
		onSuccess: (r) => {
			if (!r.ok) return toast.error(`No se pudieron traer los costos: ${r.error ?? 'desconocido'}`);
			toast.success(`Costos de ML actualizados en ${r.checked ?? 0} publicaciones${r.never_checked_left ? ` (faltan ${r.never_checked_left}, siguen solas cada 10 min)` : ''}.`);
			refetchFees();
			queryClient.invalidateQueries({ queryKey: ['ml_pricing_config'] });
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const catName = (id: string) => categories.find(c => c.id === id)?.name ?? id;
	const subLabel = (id: string) => {
		const s = subcategories.find(x => x.id === id);
		if (!s) return id;
		return `${categories.find(c => c.id === s.category_id)?.name ?? '-'} > ${s.name}`;
	};

	// Tramos y overrides del modo ACTIVO (cada modo guarda los suyos: cambiar de modo no los pierde).
	const tiers: PricingTier[] = isProfit ? profit.tiers : cfg.tiers;
	const catOverrides = (isProfit ? profit.category_overrides : cfg.category_overrides) ?? {};
	const subOverrides = (isProfit ? profit.subcategory_overrides : cfg.subcategory_overrides) ?? {};
	const setProfit = (patch: Partial<MlProfitSettings>) =>
		setCfg(c => ({ ...c, profit: { ...(c.profit ?? DEFAULT_ML_PROFIT), ...patch } }));
	const setTiers = (next: PricingTier[]) => (isProfit ? setProfit({ tiers: next }) : setCfg(c => ({ ...c, tiers: next })));
	const setOverrides = (kind: 'category' | 'subcategory', next: Record<string, number>) => {
		const key = kind === 'category' ? 'category_overrides' : 'subcategory_overrides';
		if (isProfit) setProfit({ [key]: next } as Partial<MlProfitSettings>);
		else setCfg(c => ({ ...c, [key]: next }));
	};

	const updateTier = (i: number, patch: Partial<PricingTier>) => setTiers(tiers.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));
	// El "Desde" arranca en el "Hasta" del tramo anterior + 1 (rangos sin solape).
	const tierFrom = (i: number) => (i === 0 ? 0 : (tiers[i - 1].max ?? 0) + 1);
	const costLabel = isProfit ? 'costos con IVA' : 'costos';
	const tierRangeText = (i: number) => {
		const from = tierFrom(i);
		const max = tiers[i].max;
		if (max == null) return `Aplica a ${costLabel} de USD ${from} o más`;
		return `Aplica a ${costLabel} de USD ${from} a USD ${max}`;
	};
	const addTier = () => {
		const next = [...tiers];
		const lastMax = next.length >= 2 ? next[next.length - 2].max ?? 0 : 0;
		next.splice(next.length - 1, 0, { max: Number(lastMax) + 50, pct: isProfit ? 8 : 30 });
		setTiers(next);
	};
	const removeTier = (i: number) => setTiers(tiers.filter((_, idx) => idx !== i));

	const setOverride = (kind: 'category' | 'subcategory', id: string, v: number) =>
		setOverrides(kind, { ...(kind === 'category' ? catOverrides : subOverrides), [id]: v });
	const removeOverride = (kind: 'category' | 'subcategory', id: string) => {
		const next = { ...(kind === 'category' ? catOverrides : subOverrides) };
		delete next[id];
		setOverrides(kind, next);
	};

	const updateBand = (i: number, patch: Partial<MlFixedFeeBand>) =>
		setProfit({ fixed_fee_bands: profit.fixed_fee_bands.map((b, idx) => (idx === i ? { ...b, ...patch } : b)) });

	const previewFx = fx > 0 ? fx : 40;
	const preview = Number(previewCost) > 0
		? computeMlPrice(cfg, {
				costUsd: Number(previewCost),
				fx: previewFx,
				categoryId: previewCat || null,
				subcategoryId: previewSub || null,
				fees: {
					commissionPct: previewCommission === '' ? null : Number(previewCommission),
					shippingUyu: previewShipping === '' ? null : Number(previewShipping),
				},
		  })
		: null;

	if (isLoading) {
		return (
			<section className='p-5 bg-white border border-gray-200 rounded-lg'>
				<p className='text-sm text-gray-500'>Cargando reglas de ML...</p>
			</section>
		);
	}

	const catOverrideIds = Object.keys(catOverrides);
	const subOverrideIds = Object.keys(subOverrides);
	const pctLabel = isProfit ? 'Ganancia' : 'Margen';
	const defaultOverride = isProfit ? 8 : 30;

	return (
		<section className='p-5 bg-white border border-gray-200 rounded-lg space-y-5'>
			<div>
				<h2 className='flex flex-wrap items-center gap-2 font-semibold'>
					<span className='rounded bg-blue-600 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white'>Nuevo</span>
					Margen por ganancia limpia
					{isLive ? (
						<span className='rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800'>ACTIVO</span>
					) : (
						<span className='rounded bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800'>VISTA PREVIA</span>
					)}
				</h2>
				<p className='text-sm text-gray-600 mt-1'>
					Elegís <b>cuánto querés ganar limpio</b> según el costo del producto. El sistema trae de Mercado Libre la
					<b> comisión real de cada producto</b> (y el envío y el cargo fijo si corresponden) y calcula el precio solo.
				</p>
				<div className='mt-3 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700'>
					<b>Precio en ML</b> = (costo con IVA + ganancia + envío + cargo fijo) ÷ (1 − comisión de ML)
				</div>
			</div>
			{isLive ? (
				<p className='rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900'>
					<b>Activo:</b> estos tramos ponen los precios de Mercado Libre. Si cambiás algo y guardás, las publicaciones se
					actualizan solas en unos 15 minutos.
				</p>
			) : (
			<p className='rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900'>
				<b>Todavía no está activo:</b> podés armar y guardar los tramos acá, pero Mercado Libre sigue con los márgenes de la
				sección de arriba hasta que se active.
			</p>
			)}

			{/* Tramos */}
			<div>
				<div className='flex items-center justify-between mb-2'>
					<h3 className='text-sm font-semibold'>
						{isProfit ? 'Ganancia neta por tramo de costo (con IVA)' : 'Recargo por tramo de costo'}
					</h3>
					<button onClick={addTier} className='text-xs font-semibold text-brand-700 hover:text-brand-900'>+ Agregar tramo</button>
				</div>
				<div className='space-y-2'>
					{tiers.map((tier, i) => (
						<div key={i} className='flex flex-wrap items-center gap-3 rounded-lg border border-gray-100 bg-gray-50/60 p-3'>
							<label className='flex items-center gap-1.5 text-xs text-gray-500'>
								Desde USD
								<input type='number' value={tierFrom(i)} readOnly disabled title='Se ajusta solo: es el "Hasta" del tramo anterior + 1' className='w-20 rounded border border-gray-200 bg-gray-100 px-2 py-1.5 text-sm text-gray-500' />
							</label>
							{tier.max !== null ? (
								<label className='flex items-center gap-1.5 text-xs text-gray-500'>
									Hasta USD
									<NumInput value={tier.max} min={0} onChange={n => updateTier(i, { max: n })} className='w-24 rounded border border-gray-200 px-2 py-1.5 text-sm' />
								</label>
							) : (
								<span className='text-xs font-semibold text-gray-600'>en adelante</span>
							)}
							<label className='ml-auto flex items-center gap-1.5 text-xs text-gray-500'>
								{pctLabel}
								<NumInput value={tier.pct} min={0} onChange={n => updateTier(i, { pct: n })} className='w-20 rounded border border-gray-200 px-2 py-1.5 text-sm font-semibold' />
								%
							</label>
							{tier.max !== null && (
								<button onClick={() => removeTier(i)} className='text-xs text-rose-600 hover:text-rose-800'>Quitar</button>
							)}
							<p className='w-full text-[11px] text-gray-400'>{tierRangeText(i)}</p>
						</div>
					))}
				</div>
				<p className='mt-2 text-[11px] text-gray-500'>
					ℹ️ El tramo se elige por el <b>costo con IVA</b> y el monto <b>“Hasta”</b> se incluye. El siguiente arranca en ese
					número + 1. {isProfit && <>La ganancia es sobre el costo con IVA: con costo 100 y 7 %, quedan USD 7 netos después de ML.</>}
				</p>
			</div>

			{/* Envio dentro del precio */}
			<div className='rounded-lg border border-gray-200 p-4'>
				<h3 className='text-sm font-semibold'>Envío dentro del precio (mínimo)</h3>
				<p className='mt-0.5 text-xs text-gray-600'>
					Desde <b>{formatPriceCurrency(profit.free_shipping_from_uyu, 'UYU')}</b> ML obliga envío gratis: este monto se suma al
					precio para que lo pague el cliente igual: se usa <b>el mayor</b> entre este monto y el envío que informa ML para cada
					publicación. Por debajo, el envío lo paga el cliente aparte y no se suma nada.
				</p>
				<div className='mt-2 flex flex-wrap items-center gap-3'>
					<label className='flex items-center gap-2 text-sm text-gray-700'>
						Mínimo $
						{profit.fixed_shipping_uyu === null ? (
							<span className='text-sm text-gray-400'>el de ML</span>
						) : (
							<NumInput
								value={profit.fixed_shipping_uyu}
								min={0}
								onChange={n => setProfit({ fixed_shipping_uyu: n })}
								className='w-24 rounded border border-gray-200 px-2 py-1.5 text-sm font-semibold'
							/>
						)}
					</label>
					<label className='flex items-center gap-2 text-xs text-gray-500'>
						<input
							type='checkbox'
							checked={profit.fixed_shipping_uyu === null}
							onChange={e => setProfit({ fixed_shipping_uyu: e.target.checked ? null : 290 })}
						/>
						Usar el envío que informa ML para cada publicación
					</label>
				</div>
			</div>

			{/* Vista previa */}
			<div className='rounded-lg border border-blue-200 bg-blue-50/50 p-4'>
				<h3 className='text-sm font-semibold mb-2'>Probar con un producto</h3>
				<div className='flex flex-wrap items-end gap-3'>
					<label className='flex flex-col gap-1 text-xs text-gray-500'>
						Costo USD (sin IVA)
						<input type='number' value={previewCost} onChange={e => setPreviewCost(e.target.value)} className='w-28 rounded border border-gray-200 px-2 py-1.5 text-sm' />
					</label>
					<label className='flex flex-col gap-1 text-xs text-gray-500'>
						Comisión %
						<input type='number' value={previewCommission} placeholder={String(profit.fallback_commission_pct)} onChange={e => setPreviewCommission(e.target.value)} className='w-20 rounded border border-gray-200 px-2 py-1.5 text-sm' />
					</label>
					<label className='flex flex-col gap-1 text-xs text-gray-500'>
						Envío $
						<input type='number' value={previewShipping} placeholder={String(profit.fallback_shipping_uyu)} onChange={e => setPreviewShipping(e.target.value)} className='w-20 rounded border border-gray-200 px-2 py-1.5 text-sm' />
					</label>
				</div>
				{preview && (
					<div className='mt-3 grid gap-3 sm:grid-cols-[auto,1fr]'>
						<div>
							<p className='text-xs text-gray-500'>Precio ML</p>
							<p className='text-2xl font-bold text-gray-900'>{formatPriceCurrency(preview.price, preview.currency)}</p>
							<p className='text-[11px] text-gray-500'>
								{preview.mode === 'profit' ? 'Ganancia objetivo' : 'Recargo'} {pct(preview.pct)} · dólar {previewFx.toFixed(2)}
							</p>
						</div>
						<BreakdownTable b={preview.breakdown} currency={preview.currency} fx={previewFx} />
					</div>
				)}
				<p className='mt-2 text-[11px] text-gray-500'>
					Poné el costo de CDR y la comisión de ML (la de cada producto real la trae el sistema solo). Envío vacío = el de respaldo.
				</p>
			</div>

			{/* Simulación */}
			{simulation && <SimulationReport s={simulation} onClose={() => setSimulation(null)} />}

			<div className='flex flex-wrap items-center gap-3 pt-1'>
				<button
					onClick={() => simulate()}
					disabled={simulating}
					className='px-4 py-2 bg-blue-600 text-white rounded-md text-sm disabled:opacity-50'
					title='Calcula con estos valores (sin guardar) cuánto cambiaría cada publicación'
				>
					{simulating ? 'Simulando...' : 'Simular sobre mis publicaciones'}
				</button>
				<button
					onClick={() => saveProfit()}
					disabled={savingProfit}
					className='px-4 py-2 border border-gray-300 bg-white text-gray-800 rounded-md text-sm disabled:opacity-50'
					title='Guarda los tramos y opciones de esta sección. No cambia ningún precio hasta que se active.'
				>
					{savingProfit ? 'Guardando...' : isLive ? 'Guardar tramos' : 'Guardar tramos (sin activar)'}
				</button>
				<span className='text-xs text-gray-500'>
					{isLive ? 'Simular no cambia nada. Guardar actualiza los precios de ML en unos minutos.' : 'Ninguno de los dos botones cambia precios en Mercado Libre.'}
				</span>
			</div>
			<details className='rounded-lg border border-gray-200 p-4'>
				<summary className='cursor-pointer text-sm font-semibold text-gray-700'>Opciones avanzadas (respaldos, cargo fijo, IVA, excepciones por categoría)</summary>
				<div className='mt-4 space-y-5'>
			<div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
				<div>
					<label className='block text-sm font-medium mb-1'>IVA (%)</label>
					<NumInput className='border rounded px-3 py-2 w-full' value={cfg.iva_percent} onChange={n => setCfg(c => ({ ...c, iva_percent: n }))} />
				</div>
				<div>
					<label className='block text-sm font-medium mb-1'>Umbral USD (precio en USD por encima)</label>
					<NumInput className='border rounded px-3 py-2 w-full' value={cfg.usd_threshold} onChange={n => setCfg(c => ({ ...c, usd_threshold: n }))} />
				</div>
			</div>

			{/* Costos de ML (modo ganancia) */}
			{isProfit && (
				<div className='space-y-4 rounded-lg border border-blue-200 bg-blue-50/40 p-4'>
					<div className='flex flex-wrap items-start justify-between gap-3'>
						<div>
							<h3 className='text-sm font-semibold'>Costos de Mercado Libre</h3>
							<p className='text-xs text-gray-600 mt-0.5'>
								La comisión (varía por categoría) y el envío (varía por publicación) se traen <b>de la API de ML</b> para
								cada publicación y se actualizan solos cada 7 días. Si falta el dato real, se usan los <b>respaldos</b> de abajo.
							</p>
						</div>
						<button
							type='button'
							onClick={() => refreshFees()}
							disabled={refreshingFees}
							className='shrink-0 rounded-md border border-blue-600 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50'
						>
							{refreshingFees ? 'Consultando ML...' : 'Traer costos de ML ahora'}
						</button>
					</div>

					{feesStatus && (
						<div className='grid grid-cols-2 gap-2 text-xs sm:grid-cols-4'>
							<Stat label='Publicaciones con datos reales' value={`${Math.min(feesStatus.withCommission, feesStatus.withShipping)} / ${feesStatus.live}`} />
							<Stat label='Comisión real' value={feesStatus.minCommission == null ? '—' : feesStatus.minCommission === feesStatus.maxCommission ? pct(feesStatus.minCommission) : `${pct(feesStatus.minCommission)} – ${pct(feesStatus.maxCommission ?? 0)}`} />
							<Stat label='Envío real más caro' value={feesStatus.maxShipping == null ? '—' : uyu(feesStatus.maxShipping)} />
							<Stat label='Sin revisar todavía' value={String(feesStatus.neverChecked)} />
						</div>
					)}

					<div className='grid grid-cols-1 gap-4 sm:grid-cols-3'>
						<label className='text-xs text-gray-600'>
							Comisión de respaldo (%)
							<NumInput value={profit.fallback_commission_pct} min={0} onChange={n => setProfit({ fallback_commission_pct: n })} className='mt-1 w-full rounded border border-gray-200 bg-white px-2 py-1.5 text-sm' />
							<span className='mt-0.5 block text-[11px] text-gray-400'>Se usa si ML no devolvió la comisión. Poné la más alta.</span>
						</label>
						<label className='text-xs text-gray-600'>
							Envío de respaldo ($)
							<NumInput value={profit.fallback_shipping_uyu} min={0} onChange={n => setProfit({ fallback_shipping_uyu: n })} className='mt-1 w-full rounded border border-gray-200 bg-white px-2 py-1.5 text-sm' />
							<span className='mt-0.5 block text-[11px] text-gray-400'>Para publicaciones nuevas o sin dato. Poné el máximo.</span>
						</label>
						<label className='text-xs text-gray-600'>
							Envío a cargo nuestro desde ($)
							<NumInput value={profit.free_shipping_from_uyu} min={0} onChange={n => setProfit({ free_shipping_from_uyu: n })} className='mt-1 w-full rounded border border-gray-200 bg-white px-2 py-1.5 text-sm' />
							<span className='mt-0.5 block text-[11px] text-gray-400'>Precio desde el que ML obliga envío gratis (lo pagamos nosotros).</span>
						</label>
					</div>

					<div>
						<p className='mb-1.5 text-xs font-semibold text-gray-700'>Cargo fijo por venta (según el precio en pesos)</p>
						<div className='space-y-1.5'>
							{profit.fixed_fee_bands.map((b, i) => (
								<div key={i} className='flex flex-wrap items-center gap-2 text-xs text-gray-600'>
									{b.below_uyu === null ? (
										<span className='w-44'>Desde $ {profit.fixed_fee_bands[i - 1]?.below_uyu ?? 0} en adelante</span>
									) : (
										<label className='flex w-44 items-center gap-1.5'>
											Precio menor a $
											<NumInput value={b.below_uyu} min={0} onChange={n => updateBand(i, { below_uyu: n })} className='w-20 rounded border border-gray-200 bg-white px-2 py-1 text-sm' />
										</label>
									)}
									<label className='flex items-center gap-1.5'>
										cargo $
										<NumInput value={b.fee_uyu} min={0} onChange={n => updateBand(i, { fee_uyu: n })} className='w-20 rounded border border-gray-200 bg-white px-2 py-1 text-sm' />
									</label>
								</div>
							))}
						</div>
						<p className='mt-1.5 text-[11px] text-gray-400'>
							Medido contra la API de ML{cfg.profit?.schedule_checked_at ? ` el ${new Date(cfg.profit.schedule_checked_at).toLocaleDateString('es-UY')}` : ''}; se vuelve a medir solo cada semana.
						</p>
					</div>

					<label className='flex max-w-xs flex-col text-xs text-gray-600'>
						IVA sobre los costos de ML (%)
						<NumInput value={profit.fee_iva_percent} min={0} onChange={n => setProfit({ fee_iva_percent: n })} className='mt-1 w-full rounded border border-gray-200 bg-white px-2 py-1.5 text-sm' />
						<span className='mt-0.5 text-[11px] text-gray-400'>Dejar en 0. Verificado con la factura real de ML de noviembre 2026: lo que ML descuenta en cada venta es el total, no suma IVA aparte.</span>
					</label>
				</div>
			)}

			{/* Overrides */}
			<OverridesBlock
				title={`${pctLabel} por categoría`}
				label={pctLabel}
				ids={catOverrideIds}
				values={catOverrides}
				options={categories.filter(c => !catOverrideIds.includes(c.id)).map(c => ({ id: c.id, label: c.name }))}
				nameOf={catName}
				newValue={newCat}
				setNewValue={setNewCat}
				onAdd={id => setOverride('category', id, defaultOverride)}
				onChange={(id, v) => setOverride('category', id, v)}
				onRemove={id => removeOverride('category', id)}
			/>
			<OverridesBlock
				title={`${pctLabel} por subcategoría`}
				label={pctLabel}
				ids={subOverrideIds}
				values={subOverrides}
				options={subcategories.filter(s => !subOverrideIds.includes(s.id)).map(s => ({ id: s.id, label: subLabel(s.id) }))}
				nameOf={subLabel}
				newValue={newSub}
				setNewValue={setNewSub}
				onAdd={id => setOverride('subcategory', id, defaultOverride)}
				onChange={(id, v) => setOverride('subcategory', id, v)}
				onRemove={id => removeOverride('subcategory', id)}
			/>

				</div>
			</details>
		</section>
	);
};

const Stat = ({ label, value }: { label: string; value: string }) => (
	<div className='rounded-md border border-blue-100 bg-white px-3 py-2'>
		<p className='text-[11px] text-gray-500'>{label}</p>
		<p className='text-sm font-semibold text-gray-900'>{value}</p>
	</div>
);

// Desglose de lo que se lleva ML y lo que nos queda. Se usa acá y en la ficha del producto.
export const BreakdownTable = ({
	b,
	currency,
	fx,
}: {
	b: ReturnType<typeof computeMlPrice>['breakdown'];
	currency: 'USD' | 'UYU';
	fx: number;
}) => {
	const both = (uyuAmount: number) => (currency === 'USD' ? `${usd(uyuAmount / fx)} (${uyu(uyuAmount)})` : `${uyu(uyuAmount)} (${usd(uyuAmount / fx)})`);
	const rows: [string, string, string?][] = [
		[`Comisión ML ${pct(b.commissionPct)}`, `− ${both(b.commissionUyu)}`, b.commissionSource === 'fallback' ? 'respaldo' : 'real'],
		['Cargo fijo', b.fixedUyu > 0 ? `− ${both(b.fixedUyu)}` : '—'],
		['Envío a cargo nuestro', b.shippingUyu > 0 ? `− ${both(b.shippingUyu)}` : '— (lo paga el comprador)', b.shippingUyu > 0 ? (b.shippingSource === 'fixed' ? 'fijo' : b.shippingSource === 'fallback' ? 'respaldo' : 'real') : undefined],
	];
	if (b.feeIvaUyu > 0) rows.push(['IVA sobre costos ML', `− ${both(b.feeIvaUyu)}`]);
	rows.push(['Nos entra', usd(b.netUsd)], ['Costo con IVA', `− ${usd(b.costIvaUsd)}`]);
	const loss = b.profitUsd < 0;
	return (
		<div className='rounded-md border border-gray-200 bg-white p-2.5 text-xs'>
			<table className='w-full'>
				<tbody>
					{rows.map(([k, v, tag]) => (
						<tr key={k}>
							<td className='py-0.5 pr-3 text-gray-500'>
								{k}
								{tag && (
									<span className={`ml-1 rounded px-1 text-[10px] font-semibold ${tag === 'real' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{tag}</span>
								)}
							</td>
							<td className='py-0.5 text-right font-medium text-gray-800'>{v}</td>
						</tr>
					))}
					<tr className='border-t border-gray-100'>
						<td className='pt-1.5 pr-3 font-semibold text-gray-900'>Ganancia neta</td>
						<td className={`pt-1.5 text-right text-sm font-bold ${loss ? 'text-rose-700' : 'text-emerald-700'}`}>
							{usd(b.profitUsd)} · {pct(b.profitPct)}
						</td>
					</tr>
				</tbody>
			</table>
		</div>
	);
};

const SimulationReport = ({ s, onClose }: { s: MlPricingSimulation; onClose: () => void }) => (
	<div className='rounded-lg border border-violet-200 bg-violet-50/50 p-4 text-xs text-gray-700'>
		<div className='flex items-start justify-between gap-3'>
			<h3 className='text-sm font-semibold text-gray-900'>Simulación sobre {s.compared} publicaciones (sin guardar)</h3>
			<button onClick={onClose} className='text-gray-500 hover:text-gray-800'>Cerrar</button>
		</div>
		<div className='mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4'>
			<Stat label='Suben' value={String(s.up)} />
			<Stat label='Bajan' value={String(s.down)} />
			<Stat label='Quedan igual' value={String(s.same)} />
			<Stat label='Cambio promedio' value={`${s.avg_change_pct > 0 ? '+' : ''}${s.avg_change_pct} %`} />
			<Stat label='Ganancia neta promedio hoy' value={`${s.avg_profit_pct_now} %`} />
			<Stat label='Ganancia neta promedio nueva' value={`${s.avg_profit_pct_sim} %`} />
			<Stat label='A pérdida hoy → nuevo' value={`${s.loss_now} → ${s.loss_sim}`} />
			<Stat label='Con costos reales de ML' value={`${s.with_real_fees} / ${s.compared}`} />
		</div>
		{s.with_real_fees < s.compared && (
			<p className='mt-2 text-amber-800'>
				Las publicaciones sin costos reales todavía se calculan con los respaldos (precio más alto). Se completan solas cada
				10 min o con “Traer costos de ML ahora”.
			</p>
		)}
		{s.biggest.length > 0 && (
			<table className='mt-3 w-full'>
				<thead>
					<tr className='text-left text-gray-500'>
						<th className='py-1 pr-2 font-medium'>Mayores cambios</th>
						<th className='py-1 pr-2 font-medium'>Costo</th>
						<th className='py-1 pr-2 font-medium'>Hoy</th>
						<th className='py-1 pr-2 font-medium'>Nuevo</th>
						<th className='py-1 pr-2 font-medium'>Cambio</th>
						<th className='py-1 font-medium'>Ganancia hoy → nueva</th>
					</tr>
				</thead>
				<tbody>
					{s.biggest.map(e => (
						<tr key={e.product_id} className='border-t border-violet-100'>
							<td className='py-1 pr-2'>{e.name ?? e.product_id}</td>
							<td className='py-1 pr-2'>{usd(e.cost)}</td>
							<td className='py-1 pr-2'>{e.now}</td>
							<td className='py-1 pr-2 font-semibold'>{e.sim}</td>
							<td className={`py-1 pr-2 font-semibold ${e.change_pct > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{e.change_pct > 0 ? '+' : ''}{e.change_pct} %</td>
							<td className='py-1'>{e.profit_now_pct} % → {e.profit_sim_pct} % ({usd(e.profit_sim_usd)})</td>
						</tr>
					))}
				</tbody>
			</table>
		)}
	</div>
);

const OverridesBlock = ({
	title,
	label,
	ids,
	values,
	options,
	nameOf,
	newValue,
	setNewValue,
	onAdd,
	onChange,
	onRemove,
}: {
	title: string;
	label: string;
	ids: string[];
	values: Record<string, number>;
	options: { id: string; label: string }[];
	nameOf: (id: string) => string;
	newValue: string;
	setNewValue: (v: string) => void;
	onAdd: (id: string) => void;
	onChange: (id: string, v: number) => void;
	onRemove: (id: string) => void;
}) => (
	<div>
		<h3 className='text-sm font-semibold mb-2'>{title}</h3>
		<div className='flex flex-wrap items-center gap-2 mb-2'>
			<select value={newValue} onChange={e => setNewValue(e.target.value)} className='border rounded px-2 py-1.5 text-sm max-w-xs'>
				<option value=''>Elegí...</option>
				{options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
			</select>
			<button
				onClick={() => { if (newValue) { onAdd(newValue); setNewValue(''); } }}
				disabled={!newValue}
				className='px-3 py-1.5 text-xs font-semibold bg-stone-800 text-white rounded disabled:opacity-50'
			>Agregar</button>
		</div>
		{ids.length === 0 ? (
			<p className='text-xs text-gray-400'>Sin excepciones.</p>
		) : (
			<div className='space-y-2'>
				{ids.map(id => (
					<div key={id} className='flex items-center gap-3 rounded-lg border border-gray-100 bg-gray-50/60 p-2.5'>
						<span className='text-sm text-gray-700 flex-1'>{nameOf(id)}</span>
						<label className='flex items-center gap-1.5 text-xs text-gray-500'>
							{label}
							<NumInput value={values[id]} min={0} onChange={n => onChange(id, n)} className='w-20 rounded border border-gray-200 px-2 py-1.5 text-sm font-semibold' />
							%
						</label>
						<button onClick={() => onRemove(id)} className='text-xs text-rose-600 hover:text-rose-800'>Quitar</button>
					</div>
				))}
			</div>
		)}
	</div>
);
