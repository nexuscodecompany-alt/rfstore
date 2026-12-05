import { useEffect, useState } from 'react';

const restante = (expiresAt: string | null | undefined) =>
	expiresAt ? Math.max(0, new Date(expiresAt).getTime() - Date.now()) : 0;

/** Milisegundos que le quedan al cupón; se actualiza cada segundo. */
export const useCountdown = (expiresAt: string | null | undefined) => {
	const [ms, setMs] = useState(() => restante(expiresAt));
	useEffect(() => {
		setMs(restante(expiresAt));
		if (!expiresAt) return;
		const t = setInterval(() => setMs(restante(expiresAt)), 1000);
		return () => clearInterval(t);
	}, [expiresAt]);
	return ms;
};

const dos = (n: number) => String(n).padStart(2, '0');

/**
 * Cuenta regresiva del cupón de bienvenida ("Vence en 23:59:12").
 * `variant="boxes"` para el popup; `inline` para textos chicos (checkout).
 */
export const CouponCountdown = ({
	expiresAt,
	variant = 'inline',
	dark = false,
}: {
	expiresAt: string | null | undefined;
	variant?: 'inline' | 'boxes';
	dark?: boolean;
}) => {
	const ms = useCountdown(expiresAt);
	if (!expiresAt) return null;
	if (ms <= 0) return <span className='font-semibold text-rose-600'>Venció</span>;

	const totalS = Math.floor(ms / 1000);
	const h = Math.floor(totalS / 3600);
	const m = Math.floor((totalS % 3600) / 60);
	const s = totalS % 60;

	if (variant === 'inline') {
		return (
			<span className='font-mono font-semibold tabular-nums'>
				{dos(h)}:{dos(m)}:{dos(s)}
			</span>
		);
	}

	const box = dark ? 'bg-white/10 text-white' : 'bg-ink-900 text-white';
	const label = dark ? 'text-white/60' : 'text-ink-500';
	return (
		<div className='flex items-start justify-center gap-2' aria-label={`Vence en ${h} horas ${m} minutos`}>
			{[
				[h, 'horas'],
				[m, 'min'],
				[s, 'seg'],
			].map(([v, l]) => (
				<div key={l as string} className='flex flex-col items-center'>
					<span className={`min-w-[3.25rem] rounded-lg px-2 py-1.5 font-mono text-2xl font-bold tabular-nums ${box}`}>
						{dos(v as number)}
					</span>
					<span className={`mt-1 text-[10px] uppercase tracking-wider ${label}`}>{l}</span>
				</div>
			))}
		</div>
	);
};
