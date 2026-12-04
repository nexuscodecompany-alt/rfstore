import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { HiStar, HiXMark, HiPlay } from 'react-icons/hi2';
import {
	getPublicReviews,
	reviewMediaUrl,
	type PublicReview,
	type ReviewMedia,
} from '../../actions/reviews';

/**
 * "Lo que dicen nuestros clientes" — reseñas APROBADAS por el admin.
 * Si no hay ninguna, la sección no se renderiza.
 */

const Stars = ({ value, size = 16 }: { value: number; size?: number }) => (
	<div className='flex items-center gap-0.5' aria-label={`${value} de 5 estrellas`}>
		{[1, 2, 3, 4, 5].map(n => (
			<HiStar key={n} size={size} className={n <= value ? 'text-amber-400' : 'text-ink-200'} />
		))}
	</div>
);

/** Monta el hijo recién cuando entra en pantalla (para no bajar videos de más). */
const useInView = <T extends Element>() => {
	const ref = useRef<T>(null);
	const [visible, setVisible] = useState(false);
	useEffect(() => {
		const el = ref.current;
		if (!el || visible) return;
		if (typeof IntersectionObserver === 'undefined') {
			setVisible(true);
			return;
		}
		const io = new IntersectionObserver(
			entries => {
				if (entries.some(e => e.isIntersecting)) {
					setVisible(true);
					io.disconnect();
				}
			},
			{ rootMargin: '200px' }
		);
		io.observe(el);
		return () => io.disconnect();
	}, [visible]);
	return { ref, visible };
};

const MediaThumb = ({ media, onOpen }: { media: ReviewMedia; onOpen: () => void }) => {
	const { ref, visible } = useInView<HTMLButtonElement>();
	const url = reviewMediaUrl(media.path);
	return (
		<button
			ref={ref}
			type='button'
			onClick={onOpen}
			aria-label={media.type === 'video' ? 'Ver video' : 'Ver foto'}
			className='relative h-20 w-20 shrink-0 overflow-hidden rounded-lg bg-ink-100'
		>
			{visible &&
				(media.type === 'image' ? (
					<img src={url} alt='' loading='lazy' className='h-full w-full object-cover' />
				) : (
					// #t=0.1 hace que el navegador muestre un cuadro como miniatura.
					<video
						src={`${url}#t=0.1`}
						preload='metadata'
						muted
						playsInline
						className='h-full w-full object-cover'
					/>
				))}
			{media.type === 'video' && (
				<span className='absolute inset-0 flex items-center justify-center bg-black/25'>
					<HiPlay className='text-white drop-shadow' size={26} />
				</span>
			)}
		</button>
	);
};

const Lightbox = ({ media, onClose }: { media: ReviewMedia; onClose: () => void }) => {
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
		window.addEventListener('keydown', onKey);
		const prev = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		return () => {
			window.removeEventListener('keydown', onKey);
			document.body.style.overflow = prev;
		};
	}, [onClose]);

	const url = reviewMediaUrl(media.path);
	return (
		<div
			role='dialog'
			aria-modal='true'
			className='fixed inset-0 z-[100] flex items-center justify-center bg-black/85 p-4'
			onClick={onClose}
		>
			<button
				type='button'
				aria-label='Cerrar'
				onClick={onClose}
				className='absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20'
			>
				<HiXMark size={24} />
			</button>
			<div onClick={e => e.stopPropagation()} className='max-h-full max-w-3xl'>
				{media.type === 'image' ? (
					<img src={url} alt='' className='max-h-[85vh] w-auto rounded-lg object-contain' />
				) : (
					<video src={url} controls autoPlay playsInline className='max-h-[85vh] w-auto rounded-lg' />
				)}
			</div>
		</div>
	);
};

const ReviewCard = ({ review, onOpen }: { review: PublicReview; onOpen: (m: ReviewMedia) => void }) => {
	const [expandido, setExpandido] = useState(false);
	const largo = (review.comment ?? '').length > 220;
	return (
		<article className='flex h-full w-[85vw] max-w-[340px] shrink-0 snap-start flex-col rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft sm:w-[320px]'>
			<Stars value={review.rating} />
			{review.comment && (
				<p
					className={`mt-3 whitespace-pre-line text-sm leading-relaxed text-ink-700 ${
						!expandido && largo ? 'line-clamp-5' : ''
					}`}
				>
					{review.comment}
				</p>
			)}
			{largo && (
				<button
					type='button'
					onClick={() => setExpandido(v => !v)}
					className='mt-1 self-start text-xs font-semibold text-ink-500 hover:text-ink-800'
				>
					{expandido ? 'Ver menos' : 'Leer más'}
				</button>
			)}
			{review.media.length > 0 && (
				<div className='mt-4 flex gap-2 overflow-x-auto'>
					{review.media.map(m => (
						<MediaThumb key={m.path} media={m} onOpen={() => onOpen(m)} />
					))}
				</div>
			)}
			<div className='mt-auto pt-4'>
				<p className='text-sm font-semibold text-ink-900'>{review.author_name}</p>
				{review.product_name &&
					(review.product_slug ? (
						<Link
							to={`/producto/${review.product_slug}`}
							className='line-clamp-1 text-xs text-ink-500 hover:text-ink-800 hover:underline'
						>
							Compró {review.product_name}
						</Link>
					) : (
						<p className='line-clamp-1 text-xs text-ink-500'>Compró {review.product_name}</p>
					))}
			</div>
		</article>
	);
};

export const CustomerReviews = () => {
	const { data: reviews = [] } = useQuery({
		queryKey: ['public-reviews'],
		queryFn: () => getPublicReviews(),
		staleTime: 10 * 60 * 1000,
	});
	const [abierto, setAbierto] = useState<ReviewMedia | null>(null);

	if (reviews.length === 0) return null;

	// Sin promedio a propósito: la home muestra una selección (aprobadas y con
	// mínimo de estrellas), así que un promedio de ESTAS sería engañoso.
	return (
		<section className='my-16'>
			<div className='mb-6'>
				<p className='text-xs font-bold uppercase tracking-[0.18em] text-brand-600'>Reseñas</p>
				<h2 className='text-2xl font-bold text-ink-900 sm:text-3xl'>Lo que dicen nuestros clientes</h2>
			</div>

			<div className='-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-4'>
				{reviews.map(r => (
					<ReviewCard key={r.id} review={r} onOpen={setAbierto} />
				))}
			</div>

			{abierto && <Lightbox media={abierto} onClose={() => setAbierto(null)} />}
		</section>
	);
};
