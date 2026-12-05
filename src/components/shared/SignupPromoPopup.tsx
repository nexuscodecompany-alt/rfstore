import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { HiOutlineGift, HiXMark, HiOutlineClipboardDocument } from 'react-icons/hi2';
import { useUser } from '../../hooks';
import {
	claimWelcomeByEmail,
	getSignupPromoConfig,
	promoConditionsText,
	readClaimedCoupon,
	WELCOME_COUPON_STORAGE,
	type WelcomeCoupon,
} from '../../actions/signupPromo';
import { CouponCountdown } from './CouponCountdown';

/** Se muestra UNA sola vez por visitante (lo cierre o no). */
const SEEN_KEY = 'rf_signup_promo_seen';
/** Pantallas donde el popup molestaría o no tiene sentido. */
const HIDDEN_ON = ['/login', '/registro', '/recuperar-contrasena', '/account'];

const wasSeen = () => {
	try {
		return !!localStorage.getItem(SEEN_KEY);
	} catch {
		return false;
	}
};
const markSeen = () => {
	try {
		localStorage.setItem(SEEN_KEY, String(Date.now()));
	} catch {
		/* nada */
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
 * Popup "¡Tu primera compra tiene premio!" (se configura en /dashboard/cupones
 * → Bienvenida). Aparece a los N segundos de entrar a quien no tiene sesión ni
 * dejó ya su mail. Aparece UNA sola vez por visitante.
 *
 * NO pide registrarse (pedido del cliente: así se pierde la venta): deja el mail
 * y ahí mismo ve su código con la cuenta regresiva; además le llega por mail.
 * Si alguien se registra por su cuenta, el mismo componente le muestra el
 * código una vez.
 */
export const SignupPromoPopup = () => {
	const { pathname } = useLocation();
	const { session, isLoading } = useUser();
	const [email, setEmail] = useState('');
	const [open, setOpen] = useState(false);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState('');
	const [mailed, setMailed] = useState(false);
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
		if (wasSeen()) return;
		// Ya lo pidió en este navegador y sigue vigente: no se lo volvemos a ofrecer.
		if (readClaimedCoupon()) return;
		const ms = Math.max(0, Number(cfg.delay_seconds) || 0) * 1000;
		const t = setTimeout(() => {
			// Se marca al mostrarse: no vuelve a aparecer aunque no lo cierre.
			markSeen();
			setOpen(true);
		}, ms);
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
		markSeen();
	};

	const closeCoupon = () => {
		setNewCoupon(null);
		try {
			localStorage.removeItem(WELCOME_COUPON_STORAGE);
		} catch {
			/* nada */
		}
	};

	/* ---------- ya tiene su código (pedido recién o al registrarse) ---------- */
	if (newCoupon) {
		return (
			<Modal onClose={closeCoupon} label='Tu cupón de bienvenida'>
				<div className='grid h-12 w-12 place-items-center rounded-2xl bg-emerald-100 text-emerald-700'>
					<HiOutlineGift size={26} />
				</div>
				<h2 className='mt-3 text-xl font-bold text-ink-900'>¡Listo! Este es tu código</h2>
				<p className='mt-1 text-sm text-ink-600'>
					<b>{newCoupon.percent}% OFF</b> en tu primera compra. Pegalo en el checkout, en
					"Cupón de descuento".
					{mailed ? ' También te lo mandamos por mail.' : ''}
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
				{newCoupon.expires_at && (
					<div className='mt-4'>
						<p className='mb-2 text-xs font-semibold uppercase tracking-wider text-ink-500'>Vence en</p>
						<CouponCountdown expiresAt={newCoupon.expires_at} variant='boxes' />
					</div>
				)}
				<p className='mt-3 text-xs text-ink-500'>
					{promoConditionsText({ ...newCoupon, valid_days: null })}
				</p>
				<Link
					to='/tienda'
					onClick={closeCoupon}
					className='mt-5 block w-full rounded-full bg-ink-900 py-3 text-sm font-semibold text-white hover:bg-ink-800'
				>
					Ir a comprar
				</Link>
			</Modal>
		);
	}

	if (!open || !cfg?.enabled || session) return null;

	const condiciones = promoConditionsText(cfg, { includeMax: false });

	// Sin registro: el servidor emite el cupón para ese mail y se lo manda.
	const go = async (e: React.FormEvent) => {
		e.preventDefault();
		const mail = email.trim();
		if (!mail) {
			setError('Escribí tu correo para recibir el código.');
			return;
		}
		setSending(true);
		setError('');
		const r = await claimWelcomeByEmail(mail);
		setSending(false);
		if (!r.ok) {
			setError(r.error);
			return;
		}
		setMailed(r.mailed);
		setOpen(false);
		setNewCoupon(r.coupon);
	};

	return (
		<Modal onClose={dismiss} label={cfg.title} dark>
			<img
				src='/img/img-docs/logonegrorf.jpg'
				alt='RF Store'
				className='mx-auto h-14 w-14 rounded-xl'
			/>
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
					required
					className='w-full rounded-lg bg-white px-4 py-3 text-sm text-ink-900 placeholder:text-ink-400 focus:outline-none focus:ring-2 focus:ring-brand-400'
				/>
				<button
					type='submit'
					disabled={sending}
					className='w-full rounded-lg bg-brand-600 py-3 text-sm font-semibold text-white transition-colors hover:bg-brand-500 disabled:opacity-60'
				>
					{sending ? 'Generando tu código…' : 'Quiero mi descuento'}
				</button>
				{error && <p className='text-xs font-medium text-rose-300'>{error}</p>}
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
