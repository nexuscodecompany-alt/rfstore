import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ImSpinner2 } from 'react-icons/im';
import {
	HiOutlineExclamationTriangle,
	HiOutlineCheckCircle,
	HiOutlinePhoto,
	HiOutlineVideoCamera,
	HiXMark,
	HiStar,
} from 'react-icons/hi2';
import {
	getReviewTokenInfo,
	requestReviewUploadUrls,
	uploadToSignedUrl,
	submitReview,
	type ReviewMedia,
} from '../actions/reviews';

/**
 * /resena/:token — destino del mail "¿Qué tal tu …?".
 *
 * El cliente NO está logueado: el token del mail lo identifica y la edge
 * review-submit lo valida. La reseña queda pendiente hasta que el admin la
 * aprueba; recién ahí aparece en la home.
 */

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
const MAX_IMAGE_MB = 8;
const MAX_VIDEO_MB = 50;
const MAX_IMAGES = 5;
const MAX_COMMENT = 2000;

const ETIQUETAS = ['', 'Malo', 'Regular', 'Bueno', 'Muy bueno', 'Excelente'];

interface Archivo {
	id: string;
	file: File;
	kind: 'image' | 'video';
	preview: string;
	progress: number;
	/** Ruta en el bucket una vez subido (para no volver a subirlo si se reintenta). */
	path?: string;
}

export const ReviewPage = () => {
	const { token = '' } = useParams<{ token: string }>();

	const { data: info, isLoading, isError, error } = useQuery({
		queryKey: ['review-token', token],
		queryFn: () => getReviewTokenInfo(token),
		retry: 1,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
	});

	const [rating, setRating] = useState(0);
	const [hover, setHover] = useState(0);
	const [comment, setComment] = useState('');
	const [productId, setProductId] = useState<string | null>(null);
	const [archivos, setArchivos] = useState<Archivo[]>([]);
	const [premio, setPremio] = useState<{ code: string; percent: number; expires_at: string } | null>(null);
	const [enviando, setEnviando] = useState(false);
	const [paso, setPaso] = useState('');
	const [errorForm, setErrorForm] = useState('');
	const [listo, setListo] = useState(false);

	const fotosRef = useRef<HTMLInputElement>(null);
	const videoRef = useRef<HTMLInputElement>(null);

	// Liberar las vistas previas al salir.
	const archivosRef = useRef(archivos);
	archivosRef.current = archivos;
	useEffect(() => () => archivosRef.current.forEach(a => URL.revokeObjectURL(a.preview)), []);

	const productos = useMemo(() => info?.products ?? [], [info]);
	const hayVideo = archivos.some(a => a.kind === 'video');
	const hayFotos = archivos.some(a => a.kind === 'image');

	const agregar = (files: FileList | null, kind: 'image' | 'video') => {
		setErrorForm('');
		if (!files || files.length === 0) return;
		const nuevos: Archivo[] = [];
		for (const file of Array.from(files)) {
			const tipos = kind === 'image' ? IMAGE_TYPES : VIDEO_TYPES;
			if (!tipos.includes(file.type)) {
				setErrorForm(
					kind === 'image'
						? 'Las fotos tienen que ser JPG, PNG o WEBP.'
						: 'El video tiene que ser MP4, MOV o WEBM.'
				);
				continue;
			}
			const maxMb = kind === 'image' ? MAX_IMAGE_MB : MAX_VIDEO_MB;
			if (file.size > maxMb * 1024 * 1024) {
				setErrorForm(
					kind === 'image'
						? `Cada foto puede pesar hasta ${MAX_IMAGE_MB} MB.`
						: `El video puede pesar hasta ${MAX_VIDEO_MB} MB. Probá con uno más corto.`
				);
				continue;
			}
			nuevos.push({
				id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
				file,
				kind,
				preview: URL.createObjectURL(file),
				progress: 0,
			});
		}
		setArchivos(prev => {
			if (kind === 'video') {
				prev.forEach(a => URL.revokeObjectURL(a.preview));
				return nuevos.slice(0, 1);
			}
			const fotos = [...prev.filter(a => a.kind === 'image'), ...nuevos];
			if (fotos.length > MAX_IMAGES) {
				setErrorForm(`Podés subir hasta ${MAX_IMAGES} fotos.`);
				fotos.slice(MAX_IMAGES).forEach(a => URL.revokeObjectURL(a.preview));
			}
			return fotos.slice(0, MAX_IMAGES);
		});
	};

	const quitar = (id: string) =>
		setArchivos(prev => {
			const a = prev.find(x => x.id === id);
			if (a) URL.revokeObjectURL(a.preview);
			return prev.filter(x => x.id !== id);
		});

	const enviar = async () => {
		setErrorForm('');
		if (rating < 1) {
			setErrorForm('Elegí cuántas estrellas le das.');
			return;
		}
		setEnviando(true);
		try {
			// 1) Subir lo que falte (con URL firmada que emite el servidor).
			const subidas = new Map<string, string>();
			const pendientes = archivos.filter(a => !a.path);
			if (pendientes.length > 0) {
				setPaso('Preparando la subida…');
				const urls = await requestReviewUploadUrls(
					token,
					pendientes.map(a => ({ type: a.file.type, size: a.file.size }))
				);
				for (let i = 0; i < pendientes.length; i++) {
					const a = pendientes[i];
					const u = urls[i];
					setPaso(
						pendientes.length > 1
							? `Subiendo archivo ${i + 1} de ${pendientes.length}…`
							: a.kind === 'video'
							? 'Subiendo el video…'
							: 'Subiendo la foto…'
					);
					await uploadToSignedUrl(u.signed_url, a.file, pct =>
						setArchivos(prev => prev.map(x => (x.id === a.id ? { ...x, progress: pct } : x)))
					);
					subidas.set(a.id, u.path);
					setArchivos(prev => prev.map(x => (x.id === a.id ? { ...x, path: u.path, progress: 100 } : x)));
				}
			}

			// 2) La reseña.
			setPaso('Enviando tu reseña…');
			const media: ReviewMedia[] = archivos
				.map(a => ({ path: a.path ?? subidas.get(a.id) ?? '', type: a.kind }))
				.filter(m => m.path);
			const res = await submitReview({
				token,
				rating,
				comment: comment.trim(),
				product_id: productId,
				media,
			});
			setPremio(res?.coupon ?? null);
			setListo(true);
			window.scrollTo({ top: 0, behavior: 'smooth' });
		} catch (e) {
			setErrorForm((e as Error).message);
		} finally {
			setEnviando(false);
			setPaso('');
		}
	};

	/* ---------------------------------------------------------- estados */

	if (isLoading) {
		return (
			<div className='flex min-h-[60vh] items-center justify-center'>
				<ImSpinner2 className='animate-spin text-ink-400' size={28} />
			</div>
		);
	}

	if (isError || !info || info.state !== 'open' || listo) {
		const gracias = listo || info?.state === 'used';
		const titulo = listo
			? '¡Gracias por tu reseña!'
			: info?.state === 'used'
			? 'Ya recibimos tu reseña'
			: info?.state === 'expired'
			? 'Este enlace venció'
			: 'El enlace no es válido';
		const texto = listo
			? 'La vamos a revisar y en unos días va a aparecer en la web. Nos ayuda muchísimo.'
			: info?.state === 'used'
			? 'Ya dejaste tu opinión sobre esta compra. ¡Gracias!'
			: info?.state === 'expired'
			? 'Si igual querés contarnos cómo te fue, escribinos y te ayudamos.'
			: isError
			? (error as Error)?.message || 'No pudimos cargar la página. Probá de nuevo en un rato.'
			: 'Revisá que hayas abierto el enlace completo del mail.';
		return (
			<div className='mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 px-4 py-16 text-center'>
				{gracias ? (
					<HiOutlineCheckCircle className='text-emerald-500' size={52} />
				) : (
					<HiOutlineExclamationTriangle className='text-amber-500' size={48} />
				)}
				<h1 className='text-2xl font-bold text-ink-900'>{titulo}</h1>
				<p className='text-sm text-ink-500'>{texto}</p>
				{listo && premio && (
					<div className='w-full rounded-2xl border-2 border-dashed border-ink-900 p-5'>
						<p className='text-sm font-semibold text-ink-900'>Tu regalo: {premio.percent}% OFF en tu próxima compra</p>
						<p className='mt-2 font-mono text-2xl font-bold tracking-wider text-ink-900'>{premio.code}</p>
						<button
							type='button'
							onClick={() => navigator.clipboard?.writeText(premio.code)}
							className='mt-2 text-xs font-semibold underline'
						>
							Copiar código
						</button>
						<p className='mt-2 text-xs text-ink-500'>
							Vale hasta el {new Date(premio.expires_at).toLocaleDateString('es-UY', { day: 'numeric', month: 'long' })}, una sola
							vez y con tu cuenta. No acumulable. También te lo mandamos por mail.
						</p>
					</div>
				)}
				<Link
					to='/tienda'
					className='mt-2 rounded-full bg-black px-7 py-3.5 text-xs font-semibold uppercase tracking-widest text-white'
				>
					Ir a la tienda
				</Link>
			</div>
		);
	}

	/* ---------------------------------------------------------- formulario */

	const activo = hover || rating;

	return (
		<div className='mx-auto w-full max-w-xl px-4 py-8 sm:py-12'>
			<h1 className='text-2xl font-bold text-ink-900 sm:text-3xl'>
				{info.first_name ? `${info.first_name}, ¿qué tal tu compra?` : '¿Qué tal tu compra?'}
			</h1>
			<p className='mt-1 text-sm text-ink-500'>
				Tu opinión ayuda a otros clientes a elegir. Te lleva un minuto.
			</p>
			{info.reward_percent ? (
				<p className='mt-3 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900'>
					🎁 Al enviarla te regalamos un <b>{info.reward_percent}% de descuento</b> para tu próxima compra.
				</p>
			) : null}

			{/* Productos de la orden */}
			{productos.length > 0 && (
				<div className='mt-6'>
					{productos.length > 1 && (
						<p className='mb-2 text-[13px] font-semibold text-ink-700'>
							¿Sobre qué producto querés opinar? <span className='font-normal text-ink-400'>(opcional)</span>
						</p>
					)}
					<div className='space-y-2'>
						{productos.map(p => {
							const elegido = productos.length === 1 || productId === p.id;
							return (
								<button
									key={p.id}
									type='button'
									disabled={productos.length === 1}
									onClick={() => setProductId(id => (id === p.id ? null : p.id))}
									className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors ${
										elegido && productos.length > 1
											? 'border-brand-500 bg-brand-50'
											: 'border-ink-200 bg-white'
									}`}
								>
									{p.image ? (
										<img
											src={p.image}
											alt=''
											className='h-14 w-14 shrink-0 rounded-lg bg-white object-contain'
										/>
									) : (
										<div className='h-14 w-14 shrink-0 rounded-lg bg-ink-100' />
									)}
									<span className='line-clamp-2 text-sm font-medium text-ink-800'>{p.name}</span>
								</button>
							);
						})}
					</div>
				</div>
			)}

			{/* Estrellas */}
			<div className='mt-8'>
				<p className='text-[13px] font-semibold text-ink-700'>Tu calificación</p>
				<div className='mt-2 flex items-center gap-1' onMouseLeave={() => setHover(0)}>
					{[1, 2, 3, 4, 5].map(n => (
						<button
							key={n}
							type='button'
							aria-label={`${n} estrella${n > 1 ? 's' : ''}`}
							onClick={() => setRating(n)}
							onMouseEnter={() => setHover(n)}
							className='p-1'
						>
							<HiStar
								size={40}
								className={n <= activo ? 'text-amber-400' : 'text-ink-200'}
							/>
						</button>
					))}
				</div>
				<p className='mt-1 h-5 text-sm font-medium text-ink-600'>{ETIQUETAS[activo]}</p>
			</div>

			{/* Comentario */}
			<div className='mt-6'>
				<label htmlFor='review-comment' className='text-[13px] font-semibold text-ink-700'>
					Contanos tu experiencia <span className='font-normal text-ink-400'>(opcional)</span>
				</label>
				<textarea
					id='review-comment'
					rows={5}
					maxLength={MAX_COMMENT}
					value={comment}
					onChange={e => setComment(e.target.value)}
					placeholder='¿Qué te pareció el producto? ¿Cómo fue la entrega?'
					className='mt-2 w-full rounded-xl border border-ink-200 p-3 text-base outline-none focus:border-ink-400'
				/>
				<p className='text-right text-[11px] text-ink-400'>
					{comment.length}/{MAX_COMMENT}
				</p>
			</div>

			{/* Fotos o video */}
			<div className='mt-4'>
				<p className='text-[13px] font-semibold text-ink-700'>
					Fotos o un video <span className='font-normal text-ink-400'>(opcional)</span>
				</p>
				<p className='text-[12px] text-ink-500'>
					Hasta {MAX_IMAGES} fotos ({MAX_IMAGE_MB} MB c/u) o un video corto (hasta {MAX_VIDEO_MB} MB).
				</p>

				<div className='mt-3 flex flex-wrap gap-2'>
					<button
						type='button'
						disabled={enviando || hayVideo || archivos.length >= MAX_IMAGES}
						onClick={() => fotosRef.current?.click()}
						className='flex items-center gap-2 rounded-full border border-ink-300 px-4 py-2.5 text-sm font-medium text-ink-800 disabled:opacity-40'
					>
						<HiOutlinePhoto size={18} /> Agregar fotos
					</button>
					<button
						type='button'
						disabled={enviando || hayFotos}
						onClick={() => videoRef.current?.click()}
						className='flex items-center gap-2 rounded-full border border-ink-300 px-4 py-2.5 text-sm font-medium text-ink-800 disabled:opacity-40'
					>
						<HiOutlineVideoCamera size={18} /> {hayVideo ? 'Cambiar video' : 'Agregar video'}
					</button>
					{/* accept con tipos explícitos (no image/*): así iOS convierte las
					    fotos HEIC a JPG al elegirlas. */}
					<input
						ref={fotosRef}
						type='file'
						multiple
						accept={IMAGE_TYPES.join(',')}
						className='hidden'
						onChange={e => {
							agregar(e.target.files, 'image');
							e.target.value = '';
						}}
					/>
					<input
						ref={videoRef}
						type='file'
						accept={VIDEO_TYPES.join(',')}
						className='hidden'
						onChange={e => {
							agregar(e.target.files, 'video');
							e.target.value = '';
						}}
					/>
				</div>

				{archivos.length > 0 && (
					<div className='mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5'>
						{archivos.map(a => (
							<div key={a.id} className='relative aspect-square overflow-hidden rounded-lg bg-ink-100'>
								{a.kind === 'image' ? (
									<img src={a.preview} alt='' className='h-full w-full object-cover' />
								) : (
									<video src={a.preview} muted playsInline className='h-full w-full object-cover' />
								)}
								{a.kind === 'video' && (
									<HiOutlineVideoCamera className='absolute left-1.5 top-1.5 text-white drop-shadow' size={18} />
								)}
								{!enviando && (
									<button
										type='button'
										aria-label='Quitar'
										onClick={() => quitar(a.id)}
										className='absolute right-1 top-1 rounded-full bg-black/60 p-1 text-white'
									>
										<HiXMark size={14} />
									</button>
								)}
								{(enviando || a.path) && (
									<div className='absolute inset-x-0 bottom-0 h-1.5 bg-black/20'>
										<div
											className='h-full bg-emerald-500 transition-[width]'
											style={{ width: `${a.path ? 100 : a.progress}%` }}
										/>
									</div>
								)}
							</div>
						))}
					</div>
				)}
			</div>

			{errorForm && (
				<p className='mt-5 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700'>{errorForm}</p>
			)}

			<button
				type='button'
				onClick={enviar}
				disabled={enviando}
				className='mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-black px-7 py-4 text-sm font-semibold uppercase tracking-widest text-white disabled:opacity-60'
			>
				{enviando && <ImSpinner2 className='animate-spin' size={16} />}
				{enviando ? paso || 'Enviando…' : 'Enviar reseña'}
			</button>
			<p className='mt-3 text-center text-[11px] text-ink-400'>
				Publicamos tu nombre y la inicial del apellido. Revisamos cada reseña antes de mostrarla.
			</p>
		</div>
	);
};
