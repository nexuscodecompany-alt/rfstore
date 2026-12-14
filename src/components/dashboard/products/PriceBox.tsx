import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { UseFormRegister, UseFormSetValue, UseFormWatch } from 'react-hook-form';
import { ProductFormValues } from '../../../lib/validators';
import { usePricingConfig, useUsdUyuRate } from '../../../hooks';
import { getMlPricingConfig } from '../../../actions/ml-pricing';
import { getMlFeesForProduct } from '../../../actions/ml';
import { BreakdownTable } from '../MlProfitPricingSection';
import {
	DEFAULT_ML_PRICING,
	formatPriceCurrency,
	marginForSalePrice,
	mlMarginFor,
	mlPriceForProduct,
	webMarginFor,
	type MlPricingConfig,
} from '../../../helpers';

interface Props {
	register: UseFormRegister<ProductFormValues>;
	watch: UseFormWatch<ProductFormValues>;
	setValue: UseFormSetValue<ProductFormValues>;
	categoryId: string;
	subcategoryId?: string;
	/** Producto del catálogo de CDR: sólo ahí hay costo sincronizado que congelar. */
	isCdrProduct?: boolean;
	/** products.price_locked: el costo está congelado y CDR no lo pisa. */
	costLocked?: boolean;
	/** Abre el modal de candados desde acá. */
	onEditSync?: () => void;
	/** PVP de la marca que manda CDR (USD con IVA). 0 = no hay. */
	pvpWeb?: number;
	pvpMl?: number;
	/** Para traer los costos reales de ML de su publicación (comisión / envío). */
	productId?: string;
}

const money = (n: number) =>
	`USD ${new Intl.NumberFormat('es-UY', {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}).format(isFinite(n) ? n : 0)}`;

const moneyRound = (n: number) =>
	`USD ${new Intl.NumberFormat('es-UY', {
		minimumFractionDigits: 0,
		maximumFractionDigits: 0,
	}).format(Math.ceil(isFinite(n) ? n : 0))}`;

type Channel = 'web' | 'ml';

interface ChannelTheme {
	title: string;
	hint: string;
	/** Clases del acento: se usan en el borde, el total y el input de margen. */
	total: string;
	marginInput: string;
	totalInput: string;
	dot: string;
}

const THEME: Record<Channel, ChannelTheme> = {
	web: {
		title: 'RF Store (web)',
		hint: 'Tabla de márgenes por tramo de costo.',
		total: 'text-emerald-700',
		marginInput: 'border-emerald-300 bg-emerald-50/70 text-emerald-900',
		totalInput: 'border-emerald-300 bg-emerald-50 text-emerald-800',
		dot: 'bg-emerald-500',
	},
	ml: {
		title: 'Mercado Libre',
		hint: 'Reglas de margen de ML (tramos y categoría).',
		total: 'text-blue-700',
		marginInput: 'border-blue-300 bg-blue-50/70 text-blue-900',
		totalInput: 'border-blue-300 bg-blue-50 text-blue-800',
		dot: 'bg-blue-500',
	},
};

interface PanelProps {
	channel: Channel;
	cost: number;
	ivaPercent: number;
	autoMargin: number;
	manual: boolean;
	manualMargin: number;
	/** Campos del form que maneja este panel. */
	manualField: 'manualPrice' | 'manualPriceMl';
	marginField: 'marginPercent' | 'marginPercentMl';
	register: UseFormRegister<ProductFormValues>;
	setValue: UseFormSetValue<ProductFormValues>;
	/** Piso PVP vigente para este canal (USD con IVA). 0 = sin piso. */
	floor: number;
}

// Un canal: costo -> margen -> IVA -> total. Con "precio manual" prendido, el margen
// y el total son editables y están vinculados (se escribe uno, sale el otro).
const ChannelPanel = ({
	channel,
	cost,
	ivaPercent,
	autoMargin,
	manual,
	manualMargin,
	manualField,
	marginField,
	register,
	setValue,
	floor,
}: PanelProps) => {
	const theme = THEME[channel];
	// Texto que el admin está tipeando en el total. Mientras edita mandamos SU texto:
	// si mostráramos el total recalculado, el redondeo le movería el cursor a cada tecla.
	const [totalDraft, setTotalDraft] = useState('');
	const [editingTotal, setEditingTotal] = useState(false);

	const effMargin = manual ? manualMargin : autoMargin;
	const marginAmount = cost * (effMargin / 100);
	const ivaAmount = (cost + marginAmount) * (ivaPercent / 100);
	const marginTotal = cost > 0 ? Math.ceil(cost * (1 + effMargin / 100) * (1 + ivaPercent / 100)) : 0;
	// Piso PVP: el precio nunca baja del mínimo de la marca (mismo cálculo que
	// rf_sale_price en la base y las edge functions de ML).
	const floorApplies = cost > 0 && floor > 0 && Math.ceil(floor) > marginTotal;
	const total = floorApplies ? Math.ceil(floor) : marginTotal;

	const onTotalChange = (raw: string) => {
		const target = Number(raw);
		if (!raw || isNaN(target)) return;
		const pct = marginForSalePrice(cost, target, { iva_percent: ivaPercent });
		if (pct === null) return;
		setValue(marginField, pct, { shouldDirty: true });
	};

	// El checkbox lo maneja react-hook-form; encima le colgamos el arranque del margen
	// para que al prenderlo el precio no salte.
	const manualReg = register(manualField);
	const onManualChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		manualReg.onChange(e);
		if (e.target.checked && !manualMargin) {
			setValue(marginField, Math.round(autoMargin * 100) / 100, { shouldDirty: true });
		}
	};

	return (
		<div
			className={`rounded-xl border p-4 transition-colors ${
				manual ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200 bg-white'
			}`}
		>
			<div className="mb-3 flex items-start justify-between gap-3">
				<h4 className="flex items-center gap-2 text-sm font-bold text-slate-800">
					<span className={`h-2 w-2 rounded-full ${theme.dot}`} aria-hidden />
					{theme.title}
				</h4>
				<label className="flex cursor-pointer items-center gap-1.5">
					<input
						type="checkbox"
						className="h-4 w-4 accent-amber-600"
						{...manualReg}
						onChange={onManualChange}
					/>
					<span className="whitespace-nowrap text-xs font-semibold text-slate-700">
						Precio manual
					</span>
				</label>
			</div>

			{cost <= 0 ? (
				<p className="text-xs text-slate-500">Cargá el costo para ver el precio.</p>
			) : (
				<>
					<dl className="space-y-1.5 text-sm">
						<div className="flex items-baseline justify-between gap-2">
							<dt className="text-slate-600">Costo base</dt>
							<dd className="font-semibold text-slate-800">{money(cost)}</dd>
						</div>

						<div className="flex items-center justify-between gap-2">
							<dt className="text-slate-600">
								Margen
								{!manual && (
									<span className="ml-1 text-xs text-slate-400">(automático)</span>
								)}
							</dt>
							<dd className="flex items-center gap-2">
								{manual ? (
									<div className="flex items-center gap-1">
										<input
											type="number"
											step="0.01"
											min="0"
											className={`w-20 rounded-md border px-2 py-1 text-right text-sm font-bold focus:outline-none ${theme.marginInput}`}
											{...register(marginField, { valueAsNumber: true })}
										/>
										<span className="text-sm font-bold text-slate-700">%</span>
									</div>
								) : (
									<span className="font-semibold text-slate-800">{autoMargin}%</span>
								)}
								<span className="w-20 text-right text-xs text-slate-500">
									+{money(marginAmount)}
								</span>
							</dd>
						</div>

						<div className="flex items-baseline justify-between gap-2">
							<dt className="text-slate-600">IVA {ivaPercent}%</dt>
							<dd className="text-sm text-slate-600">+{money(ivaAmount)}</dd>
						</div>
					</dl>

					<div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-200 pt-3">
						<span className="text-sm font-bold text-slate-900">Precio final</span>
						{manual ? (
							<div className="flex items-center gap-1.5">
								<span className="text-xs font-semibold text-slate-500">USD</span>
								<input
									type="number"
									step="1"
									min="0"
									value={editingTotal ? totalDraft : String(marginTotal)}
									onFocus={() => {
										setTotalDraft(String(marginTotal));
										setEditingTotal(true);
									}}
									onChange={e => {
										setTotalDraft(e.target.value);
										onTotalChange(e.target.value);
									}}
									onBlur={() => setEditingTotal(false)}
									className={`w-28 rounded-md border px-2 py-1 text-right text-base font-extrabold focus:outline-none ${theme.totalInput}`}
								/>
							</div>
						) : (
							<span className={`text-base font-extrabold ${theme.total}`}>
								{moneyRound(total)}
							</span>
						)}
					</div>

					{floor > 0 && (
						<div
							className={`mt-2 rounded-md px-2 py-1.5 text-xs ${
								floorApplies
									? 'bg-violet-50 font-semibold text-violet-800'
									: 'bg-slate-50 text-slate-600'
							}`}
						>
							{floorApplies
								? `Se vende a ${moneyRound(floor)}: piso PVP de la marca (por margen daría ${moneyRound(marginTotal)}).`
								: `Piso PVP de la marca: ${moneyRound(floor)} — ya lo supera.`}
						</div>
					)}

					<p className="mt-2 text-xs text-slate-500">
						{manual
							? 'Lo fijás vos. Si CDR te cambia el costo, el precio se recalcula con este mismo margen.'
							: theme.hint}
					</p>
				</>
			)}
		</div>
	);
};

// Precio de venta por canal. Son dos precios distintos a propósito: en Mercado Libre
// hay que vender más caro para cubrir la comisión, así que cada uno tiene su margen
// y se ajustan por separado.
export const PriceBox = ({
	register,
	watch,
	setValue,
	categoryId,
	subcategoryId,
	isCdrProduct = false,
	costLocked = false,
	onEditSync,
	pvpWeb = 0,
	pvpMl = 0,
	productId,
}: Props) => {
	const pricing = usePricingConfig();
	const { data: mlPricingCfg } = useQuery({
		queryKey: ['ml_pricing_config'],
		queryFn: getMlPricingConfig,
	});
	const mlCfg = mlPricingCfg ?? DEFAULT_ML_PRICING;
	const isProfit = mlCfg.mode === 'profit';
	const fx = useUsdUyuRate().data?.rate ?? 0;
	const { data: mlFees } = useQuery({
		queryKey: ['ml_fees_product', productId],
		queryFn: () => getMlFeesForProduct(productId as string),
		enabled: !!productId,
	});

	const cost = Number(watch('variants.0.price') ?? 0) || 0;

	const autoWebMargin = webMarginFor(cost, pricing);
	const autoMlMargin = mlMarginFor(cost, categoryId || null, subcategoryId || null, mlCfg);

	const manualWeb = watch('manualPrice') === true;
	const manualMl = watch('manualPriceMl') === true;
	const manualProfit = watch('manualProfitMl') === true;
	const pvpFloorOn = watch('pvpFloor') === true;
	// Mismo criterio que las columnas generadas: ML sin pvpml usa el pvp web.
	const webFloor = pvpFloorOn ? pvpWeb : 0;
	const mlFloor = pvpFloorOn ? pvpMl || pvpWeb : 0;
	const hasPvp = pvpWeb > 0 || pvpMl > 0;

	return (
		<div className="mt-4">
			<div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h3 className="text-sm font-bold text-slate-800">Precio de venta</h3>
				<span className="text-xs text-slate-500">
					Cada canal tiene su margen: se ajustan por separado.
				</span>
			</div>

			{/* De dónde sale el COSTO, que es la otra mitad del precio. Se muestra acá
			    para que no haya que adivinar por qué un precio se mueve solo: el margen
			    lo ponés vos, el costo lo puede seguir moviendo CDR. */}
			{isCdrProduct && cost > 0 && (
				<div
					className={`mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
						costLocked
							? 'border-amber-200 bg-amber-50 text-amber-900'
							: 'border-slate-200 bg-slate-50 text-slate-600'
					}`}
				>
					<span>
						<span className="font-bold">
							{costLocked ? 'Costo congelado' : 'Costo sincronizado con CDR'}
						</span>
						{costLocked
							? ' — CDR no lo toca, tu precio queda clavado.'
							: ' — si CDR lo cambia, el precio final se recalcula con tu margen.'}
					</span>
					{onEditSync && (
						<button
							type="button"
							onClick={onEditSync}
							className="shrink-0 font-semibold text-brand-700 underline underline-offset-2 hover:text-brand-800"
						>
							{costLocked ? 'Volver a sincronizar' : 'Congelar costo'}
						</button>
					)}
				</div>
			)}

			{hasPvp && (
				<label
					className={`mb-3 flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
						pvpFloorOn ? 'border-violet-200 bg-violet-50 text-violet-900' : 'border-slate-200 bg-slate-50 text-slate-600'
					}`}
				>
					<input type="checkbox" className="mt-0.5 h-4 w-4 accent-violet-600" {...register('pvpFloor')} />
					<span>
						<span className="font-bold">Respetar PVP mínimo de la marca</span>
						{' — '}
						{pvpWeb > 0 && <>web {moneyRound(pvpWeb)}</>}
						{pvpWeb > 0 && pvpMl > 0 && ' · '}
						{pvpMl > 0 && <>ML {moneyRound(pvpMl)}</>}
						. El precio nunca baja de ahí (lo manda CDR y se actualiza solo).
					</span>
				</label>
			)}

			<div className="grid gap-3 md:grid-cols-2">
				<ChannelPanel
					channel="web"
					cost={cost}
					ivaPercent={pricing.iva_percent}
					autoMargin={autoWebMargin}
					manual={manualWeb}
					manualMargin={Number(watch('marginPercent') ?? 0) || 0}
					manualField="manualPrice"
					marginField="marginPercent"
					register={register}
					setValue={setValue}
					floor={webFloor}
				/>
				{isProfit ? (
					<MlProfitPanel
						cost={cost}
						cfg={mlCfg}
						fx={fx}
						categoryId={categoryId || null}
						subcategoryId={subcategoryId || null}
						floor={mlFloor}
						fees={mlFees ?? null}
						published={!!mlFees}
						manual={manualProfit}
						manualPct={Number(watch('profitPercentMl') ?? 0) || 0}
						register={register}
						setValue={setValue}
					/>
				) : (
					<ChannelPanel
						channel="ml"
						cost={cost}
						ivaPercent={mlCfg.iva_percent}
						autoMargin={autoMlMargin}
						manual={manualMl}
						manualMargin={Number(watch('marginPercentMl') ?? 0) || 0}
						manualField="manualPriceMl"
						marginField="marginPercentMl"
						register={register}
						setValue={setValue}
						floor={mlFloor}
					/>
				)}
			</div>

			{/* Modo recargo: igual mostramos cuánto queda neto en ML después de sus costos. */}
			{!isProfit && cost > 0 && fx > 0 && (() => {
				const out = mlPriceForProduct(mlCfg, fx, {
					cost,
					categoryId: categoryId || null,
					subcategoryId: subcategoryId || null,
					markupOverride: manualMl ? Number(watch('marginPercentMl') ?? 0) || 0 : null,
					floorUsd: mlFloor || null,
					commissionPct: mlFees?.commissionPct ?? null,
					shippingUyu: mlFees?.shippingUyu ?? null,
				});
				if (!out) return null;
				return (
					<details className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
						<summary className="cursor-pointer font-semibold text-slate-700">
							Ganancia neta en Mercado Libre:{' '}
							<span className={out.breakdown.profitUsd < 0 ? 'text-rose-700' : 'text-emerald-700'}>
								{money(out.breakdown.profitUsd)} ({out.breakdown.profitPct.toFixed(1)} %)
							</span>{' '}
							<span className="font-normal text-slate-500">después de comisión, cargo fijo y envío</span>
						</summary>
						<div className="mt-2">
							<BreakdownTable b={out.breakdown} currency={out.currency} fx={fx} />
						</div>
					</details>
				);
			})()}

			{(manualWeb || (isProfit ? manualProfit : manualMl)) && isCdrProduct && !costLocked && (
				<p className="mt-2 text-xs text-slate-500">
					Al guardar te preguntamos si querés congelar el costo, así el precio que
					fijaste no se mueve cuando CDR cambie el suyo.
				</p>
			)}
		</div>
	);
};

interface ProfitPanelProps {
	cost: number;
	cfg: MlPricingConfig;
	fx: number;
	categoryId: string | null;
	subcategoryId: string | null;
	floor: number;
	fees: { commissionPct: number | null; shippingUyu: number | null } | null;
	published: boolean;
	manual: boolean;
	manualPct: number;
	register: UseFormRegister<ProductFormValues>;
	setValue: UseFormSetValue<ProductFormValues>;
}

// Mercado Libre en modo GANANCIA NETA: se fija cuánto tiene que quedar después de los
// costos de ML (comisión + cargo fijo + envío) y el precio sale solo. Con "Ganancia manual"
// se pone una excepción para este producto (pisa tramo y categoría).
const MlProfitPanel = ({ cost, cfg, fx, categoryId, subcategoryId, floor, fees, published, manual, manualPct, register, setValue }: ProfitPanelProps) => {
	const theme = THEME.ml;
	const calc = (profitOverride: number | null) =>
		mlPriceForProduct(cfg, fx, {
			cost,
			categoryId,
			subcategoryId,
			profitOverride,
			floorUsd: floor || null,
			commissionPct: fees?.commissionPct ?? null,
			shippingUyu: fees?.shippingUyu ?? null,
		});
	const auto = calc(null);
	const out = manual ? calc(manualPct) : auto;

	const manualReg = register('manualProfitMl');
	const onManualChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		manualReg.onChange(e);
		if (e.target.checked && !manualPct && auto) {
			setValue('profitPercentMl', auto.pct, { shouldDirty: true });
		}
	};

	return (
		<div className={`rounded-xl border p-4 transition-colors ${manual ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200 bg-white'}`}>
			<div className="mb-3 flex items-start justify-between gap-3">
				<h4 className="flex items-center gap-2 text-sm font-bold text-slate-800">
					<span className={`h-2 w-2 rounded-full ${theme.dot}`} aria-hidden />
					{theme.title}
					<span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">GANANCIA NETA</span>
				</h4>
				<label className="flex cursor-pointer items-center gap-1.5">
					<input type="checkbox" className="h-4 w-4 accent-amber-600" {...manualReg} onChange={onManualChange} />
					<span className="whitespace-nowrap text-xs font-semibold text-slate-700">Ganancia manual</span>
				</label>
			</div>

			{cost <= 0 ? (
				<p className="text-xs text-slate-500">Cargá el costo para ver el precio.</p>
			) : !out || fx <= 0 ? (
				<p className="text-xs text-slate-500">Cargando cotización del dólar...</p>
			) : (
				<>
					<dl className="space-y-1.5 text-sm">
						<div className="flex items-baseline justify-between gap-2">
							<dt className="text-slate-600">Costo con IVA</dt>
							<dd className="font-semibold text-slate-800">{money(out.breakdown.costIvaUsd)}</dd>
						</div>
						<div className="flex items-center justify-between gap-2">
							<dt className="text-slate-600">
								Ganancia neta
								{!manual && <span className="ml-1 text-xs text-slate-400">({out.pctSource === 'tier' ? 'por tramo' : out.pctSource === 'category' ? 'por categoría' : 'por subcategoría'})</span>}
							</dt>
							<dd>
								{manual ? (
									<div className="flex items-center gap-1">
										<input
											type="number"
											step="0.1"
											min="0"
											className={`w-20 rounded-md border px-2 py-1 text-right text-sm font-bold focus:outline-none ${theme.marginInput}`}
											{...register('profitPercentMl', { valueAsNumber: true })}
										/>
										<span className="text-sm font-bold text-slate-700">%</span>
									</div>
								) : (
									<span className="font-semibold text-slate-800">{out.pct}%</span>
								)}
							</dd>
						</div>
					</dl>

					<div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-200 pt-3">
						<span className="text-sm font-bold text-slate-900">Precio en ML</span>
						<span className={`text-base font-extrabold ${theme.total}`}>
							{formatPriceCurrency(out.price, out.currency)}
							{out.currency === 'UYU' && <span className="ml-1 text-xs font-semibold text-slate-500">≈ {moneyRound(out.usd)}</span>}
						</span>
					</div>

					<div className="mt-2">
						<BreakdownTable b={out.breakdown} currency={out.currency} fx={fx} />
					</div>

					{out.floorApplied && (
						<div className="mt-2 rounded-md bg-violet-50 px-2 py-1.5 text-xs font-semibold text-violet-800">
							Se vende al piso PVP de la marca ({moneyRound(floor)}): por ganancia daría menos.
						</div>
					)}

					<p className="mt-2 text-xs text-slate-500">
						{published && fees?.commissionPct != null && fees?.shippingUyu != null
							? 'Comisión y envío reales de su publicación en ML (se actualizan solos cada semana).'
							: published
								? 'Publicado, pero todavía sin costos reales de ML: se usan los de respaldo hasta la próxima revisión (cada 10 min).'
								: 'Todavía no está publicado: se usan los costos de respaldo (los más altos). Al publicarlo se ajusta con los reales.'}
						{manual && ' Ganancia fijada para este producto: pisa tramo y categoría.'}
					</p>
				</>
			)}
		</div>
	);
};
