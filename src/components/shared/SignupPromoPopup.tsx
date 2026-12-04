import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { HiOutlineGift, HiXMark, HiOutlineClipboardDocument } from 'react-icons/hi2';
import { useUser } from '../../hooks';
import {
	getSignupPromoConfig,
	promoConditionsText,
	WELCOME_COUPON_STORAGE,
	type WelcomeCoupon,
} from '../../actions/signupPromo';

/** Si el visitante cierra el popup, no se lo volvemos a mostrar por unos días. */
const DISMISS_KEY = 'rf_signup_promo_dismissed';
const DISMISS_DAYS = 3;
/** Pantallas donde el popup molestaría o no tiene sentido. */
const HIDDEN_ON = ['/login', '/registro', '/recuperar-contrasena', '/account'];

const wasDismissedRecently = () => {
	try {
		const t = Number(localStorage.getItem(DISMISS_KEY));
		return Number.isFinite(t) && t > 0 && Date.now() - t < DISMISS_DAYS * 86_400_000;
	} catch {
		return false;
	}
};

const readNewCoupon = (): WelcomeCoupon | null => {
	try {
		const raw = localStorage.getItem(WELCOME_COUPON_STORAGE);
		return raw ? (JSON.parse(raw) as WelcomeCoupon) : null;
	} catch {
		return null;
	}
};

/**
 * Popup "registrate y tenés X% en tu primera compra" (se configura en
 * /dashboard/cupones → Bienvenida). Aparece a los N segundos de entrar, sólo a
 * quien no tiene cuenta, y no vuelve por unos días si lo cierra.
 *
 * Después de registrarse, el mismo componente le muestra el código una vez.
 */
export const SignupPromoPopup = () => {
	const { pathname } = useLocation();
	const navigate = useNavigate();
	const { session, isLoading } = useUser();
	const [email, setEmail] = useState('');
	const [open, setOpen] = useState(false);
	const [newCoupon, setNewCoupon] = useState<WelcomeCoupon | null>(null);

	const { data: cfg } = useQuery({
		queryKey: ['app_setting', 'signup_promo'],
		queryFn: getSignupPromoConfig,
		staleTime: 5 * 60_000,
		refetchOnWindowFocus: false,
	});

	// Recién registrado: mostrar el cupón que emitió el servidor.
	useEffect(() => {
		if (!session) return;
		const c = readNewCoupon();
		if (c) setNewCoupon(c);
	}, [session, pathname]);

	// Invitación a registrarse.
	useEffect(() => {
		if (isLoading || session || !cfg?.enabled) return;
		if (HIDDEN_ON.some(p => pathname.startsWith(p))) return;
		if (wasDismissedRecently()) return;
		const ms = Math.max(0, Number(cfg.delay_seconds) || 0) * 1000;
		const t = setTimeout(() => setOpen(true), ms);
		return () => clearTimeout(t);
		// pathname fuera de las deps a propósito: navegar no reinicia el reloj.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isLoading, session, cfg?.enabled, cfg?.delay_seconds]);

	// Si entra a login/registro con el popup abierto, se cierra solo.
	useEffect(() => {
		if (open && HIDDEN_ON.some(p => pathname.startsWith(p))) setOpen(false);
	}, [pathname, open]);

	const dismiss = () => {
		setOpen(false);
		try {
			localStorage.setItem(DISMISS_KEY, String(Date.now()));
		} catch {
			/* nada */
		}
	};

	const closeCoupon = () => {
		setNewCoupon(null);
		try {
			localStorage.removeItem(WELCOME_COUPON_STORAGE);
		} catch {
			/* nada */
		}
	};

	/* ---------- ya registrado: su código ---------- */
	if (newCoupon) {
		const vence = newCoupon.expires_at
			? new Date(newCoupon.expires_at).toLocaleDateString('es-UY', {
					day: 'numeric',
					month: 'long',
			  })
			: null;
		return (
			<Modal onClose={closeCoupon} label='Tu cupón de bienvenida'>
				<div className='grid h-12 w-12 place-items-center rounded-2xl bg-emerald-100 text-emerald-700'>
					<HiOutlineGift size={26} />
				</div>
				<h2 className='mt-3 text-xl font-bold text-ink-900'>¡Listo, ya tenés tu cuenta!</h2>
				<p className='mt-1 text-sm text-ink-600'>
					Este es tu cupón de <b>{newCoupon.percent}% OFF</b> para tu primera compra. Lo
					vas a ver sugerido en el checkout.
				</p>
				<button
					type='button'
					onClick={() => {
						navigator.clipboard?.writeText(newCoupon.code).then(
							() => toast.success('Código copiado'),
							() => undefined
						);
					}}
					className='mt-4 flex w-full items-center justify-between rounded-xl border-2 border-dashed border-emerald-400 bg-emerald-50 px-4 py-3 font-mono text-lg font-bold tracking-wider text-emerald-800'
				>
					{newCoupon.code}
					<HiOutlineClipboardDocument size={20} />
				</button>
				<p className='mt-2 text-xs text-ink-500'>
					{promoConditionsText({ ...newCoupon, valid_days: null })}
					{vence ? ` Válido hasta el ${vence}.` : ''}
				</p>
				<button
					type='button'
					onClick={closeCoupon}
					className='mt-5 w-full rounded-full bg-ink-900 py-3 text-sm font-semibold text-white hover:bg-ink-800'
				>
					Seguir comprando
				</button>
			</Modal>
		);
	}

	if (!open || !cfg?.enabled || session) return null;

	const next = encodeURIComponent(pathname || '/');
	const condiciones = promoConditionsText(cfg, { includeMax: false });

	// El cupón es personal: se emite al crear la cuenta. El correo que deja acá
	// llega precargado al registro, así sólo le falta nombre y contraseña.
	const go = (e: React.FormEvent) => {
		e.preventDefault();
		setOpen(false);
		const mail = email.trim();
		navigate(`/registro?next=${next}${mail ? `&email=${encodeURIComponent(mail)}` : ''}`);
	};

	return (
		<Modal onClose={dismiss} label={cfg.title} dark>
			<p className='text-sm font-bold tracking-[0.2em] text-white/90'>RF STORE</p>
			<h2 className='mt-3 text-lg font-bold text-white'>{cfg.title}</h2>
			<p className='mt-1 text-5xl font-extrabold tracking-tight text-white'>
				{cfg.percent}% OFF
			</p>
			<p className='mt-3 text-sm text-white/80'>{cfg.text}</p>
			<form onSubmit={go} className='mt-5 space-y-2.5'>
				<input
					type='email'
					value={email}
					onChange={e => setEmail(e.target.value)}
					placeholder='Tu correo electrónico'
					autoComplete='email'
					className='w-full rounded-lg bg-white px-4 py-3 text-sm text-ink-900 placeholder:text-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-400'
				/>
				<button
					type='submit'
					className='w-full rounded-lg bg-brand-600 py-3 text-sm font-semibold text-white transition-colors hover:bg-brand-500'
				>
					Quiero mi descuento
				</button>
			</form>
			<p className='mt-3 text-xs text-white/60'>{condiciones}</p>
			<button
				type='button'
				onClick={dismiss}
				className='mt-1 w-full py-2 text-xs font-medium text-white/50 hover:text-white/80'
			>
				Ahora no
			</button>
		</Modal>
	);
};

const Modal = ({
	children,
	onClose,
	label,
	dark = false,
}: {
	children: React.ReactNode;
	onClose: () => void;
	label: string;
	dark?: boolean;
}) => {
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [onClose]);

	return (
		<div
			role='dialog'
			aria-modal='true'
			aria-label={label}
			className='fixed inset-0 z-[70] flex items-end justify-center bg-ink-900/50 p-4 backdrop-blur-sm sm:items-center'
			onClick={onClose}
		>
			<div
				className={`relative w-full max-w-sm rounded-3xl p-6 text-center shadow-2xl [&>div:first-child]:mx-auto ${
					dark ? 'border border-white/10 bg-ink-900' : 'bg-white'
				}`}
				onClick={e => e.stopPropagation()}
			>
				<button
					type='button'
					onClick={onClose}
					aria-label='Cerrar'
					className={`absolute right-3 top-3 rounded-full p-1.5 ${
						dark ? 'text-white/50 hover:bg-white/10 hover:text-white' : 'text-ink-400 hover:bg-ink-100 hover:text-ink-700'
					}`}
				>
					<HiXMark size={20} />
				</button>
				{children}
			</div>
		</div>
	);
};
