import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
	deriAction,
	getDeriConfig,
	saveDeriConfig,
	type DeriCatalog,
	type DeriConfig,
} from '../../actions/deri';

const ZONAS: [string, string][] = [
	['montevideo', 'Montevideo'],
	['canelones', 'Canelones'],
	['interior', 'Interior'],
];

const input =
	'w-full rounded-lg border border-ink-200 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-300';

/**
 * Panel → Envíos → Deri (Gestión Post). La clave de la API NO se carga acá: vive
 * en los secrets de Supabase. Acá sólo el interruptor y las opciones.
 */
export const DeriConfigSection = () => {
	const qc = useQueryClient();
	const { data: saved } = useQuery({ queryKey: ['app_setting', 'deri_config'], queryFn: getDeriConfig });
	const [cfg, setCfg] = useState<DeriConfig | null>(null);
	useEffect(() => {
		if (saved && !cfg) setCfg(saved);
	}, [saved, cfg]);

	const catalog = useQuery({
		queryKey: ['deri-catalog'],
		queryFn: () => deriAction<DeriCatalog>('catalog').catch(e => ({ ok: false, connected: false, error: (e as Error).message }) as DeriCatalog),
		staleTime: 5 * 60_000,
	});

	const save = useMutation({
		mutationFn: saveDeriConfig,
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: ['app_setting', 'deri_config'] });
			toast.success('Configuración de Deri guardada');
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const tick = useMutation({
		mutationFn: () => deriAction('tick'),
		onSuccess: r =>
			toast.success(
				r?.skipped
					? 'La integración está apagada'
					: `Creados: ${r?.created ?? 0} · Con error: ${r?.failed ?? 0} · Estados actualizados: ${r?.refreshed ?? 0}`
			),
		onError: (e: Error) => toast.error(e.message),
	});

	if (!cfg) return null;
	const set = <K extends keyof DeriConfig>(k: K, v: DeriConfig[K]) => setCfg({ ...cfg, [k]: v });
	const cat = catalog.data;

	const guardar = () => {
		if (cfg.zones.length === 0) return toast.error('Elegí al menos una zona');
		const next = { ...cfg };
		// Al prender por primera vez: sólo las órdenes cobradas desde ahora (no el histórico).
		if (next.enabled && !next.start_from) next.start_from = new Date().toISOString();
		setCfg(next);
		save.mutate(next);
	};

	return (
		<div className='space-y-4 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
			<div className='flex flex-wrap items-start justify-between gap-3'>
				<div>
					<h2 className='text-lg font-bold text-ink-900'>Deri (Gestión Post)</h2>
					<p className='max-w-2xl text-sm text-ink-500'>
						Las ventas web pagadas de las zonas elegidas se mandan como envío a Deri (solas o con el
						botón de cada orden, según el modo). El estado se actualiza solo, la etiqueta se imprime
						desde la orden y al cliente le llega el link de seguimiento por mail.
					</p>
				</div>
				<label className='flex cursor-pointer items-center gap-2 text-sm font-semibold'>
					<input
						type='checkbox'
						checked={cfg.enabled}
						onChange={e => set('enabled', e.target.checked)}
						className='h-5 w-5 accent-brand-600'
					/>
					{cfg.enabled ? 'Prendida' : 'Apagada'}
				</label>
			</div>

			{/* Modo: automático o a demanda */}
			<div className='flex flex-col gap-2 rounded-xl border border-ink-200 p-3 text-sm sm:flex-row sm:gap-6'>
				<label className='flex cursor-pointer items-start gap-2'>
					<input
						type='radio'
						name='deri-mode'
						className='mt-1 accent-brand-600'
						checked={cfg.auto_create !== false}
						onChange={() => set('auto_create', true)}
					/>
					<span>
						<b>Automático</b>
						<span className='block text-xs text-ink-500'>Cada venta cobrada se crea sola en Deri.</span>
					</span>
				</label>
				<label className='flex cursor-pointer items-start gap-2'>
					<input
						type='radio'
						name='deri-mode'
						className='mt-1 accent-brand-600'
						checked={cfg.auto_create === false}
						onChange={() => set('auto_create', false)}
					/>
					<span>
						<b>A demanda</b>
						<span className='block text-xs text-ink-500'>
							Sólo se crea cuando tocás "Crear envío en Deri" en la orden.
						</span>
					</span>
				</label>
			</div>

			{/* Estado de la conexión */}
			<div
				className={`rounded-xl p-3 text-sm ${
					catalog.isLoading ? 'bg-ink-50 text-ink-500' : cat?.connected ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'
				}`}
			>
				{catalog.isLoading ? (
					'Probando la conexión con Deri…'
				) : cat?.connected ? (
					<>
						<b>Conectado a Deri</b>
						{cat.settings && (cat.settings as { supplier?: { name?: string } }).supplier?.name
							? ` como ${(cat.settings as { supplier?: { name?: string } }).supplier?.name}`
							: ''}
						.
					</>
				) : (
					<>
						<b>Sin conexión:</b> {cat?.error ?? 'no se pudo consultar Deri'}. Falta cargar la clave de la API.
					</>
				)}
				{cat?.webhook_url && (
					<div className='mt-2'>
						<p className='text-xs font-semibold'>URL de avisos (webhook) para pasarle a Deri:</p>
						<div className='mt-1 flex gap-2'>
							<code className='flex-1 break-all rounded bg-white/70 px-2 py-1 text-xs'>{cat.webhook_url}</code>
							<button
								className='rounded border border-current px-2 text-xs font-semibold'
								onClick={() =>
									navigator.clipboard?.writeText(cat.webhook_url ?? '').then(() => toast.success('Copiada'))
								}
							>
								Copiar
							</button>
						</div>
					</div>
				)}
				<button className='mt-2 text-xs font-semibold underline' onClick={() => catalog.refetch()}>
					Probar de nuevo
				</button>
			</div>

			<div>
				<p className='mb-1 text-sm font-medium text-ink-700'>Zonas que se mandan a Deri</p>
				<div className='flex flex-wrap gap-4'>
					{ZONAS.map(([k, label]) => (
						<label key={k} className='flex items-center gap-1.5 text-sm'>
							<input
								type='checkbox'
								className='accent-brand-600'
								checked={cfg.zones.includes(k)}
								onChange={e =>
									set('zones', e.target.checked ? [...cfg.zones, k] : cfg.zones.filter(z => z !== k))
								}
							/>
							{label}
						</label>
					))}
				</div>
				<p className='mt-1 text-xs text-ink-500'>El interior hoy va por DAC: marcalo sólo si Deri también lo cubre.</p>
			</div>

			<div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
				<div>
					<label className='mb-1 block text-sm font-medium text-ink-700'>Tipo de servicio</label>
					<select
						className={input}
						value={cfg.service_type_id ?? ''}
						onChange={e => set('service_type_id', e.target.value || null)}
					>
						<option value=''>El de la conexión (por defecto)</option>
						{(cat?.service_types ?? []).map(s => (
							<option key={s.id} value={s.id}>
								{s.name}
							</option>
						))}
					</select>
				</div>
				<div>
					<label className='mb-1 block text-sm font-medium text-ink-700'>Tipo de envío</label>
					<select
						className={input}
						value={cfg.shipment_type_id ?? ''}
						onChange={e => set('shipment_type_id', e.target.value || null)}
					>
						<option value=''>El de la conexión (por defecto)</option>
						{(cat?.shipment_types ?? []).map(s => (
							<option key={s.id} value={s.id}>
								{s.name}
							</option>
						))}
					</select>
				</div>
			</div>

			<div>
				<label className='mb-1 block text-sm font-medium text-ink-700'>Tamaño de paquete de Gestión Post</label>
				<select
					className={input}
					value={cfg.package_size_id ?? ''}
					onChange={e => set('package_size_id', e.target.value || null)}
				>
					<option value=''>Automático según los productos de la orden</option>
					{(cat?.package_sizes ?? []).map(s => (
						<option key={s.id} value={s.id}>
							{s.name}
							{s.description ? ` — ${s.description}` : ''}
						</option>
					))}
				</select>
				<p className='mt-1 text-xs text-ink-500'>
					En automático se suma el peso de los productos y se toma el lado más largo (datos de CDR) y se elige el tamaño más chico donde entra. Lo que no tiene peso ni medidas cuenta como el paquete por defecto de abajo.
				</p>
			</div>

			<div>
				<p className='mb-1 text-sm font-medium text-ink-700'>Paquete por defecto</p>
				<div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
					{(
						[
							['width', 'Ancho (cm)'],
							['height', 'Alto (cm)'],
							['length', 'Largo (cm)'],
							['weight', 'Peso (kg)'],
						] as const
					).map(([k, label]) => (
						<div key={k}>
							<label className='block text-xs text-ink-500'>{label}</label>
							<input
								type='number'
								min={0}
								step='0.1'
								className={input}
								value={cfg.package[k]}
								onChange={e => set('package', { ...cfg.package, [k]: Number(e.target.value) || 0 })}
							/>
						</div>
					))}
				</div>
			</div>

			<div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
				<div>
					<label className='mb-1 block text-sm font-medium text-ink-700'>
						Plazo de entrega (días hábiles, si el operador no usa franjas)
					</label>
					<input
						type='number'
						min={1}
						max={15}
						className={input}
						value={cfg.delivery_days}
						onChange={e => set('delivery_days', Math.max(1, Number(e.target.value) || 1))}
					/>
				</div>
				<div className='space-y-2 pt-1'>
					<label className='flex items-start gap-2 text-sm'>
						<input
							type='checkbox'
							className='mt-1 accent-brand-600'
							checked={cfg.is_prepared}
							onChange={e => set('is_prepared', e.target.checked)}
						/>
						<span>
							Crear ya como <b>Preparado</b>
							<span className='block text-xs text-ink-500'>
								Si no, entra "Registrado" y se marca preparado desde la orden cuando el paquete está listo.
							</span>
						</span>
					</label>
					<label className='flex items-center gap-2 text-sm'>
						<input
							type='checkbox'
							className='accent-brand-600'
							checked={cfg.notify_customer}
							onChange={e => set('notify_customer', e.target.checked)}
						/>
						Mandarle al cliente el mail con el link de seguimiento
					</label>
				</div>
			</div>

			<div className='flex flex-wrap items-center justify-between gap-3'>
				<p className='text-xs text-ink-500'>
					{cfg.start_from
						? `Se mandan las órdenes cobradas desde el ${new Date(cfg.start_from).toLocaleDateString('es-UY')}.`
						: 'Al prenderla se mandan sólo las órdenes que se cobren desde ese momento.'}{' '}
					Revisa cada 10 minutos.
				</p>
				<div className='flex gap-2'>
					<button
						onClick={() => tick.mutate()}
						disabled={tick.isPending || !cfg.enabled}
						className='rounded-lg border border-ink-200 px-4 py-2 text-sm font-semibold text-ink-700 hover:bg-ink-50 disabled:opacity-50'
					>
						{tick.isPending ? 'Revisando…' : 'Revisar ahora'}
					</button>
					<button
						onClick={guardar}
						disabled={save.isPending}
						className='rounded-lg bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50'
					>
						{save.isPending ? 'Guardando…' : 'Guardar'}
					</button>
				</div>
			</div>
		</div>
	);
};
