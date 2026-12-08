import type { CSSProperties } from 'react';
import { useChristmasMode } from '../../hooks/settings/useChristmasMode';

/* ================================================================== */
/*  Modo Navidad: decoración liviana de la tienda pública.             */
/*  Todo es CSS + SVG inline (sin imágenes ni librerías), nada recibe   */
/*  clicks (pointer-events: none) y nada ocupa lugar en el layout.      */
/*  Se prende/apaga en /dashboard/home (app_settings.christmas_mode).   */
/*  Con "reducir movimiento" del sistema no cae nieve ni se mueve nada. */
/* ================================================================== */

const CSS = `
@keyframes rf-xmas-fall {
	0%   { transform: translate3d(0, -8vh, 0) rotate(0deg); }
	100% { transform: translate3d(var(--rf-drift, 20px), 108vh, 0) rotate(var(--rf-spin, 180deg)); }
}
@keyframes rf-xmas-sway {
	0%, 100% { margin-left: 0; }
	50%      { margin-left: var(--rf-sway, 18px); }
}
@keyframes rf-xmas-twinkle {
	0%, 100% { opacity: 1;   filter: drop-shadow(0 0 3px var(--rf-glow)) drop-shadow(0 0 7px var(--rf-glow)); }
	50%      { opacity: .45; filter: none; }
}
@keyframes rf-xmas-swing {
	0%, 100% { transform: rotate(-5deg); }
	50%      { transform: rotate(5deg); }
}
.rf-xmas-flake {
	position: absolute;
	top: 0;
	will-change: transform;
	animation-name: rf-xmas-fall;
	animation-timing-function: linear;
	animation-iteration-count: infinite;
}
.rf-xmas-flake > span {
	display: block;
	animation: rf-xmas-sway 3.5s ease-in-out infinite;
}
.rf-xmas-dot {
	border-radius: 9999px;
	background: #eef4fc;
	box-shadow: 0 0 0 .5px rgba(90, 125, 180, .5), 0 0 3px rgba(90, 125, 180, .55);
}
.rf-xmas-star { color: #e6effb; filter: drop-shadow(0 0 .6px rgba(60, 95, 155, .95)) drop-shadow(0 0 2px rgba(90, 125, 180, .6)); }
.rf-xmas-bulb { animation: rf-xmas-twinkle 2.4s ease-in-out infinite; }
.rf-xmas-ornament { transform-origin: top center; animation: rf-xmas-swing 4.5s ease-in-out infinite; }
@media (max-width: 640px) {
	.rf-xmas-flake:nth-child(2n) { display: none; }
}
@media (prefers-reduced-motion: reduce) {
	.rf-xmas-snow { display: none; }
	.rf-xmas-bulb, .rf-xmas-ornament { animation: none; }
}
`;

const XmasStyle = () => <style>{CSS}</style>;

/** El hook + la condición de cada adorno, en un solo lugar. */
const useXmas = (part?: 'snow' | 'lights') => {
	const { data } = useChristmasMode();
	if (!data?.enabled) return false;
	return part ? data[part] : true;
};

// Copos precalculados (determinísticos: nada de Math.random en cada render).
// Mitad puntos suaves, mitad copos de 6 puntas; varios tamaños y velocidades.
const FLAKES = Array.from({ length: 34 }, (_, i) => {
	const r = (n: number) => ((Math.sin((i + 1) * n) * 10000) % 1 + 1) % 1;
	const star = i % 3 !== 0;
	return {
		star,
		left: `${(r(12.9898) * 100).toFixed(2)}%`,
		size: star ? 9 + Math.round(r(78.233) * 9) : 3 + Math.round(r(78.233) * 4),
		duration: 11 + Math.round(r(39.425) * 12),
		delay: -Math.round(r(93.989) * 23),
		drift: Math.round(r(17.13) * 80 - 40),
		sway: Math.round(r(3.77) * 24 + 6),
		spin: Math.round(r(8.31) * 360 - 180),
		opacity: 0.6 + r(5.71) * 0.4,
	};
});

const Snowflake = ({ size }: { size: number }) => (
	<svg viewBox='0 0 24 24' width={size} height={size} className='rf-xmas-star'>
		<g stroke='currentColor' strokeWidth='1.9' strokeLinecap='round' fill='none'>
			{[0, 60, 120].map(a => (
				<g key={a} transform={`rotate(${a} 12 12)`}>
					<path d='M12 2v20' />
					<path d='M9 4.5l3 2.5 3-2.5M9 19.5l3-2.5 3 2.5' />
				</g>
			))}
		</g>
	</svg>
);

/** Nieve que cae por toda la pantalla. Montar UNA vez en el layout público. */
export const ChristmasSnow = () => {
	if (!useXmas('snow')) return null;

	return (
		<>
			<XmasStyle />
			<div aria-hidden='true' className='rf-xmas-snow pointer-events-none fixed inset-0 z-30 overflow-hidden'>
				{FLAKES.map((f, i) => (
					<div
						key={i}
						className='rf-xmas-flake'
						style={
							{
								left: f.left,
								opacity: f.opacity,
								animationDuration: `${f.duration}s`,
								animationDelay: `${f.delay}s`,
								'--rf-drift': `${f.drift}px`,
								'--rf-spin': `${f.star ? f.spin : 0}deg`,
							} as CSSProperties
						}
					>
						<span style={{ '--rf-sway': `${f.sway}px`, animationDelay: `${f.delay / 3}s` } as CSSProperties}>
							{f.star ? (
								<Snowflake size={f.size} />
							) : (
								<span className='rf-xmas-dot block' style={{ width: f.size, height: f.size }} />
							)}
						</span>
					</div>
				))}
			</div>
		</>
	);
};

const BULBS = [
	{ fill: '#ef4444', glow: 'rgba(239,68,68,.9)' },
	{ fill: '#facc15', glow: 'rgba(250,204,21,.9)' },
	{ fill: '#22c55e', glow: 'rgba(34,197,94,.9)' },
	{ fill: '#60a5fa', glow: 'rgba(96,165,250,.9)' },
];

/**
 * Guirnalda de luces que cuelga bajo el menú. Va dentro de un contenedor con
 * position (el bloque sticky del Navbar): queda absoluta debajo, sin empujar nada.
 */
export const ChristmasLights = () => {
	if (!useXmas('lights')) return null;

	return (
		<>
			<XmasStyle />
			<div aria-hidden='true' className='pointer-events-none absolute inset-x-0 top-full flex h-[22px] overflow-hidden'>
				{Array.from({ length: 48 }, (_, i) => {
					const b = BULBS[i % BULBS.length];
					return (
						<svg key={i} width='60' height='22' viewBox='0 0 60 22' className='shrink-0 overflow-visible'>
							<path d='M0 1 Q30 10 60 1' fill='none' stroke='#14532d' strokeWidth='1.5' />
							<rect x='27' y='4.5' width='6' height='3.5' rx='1' fill='#52525b' />
							<ellipse
								className='rf-xmas-bulb'
								style={{ animationDelay: `${(i % 5) * 0.5}s`, '--rf-glow': b.glow } as CSSProperties}
								cx='30'
								cy='13'
								rx='4'
								ry='5.6'
								fill={b.fill}
							/>
							<ellipse cx='28.6' cy='11.2' rx='1.1' ry='1.8' fill='#ffffff' opacity='.55' />
						</svg>
					);
				})}
			</div>
		</>
	);
};

/** Gorro de Papá Noel sobre el logo. El padre tiene que ser `relative`. */
export const ChristmasHat = ({ className = '-left-2 -top-3 h-8 w-9 -rotate-[18deg]' }: { className?: string }) => {
	if (!useXmas('lights')) return null;

	return (
		<svg aria-hidden='true' viewBox='0 0 64 56' className={`pointer-events-none absolute drop-shadow ${className}`}>
			<path d='M8 42 C14 18 30 4 50 10 C44 16 42 26 44 40 Z' fill='#dc2626' />
			<path d='M20 40 C24 24 34 14 46 12' fill='none' stroke='#b91c1c' strokeWidth='3' strokeLinecap='round' opacity='.6' />
			<path d='M50 10 C56 14 58 22 56 30' fill='none' stroke='#dc2626' strokeWidth='6' strokeLinecap='round' />
			<circle cx='56' cy='32' r='6' fill='#ffffff' />
			<rect x='2' y='38' width='48' height='12' rx='6' fill='#ffffff' />
		</svg>
	);
};

const ORNAMENTS = [
	{ x: '6%', len: 34, r: 13, fill: '#dc2626', delay: 0 },
	{ x: '14%', len: 58, r: 10, fill: '#facc15', delay: 0.8 },
	{ x: '22%', len: 22, r: 11, fill: '#16a34a', delay: 1.6 },
	{ x: '78%', len: 26, r: 11, fill: '#2563eb', delay: 0.4 },
	{ x: '86%', len: 52, r: 14, fill: '#dc2626', delay: 1.2 },
	{ x: '94%', len: 30, r: 10, fill: '#facc15', delay: 2 },
];

// Para secciones con contenido a los dos lados: cuelgan en el medio.
const ORNAMENTS_CENTER = [
	{ x: '41%', len: 30, r: 11, fill: '#dc2626', delay: 0 },
	{ x: '47%', len: 52, r: 13, fill: '#facc15', delay: 0.9 },
	{ x: '53%', len: 22, r: 10, fill: '#16a34a', delay: 1.7 },
	{ x: '59%', len: 40, r: 12, fill: '#2563eb', delay: 0.5 },
];

/**
 * Bolas de Navidad colgando del borde de arriba de una sección oscura (banners,
 * newsletter, footer). El padre tiene que ser `relative`. `side` deja sólo un
 * lado para no tapar textos centrados.
 */
export const ChristmasOrnaments = ({
	side = 'both',
	short = false,
}: {
	side?: 'both' | 'left' | 'right' | 'center';
	/** Hilos cortos: para secciones con poco aire arriba (footer). */
	short?: boolean;
}) => {
	if (!useXmas('lights')) return null;
	const items = (side === 'center' ? ORNAMENTS_CENTER : ORNAMENTS)
		.filter(o => (side === 'left' ? parseFloat(o.x) < 50 : side === 'right' ? parseFloat(o.x) > 50 : true))
		.map(o => (short ? { ...o, len: Math.round(o.len * 0.3), r: Math.round(o.r * 0.8) } : o));

	return (
		<>
			<XmasStyle />
			<div aria-hidden='true' className='pointer-events-none absolute inset-x-0 top-0 z-[5] hidden h-24 sm:block'>
				{items.map((o, i) => (
					<div
						key={i}
						className='rf-xmas-ornament absolute top-0'
						style={{ left: o.x, animationDelay: `${o.delay}s` }}
					>
						<svg width={o.r * 2 + 4} height={o.len + o.r * 2 + 8} className='overflow-visible'>
							<line x1={o.r + 2} y1='0' x2={o.r + 2} y2={o.len} stroke='rgba(255,255,255,.45)' strokeWidth='1' />
							<rect x={o.r - 2} y={o.len - 1} width='8' height='5' rx='1.2' fill='#d4d4d8' />
							<circle cx={o.r + 2} cy={o.len + o.r + 3} r={o.r} fill={o.fill} />
							<circle cx={o.r + 2} cy={o.len + o.r + 3} r={o.r} fill='url(#rf-xmas-shine)' />
							<path
								d={`M${3} ${o.len + o.r + 3} Q${o.r + 2} ${o.len + o.r + 8} ${o.r * 2 + 1} ${o.len + o.r + 3}`}
								fill='none'
								stroke='rgba(255,255,255,.55)'
								strokeWidth='1.3'
							/>
							<defs>
								<radialGradient id='rf-xmas-shine' cx='35%' cy='30%' r='65%'>
									<stop offset='0%' stopColor='#ffffff' stopOpacity='.75' />
									<stop offset='35%' stopColor='#ffffff' stopOpacity='.12' />
									<stop offset='100%' stopColor='#000000' stopOpacity='.25' />
								</radialGradient>
							</defs>
						</svg>
					</div>
				))}
			</div>
		</>
	);
};

/**
 * Nieve acumulada sobre el borde de arriba de una sección oscura (footer,
 * newsletter). El padre tiene que ser `relative`.
 */
export const ChristmasSnowCap = () => {
	if (!useXmas('snow')) return null;

	return (
		<svg
			aria-hidden='true'
			viewBox='0 0 1200 24'
			preserveAspectRatio='none'
			className='pointer-events-none absolute inset-x-0 -top-px z-[6] h-4 w-full sm:h-5'
		>
			<path
				d='M0 0 H1200 V8 C1170 18 1140 10 1110 14 C1075 20 1050 8 1015 12 C980 17 955 22 915 13 C880 6 850 18 815 15 C780 12 760 20 720 16 C690 13 660 6 625 12 C590 18 565 21 530 14 C495 8 470 17 435 16 C400 15 380 6 345 10 C310 15 285 22 250 15 C215 9 190 16 155 17 C120 18 100 8 65 11 C40 13 20 19 0 14 Z'
				fill='#ffffff'
			/>
		</svg>
	);
};

/** Ramita de acebo (hojas + bayas) para acompañar títulos. */
export const ChristmasHolly = ({ className = '' }: { className?: string }) => {
	if (!useXmas()) return null;

	return (
		<svg aria-hidden='true' viewBox='0 0 40 24' className={`pointer-events-none inline-block h-5 w-8 ${className}`}>
			<path d='M19 12 C14 4 6 4 2 7 C5 8 6 11 4 13 C8 12 10 15 9 18 C13 15 17 16 19 12 Z' fill='#15803d' />
			<path d='M21 12 C26 4 34 4 38 7 C35 8 34 11 36 13 C32 12 30 15 31 18 C27 15 23 16 21 12 Z' fill='#16a34a' />
			<circle cx='17' cy='14' r='3' fill='#dc2626' />
			<circle cx='23' cy='14' r='3' fill='#dc2626' />
			<circle cx='20' cy='9.5' r='3' fill='#ef4444' />
			<circle cx='19.2' cy='8.6' r='.9' fill='#ffffff' opacity='.7' />
		</svg>
	);
};

/** Saludo para la franja superior (sólo desde tablet para no apretar el mobile). */
export const ChristmasGreeting = () => {
	if (!useXmas()) return null;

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
