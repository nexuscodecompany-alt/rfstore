import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { supabase } from '../../supabase/client';
import {
	getSignupPromoConfig,
	saveSignupPromoConfig,
	promoConditionsText,
	promoValidHours,
	type PromoPaymentMethod,
	type SignupPromoConfig,
} from '../../actions/signupPromo';

const METHODS: [PromoPaymentMethod, string][] = [
	['transfer', 'Transferencia'],
	['deposit', 'Depósito (Abitab/Redpagos)'],
	['mercadopago', 'MercadoPago'],
	['placetopay', 'Tarjeta (Getnet)'],
];

/**
 * Pestaña "Bienvenida" de /dashboard/cupones: el popup que invita a
 * registrarse y el cupón personal que recibe cada cuenta nueva.
 */
export const SignupPromoConfigSection = () => {
	const qc = useQueryClient();
	const { data: saved } = useQuery({
		queryKey: ['app_setting', 'signup_promo'],
		queryFn: getSignupPromoConfig,
	});
	const [cfg, setCfg] = useState<SignupPromoConfig | null>(null);
	useEffect(() => {
		if (saved && !cfg) setCfg(saved);
	}, [saved, cfg]);

	const { data: stats } = useQuery({
		queryKey: ['welcome-coupons-stats'],
		queryFn: async () => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const { data, error } = await (supabase as any)
				.from('coupons')
				.select('used_count')
				.eq('kind', 'welcome');
			if (error) return null;
			const rows = (data ?? []) as { used_count: number }[];
			return { emitted: rows.length, used: rows.filter(r => r.used_count > 0).length };
		},
	});

	const m = useMutation({
		mutationFn: saveSignupPromoConfig,
		onSuccess: () => {
			qc.invalidateQueries({ queryKey: ['app_setting', 'signup_promo'] });
			toast.success('Promo de bienvenida guardada');
		},
		onError: (e: Error) => toast.error(e.message),
	});

	if (!cfg) return <p className='text-sm text-ink-400'>Cargando…</p>;

	const set = <K extends keyof SignupPromoConfig>(k: K, v: SignupPromoConfig[K]) =>
		setCfg({ ...cfg, [k]: v });

	const save = () => {
		if (!(cfg.percent >= 1 && cfg.percent <= 90)) return toast.error('El % va de 1 a 90');
		if ((cfg.min_order_usd ?? 0) < 0 || (cfg.max_discount_usd ?? 0) < 0)
			return toast.error('El mínimo y el tope no pueden ser negativos');
		if (cfg.payment_methods.length === 0)
			return toast.error('Elegí al menos un medio de pago');
		// Al prenderla por primera vez queda fija la fecha de arranque: las cuentas
		// que ya existían NO reciben cupón (sólo las que se crean desde ahora).
		const next = { ...cfg };
		if (next.enabled && !next.start_from) next.start_from = new Date().toISOString();
		setCfg(next);
		m.mutate(next);
	};

	const condiciones = promoConditionsText(cfg, { includeMax: false });

	return (
		<div className='space-y-5'>
			<div className='space-y-4 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
				<div className='flex flex-wrap items-start justify-between gap-3'>
					<div>
						<h2 className='font-bold text-ink-900'>Cupón de bienvenida</h2>
						<p className='max-w-2xl text-sm text-ink-500'>
							A los segundos de entrar a la tienda aparece un aviso: el cliente deja su
							mail (sin registrarse) y ahí mismo ve su código con la cuenta regresiva;
							además se lo mandamos por mail. Un cupón por mail, de <b>un solo uso</b>,
							válido sólo en su <b>primera compra</b>. Se lo sugerimos en el checkout.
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

				<div className='grid grid-cols-1 gap-4 sm:grid-cols-3'>
					<Field label='Descuento (%)'>
						<input
							type='number'
							min={1}
							max={90}
							value={cfg.percent}
							onChange={e => set('percent', Number(e.target.value))}
							className='input-base'
						/>
					</Field>
					<Field label='Aparece a los (segundos)'>
						<input
							type='number'
							min={0}
							max={120}
							value={cfg.delay_seconds}
							onChange={e => set('delay_seconds', Number(e.target.value))}
							className='input-base'
						/>
					</Field>
					<Field label='Vence a las (horas, 0 = no vence)'>
						<input
							type='number'
							min={0}
							max={8760}
							value={promoValidHours(cfg)}
							onChange={e => set('valid_hours', Number(e.target.value))}
							className='input-base'
						/>
					</Field>
				</div>

				<div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
					<Field label='Compra mínima (USD, 0 = sin mínimo)'>
						<input
							type='number'
							min={0}
							value={cfg.min_order_usd ?? 0}
							onChange={e => set('min_order_usd', Number(e.target.value))}
							className='input-base'
						/>
					</Field>
					<Field label='Descuento máximo (USD, 0 = sin tope)'>
						<input
							type='number'
							min={0}
							value={cfg.max_discount_usd ?? 0}
							onChange={e => set('max_discount_usd', Number(e.target.value))}
							className='input-base'
						/>
					</Field>
				</div>

				<Field label='Medios de pago en los que vale'>
					<div className='flex flex-wrap gap-3'>
						{METHODS.map(([k, label]) => (
							<label key={k} className='flex items-center gap-1.5 text-sm'>
								<input
									type='checkbox'
									checked={cfg.payment_methods.includes(k)}
									onChange={e =>
										set(
											'payment_methods',
											e.target.checked
												? [...cfg.payment_methods, k]
												: cfg.payment_methods.filter(x => x !== k)
										)
									}
									className='accent-brand-600'
								/>
								{label}
							</label>
						))}
					</div>
					<p className='mt-1 text-xs text-ink-500'>
						Igual que los cupones de carrito abandonado, por defecto sólo con
						transferencia (sin comisión de la pasarela). Si sumás medios con comisión,
						el descuento sale de tu margen.
					</p>
				</Field>

				<div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
					<Field label='Título del aviso'>
						<input
							value={cfg.title}
							maxLength={60}
							onChange={e => set('title', e.target.value)}
							className='input-base'
						/>
					</Field>
					<Field label='Texto del aviso'>
						<textarea
							value={cfg.text}
							maxLength={200}
							rows={2}
							onChange={e => set('text', e.target.value)}
							className='input-base'
						/>
					</Field>
				</div>

				{/* Vista previa */}
				<div className='rounded-xl bg-ink-50 p-4'>
					<p className='mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400'>
						Vista previa
					</p>
					<div className='mx-auto max-w-xs rounded-2xl bg-ink-900 p-5 text-center shadow-card'>
						<p className='text-xs font-bold tracking-[0.2em] text-white/90'>RF STORE</p>
						<p className='mt-2 font-bold text-white'>{cfg.title}</p>
						<p className='text-4xl font-extrabold text-white'>{cfg.percent}% OFF</p>
						<p className='mt-2 text-sm text-white/80'>{cfg.text}</p>
						<span className='mt-3 block rounded-md bg-white px-3 py-2 text-left text-xs text-ink-400'>
							Tu correo electrónico
						</span>
						<span className='mt-2 block rounded-md bg-brand-600 py-2 text-xs font-semibold text-white'>
							Quiero mi descuento
						</span>
						<p className='mt-2 text-[11px] text-white/60'>{condiciones}</p>
					</div>
				</div>

				<div className='flex flex-wrap items-center justify-between gap-3'>
					<p className='text-xs text-ink-500'>
						{cfg.start_from
							? `Reciben cupón las cuentas creadas desde el ${new Date(cfg.start_from).toLocaleDateString('es-UY')}.`
							: 'Al prenderla, sólo las cuentas que se creen desde ese momento reciben cupón.'}
						{' Por mail desde el popup: cualquiera que todavía no haya comprado.'}
						{stats && ` · Emitidos: ${stats.emitted} · Usados: ${stats.used}`}
					</p>
					<button
						onClick={save}
						disabled={m.isPending}
						className='rounded-lg bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50'
					>
						{m.isPending ? 'Guardando…' : 'Guardar'}
					</button>
				</div>
			</div>

			<WelcomeLeads />
		</div>
	);
};

/** Contactos que dejaron el mail en el popup (leads para el dueño). */
const WelcomeLeads = () => {
	const { data: leads = [], isLoading } = useQuery({
		queryKey: ['welcome-leads'],
		queryFn: async () => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const { data, error } = await (supabase as any)
				.from('coupons')
				.select('email, code, created_at, used_count')
				.eq('kind', 'welcome')
				.not('email', 'is', null)
				.order('created_at', { ascending: false })
				.limit(2000);
			if (error) throw new Error(error.message);
			return (data ?? []) as { email: string; code: string; created_at: string; used_count: number }[];
		},
	});

	const copiar = () => {
		navigator.clipboard?.writeText(leads.map(l => l.email).join('\n')).then(
			() => toast.success(`${leads.length} mails copiados`),
			() => toast.error('No se pudo copiar')
		);
	};

	return (
		<div className='space-y-3 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
			<div className='flex flex-wrap items-center justify-between gap-3'>
				<div>
					<h2 className='font-bold text-ink-900'>Contactos del popup ({leads.length})</h2>
					<p className='text-sm text-ink-500'>
						Los mails que pidieron el cupón de bienvenida, aunque no hayan comprado.
					</p>
				</div>
				{leads.length > 0 && (
					<button
						onClick={copiar}
						className='rounded-lg border border-ink-200 px-3 py-1.5 text-sm font-semibold text-ink-700 hover:bg-ink-50'
					>
						Copiar todos los mails
					</button>
				)}
			</div>
			{isLoading ? (
				<p className='text-sm text-ink-400'>Cargando…</p>
			) : leads.length === 0 ? (
				<p className='text-sm text-ink-400'>Todavía nadie dejó su mail.</p>
			) : (
				<div className='max-h-80 overflow-auto rounded-lg border border-ink-100'>
					<table className='w-full text-sm'>
						<thead className='sticky top-0 bg-ink-50 text-left text-xs text-ink-500'>
							<tr>
								<th className='px-3 py-2 font-medium'>Mail</th>
								<th className='px-3 py-2 font-medium'>Código</th>
								<th className='px-3 py-2 font-medium'>Fecha</th>
								<th className='px-3 py-2 font-medium'>Compró</th>
							</tr>
						</thead>
						<tbody>
							{leads.map(l => (
								<tr key={l.code} className='border-t border-ink-100'>
									<td className='px-3 py-1.5'>{l.email}</td>
									<td className='px-3 py-1.5 font-mono text-xs'>{l.code}</td>
									<td className='px-3 py-1.5 text-ink-500'>
										{new Date(l.created_at).toLocaleString('es-UY', { dateStyle: 'short', timeStyle: 'short' })}
									</td>
									<td className='px-3 py-1.5'>{l.used_count > 0 ? 'Sí' : '—'}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
};

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
	<div>
		<label className='mb-1 block text-sm font-medium text-ink-700'>{label}</label>
		{children}
	</div>
);
