import { useChristmasMode } from '../../hooks/settings/useChristmasMode';

/* ================================================================== */
/*  Modo Navidad: decoración liviana de la tienda pública.             */
/*  Todo es CSS + SVG inline (sin imágenes ni librerías), nada recibe   */
/*  clicks (pointer-events: none) y nada ocupa lugar en el layout.      */
/*  Se prende/apaga en /dashboard/home (app_settings.christmas_mode).   */
/*  Con "reducir movimiento" del sistema no cae nieve ni titilan luces. */
/* ================================================================== */

const CSS = `
@keyframes rf-xmas-fall {
	0%   { transform: translate3d(0, -10vh, 0); }
	100% { transform: translate3d(var(--rf-drift, 20px), 105vh, 0); }
}
@keyframes rf-xmas-twinkle {
	0%, 100% { opacity: 1; }
	50%      { opacity: .35; }
}
.rf-xmas-flake {
	position: absolute;
	top: 0;
	border-radius: 9999px;
	background: rgba(186, 208, 236, .85);
	box-shadow: 0 0 3px rgba(120, 150, 200, .45);
	will-change: transform;
	animation-name: rf-xmas-fall;
	animation-timing-function: linear;
	animation-iteration-count: infinite;
}
.rf-xmas-bulb { animation: rf-xmas-twinkle 2.4s ease-in-out infinite; }
@media (max-width: 640px) {
	.rf-xmas-flake:nth-child(2n) { display: none; }
}
@media (prefers-reduced-motion: reduce) {
	.rf-xmas-snow { display: none; }
	.rf-xmas-bulb { animation: none; }
}
`;

const XmasStyle = () => <style>{CSS}</style>;

// Copos precalculados (determinísticos: nada de Math.random en cada render).
const FLAKES = Array.from({ length: 22 }, (_, i) => {
	const r = (n: number) => ((Math.sin((i + 1) * n) * 10000) % 1 + 1) % 1;
	return {
		left: `${(r(12.9898) * 100).toFixed(2)}%`,
		size: 3 + Math.round(r(78.233) * 4),
		duration: 10 + Math.round(r(39.425) * 10),
		delay: -Math.round(r(93.989) * 20),
		drift: Math.round(r(17.13) * 60 - 30),
		opacity: 0.55 + r(5.71) * 0.45,
	};
});

/** Nieve que cae por toda la pantalla. Montar UNA vez en el layout público. */
export const ChristmasSnow = () => {
	const { data } = useChristmasMode();
	if (!data?.enabled || !data.snow) return null;

	return (
		<>
			<XmasStyle />
			<div
				aria-hidden='true'
				className='rf-xmas-snow pointer-events-none fixed inset-0 z-30 overflow-hidden'
			>
				{FLAKES.map((f, i) => (
					<span
						key={i}
						className='rf-xmas-flake'
						style={
							{
								left: f.left,
								width: f.size,
								height: f.size,
								opacity: f.opacity,
								animationDuration: `${f.duration}s`,
								animationDelay: `${f.delay}s`,
								'--rf-drift': `${f.drift}px`,
							} as React.CSSProperties
						}
					/>
				))}
			</div>
		</>
	);
};

const BULB_COLORS = ['#ef4444', '#facc15', '#22c55e', '#3b82f6'];

/**
 * Guirnalda de luces que cuelga bajo el menú. Va dentro de un contenedor con
 * position (el bloque sticky del Navbar): queda absoluta debajo, sin empujar nada.
 */
export const ChristmasLights = () => {
	const { data } = useChristmasMode();
	if (!data?.enabled || !data.lights) return null;

	return (
		<>
			<XmasStyle />
			<div
				aria-hidden='true'
				className='pointer-events-none absolute inset-x-0 top-full flex h-[18px] overflow-hidden'
			>
				{Array.from({ length: 48 }, (_, i) => (
					<svg
						key={i}
						width='56'
						height='18'
						viewBox='0 0 56 18'
						className='shrink-0'
					>
						<path
							d='M0 1 Q28 9 56 1'
							fill='none'
							stroke='#14532d'
							strokeWidth='1.4'
						/>
						<rect x='25' y='4' width='6' height='3' rx='1' fill='#3f3f46' />
						<ellipse
							className='rf-xmas-bulb'
							style={{ animationDelay: `${(i % 4) * 0.6}s` }}
							cx='28'
							cy='11'
							rx='3.6'
							ry='5'
							fill={BULB_COLORS[i % BULB_COLORS.length]}
						/>
					</svg>
				))}
			</div>
		</>
	);
};

/** Gorro de Papá Noel sobre el logo. El padre tiene que ser `relative`. */
export const ChristmasHat = () => {
	const { data } = useChristmasMode();
	if (!data?.enabled || !data.lights) return null;

	return (
		<svg
			aria-hidden='true'
			viewBox='0 0 64 56'
			className='pointer-events-none absolute -left-2 -top-3 h-8 w-9 -rotate-[18deg] drop-shadow'
		>
			<path d='M8 42 C14 18 30 4 50 10 C44 16 42 26 44 40 Z' fill='#dc2626' />
			<path d='M50 10 C56 14 58 22 56 30' fill='none' stroke='#dc2626' strokeWidth='6' strokeLinecap='round' />
			<circle cx='56' cy='32' r='6' fill='#ffffff' />
			<rect x='2' y='38' width='48' height='12' rx='6' fill='#ffffff' />
		</svg>
	);
};

/** Saludo para la franja superior (sólo desde tablet para no apretar el mobile). */
export const ChristmasGreeting = () => {
	const { data } = useChristmasMode();
	if (!data?.enabled) return null;

	return (
		<span className='hidden items-center gap-1.5 whitespace-nowrap font-semibold text-red-600 sm:flex'>
			<svg aria-hidden='true' viewBox='0 0 16 16' width='15' height='15'>
				<path d='M8 1 L12 7 H10 L13.5 11.5 H2.5 L6 7 H4 Z' fill='#16a34a' />
				<rect x='7' y='11.5' width='2' height='3' fill='#92400e' />
				<circle cx='8' cy='1.6' r='1.2' fill='#facc15' />
			</svg>
			¡Felices fiestas!
		</span>
	);
};
