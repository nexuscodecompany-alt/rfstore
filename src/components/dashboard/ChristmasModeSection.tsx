import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { updateAppSetting } from '../../actions/cdr';
import {
	CHRISTMAS_MODE_KEY,
	CHRISTMAS_MODE_QUERY_KEY,
	DEFAULT_CHRISTMAS_MODE,
	useChristmasMode,
	type ChristmasMode,
} from '../../hooks/settings/useChristmasMode';

const Switch = ({
	checked,
	disabled,
	onChange,
	label,
}: {
	checked: boolean;
	disabled?: boolean;
	onChange: (v: boolean) => void;
	label: string;
}) => (
	<button
		type='button'
		role='switch'
		aria-checked={checked}
		aria-label={label}
		disabled={disabled}
		onClick={() => onChange(!checked)}
		className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
			checked ? 'bg-emerald-500' : 'bg-ink-300'
		}`}
	>
		<span
			className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
				checked ? 'translate-x-5' : 'translate-x-0.5'
			}`}
		/>
	</button>
);

/**
 * "Modo Navidad": prende/apaga la decoración navideña de la tienda pública
 * (app_settings.christmas_mode). Cada switch guarda al instante.
 */
export const ChristmasModeSection = () => {
	const qc = useQueryClient();
	const { data, isLoading } = useChristmasMode();
	const mode = data ?? DEFAULT_CHRISTMAS_MODE;

	const save = useMutation({
		mutationFn: async (next: ChristmasMode) => {
			await updateAppSetting(CHRISTMAS_MODE_KEY, next);
			return next;
		},
		onSuccess: next => {
			qc.setQueryData(CHRISTMAS_MODE_QUERY_KEY, next);
			toast.success(
				next.enabled ? 'Modo Navidad guardado' : 'Modo Navidad apagado',
				{ position: 'bottom-right' }
			);
		},
		onError: (e: Error) =>
			toast.error(e.message || 'No se pudo guardar', { position: 'bottom-right' }),
	});

	const set = (patch: Partial<ChristmasMode>) => save.mutate({ ...mode, ...patch });
	const busy = isLoading || save.isPending;

	return (
		<section className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
			<div className='flex items-start justify-between gap-4'>
				<div>
					<h2 className='font-bold text-ink-900'>Modo Navidad</h2>
					<p className='text-xs text-ink-500'>
						Decoración navideña en toda la tienda: nieve cayendo, guirnalda de
						luces bajo el menú, gorro de Papá Noel en el logo y un "¡Felices
						fiestas!" en la franja superior. Es liviana (no carga imágenes), no
						tapa botones y no aparece en este panel. Apagalo cuando terminen las
						fiestas y la tienda vuelve a como estaba.
					</p>
				</div>
				<Switch
					label='Modo Navidad'
					checked={mode.enabled}
					disabled={busy}
					onChange={v => set({ enabled: v })}
				/>
			</div>

			{mode.enabled && (
				<div className='mt-4 space-y-3 border-t border-ink-100 pt-4'>
					<label className='flex items-center justify-between gap-4 text-sm text-ink-700'>
						<span>
							Nieve cayendo
							<span className='block text-xs text-ink-400'>
								Pocos copos y suaves. A quien tenga activado "reducir movimiento"
								en su dispositivo no se le muestra.
							</span>
						</span>
						<Switch
							label='Nieve cayendo'
							checked={mode.snow}
							disabled={busy}
							onChange={v => set({ snow: v })}
						/>
					</label>
					<label className='flex items-center justify-between gap-4 text-sm text-ink-700'>
						<span>
							Luces y gorro de Papá Noel
							<span className='block text-xs text-ink-400'>
								Guirnalda bajo el menú y gorrito sobre el logo.
							</span>
						</span>
						<Switch
							label='Luces y gorro de Papá Noel'
							checked={mode.lights}
							disabled={busy}
							onChange={v => set({ lights: v })}
						/>
					</label>
				</div>
			)}
		</section>
	);
};
