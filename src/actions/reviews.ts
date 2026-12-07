import { supabase } from '../supabase/client';

/**
 * Reseñas de clientes.
 *
 * - Público (home): get_public_reviews -> sólo aprobadas.
 * - Página /resena/:token: edge review-submit (el cliente no está logueado; el
 *   token del mail es lo que lo identifica).
 * - Admin: tabla reviews directo (RLS is_admin) + edge review-request para la
 *   vista previa del mail y las corridas manuales.
 */

const SUPABASE_URL = import.meta.env.VITE_PROJECT_URL_SUPABASE;
const SUPABASE_ANON = import.meta.env.VITE_SUPABASE_API_KEY;

export type ReviewMediaType = 'image' | 'video';
export interface ReviewMedia {
	path: string;
	type: ReviewMediaType;
}

export const reviewMediaUrl = (path: string) =>
	`${SUPABASE_URL}/storage/v1/object/public/reviews/${path}`;

/* ------------------------------------------------------------------ */
/* Home                                                                */
/* ------------------------------------------------------------------ */

export interface PublicReview {
	id: string;
	rating: number;
	comment: string | null;
	author_name: string;
	media: ReviewMedia[];
	product_name: string | null;
	product_slug: string | null;
	featured: boolean;
	created_at: string;
}

/** Sin `limit` usa reviews_config.home_limit (lo decide el servidor). */
export const getPublicReviews = async (limit?: number): Promise<PublicReview[]> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase as any).rpc('get_public_reviews', { p_limit: limit ?? null });
	if (error) throw new Error(error.message);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return ((data ?? []) as any[]).map(r => ({
		...r,
		rating: Number(r.rating) || 0,
		media: Array.isArray(r.media) ? r.media : [],
	}));
};

/* ------------------------------------------------------------------ */
/* Página pública de reseña (token)                                    */
/* ------------------------------------------------------------------ */

async function callReviewSubmit<T>(body: unknown): Promise<T> {
	const res = await fetch(`${SUPABASE_URL}/functions/v1/review-submit`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			apikey: SUPABASE_ANON,
			Authorization: `Bearer ${SUPABASE_ANON}`,
		},
		body: JSON.stringify(body),
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.ok === false) {
		throw new Error(json?.error || `Error ${res.status}`);
	}
	return json as T;
}

export type ReviewTokenState = 'open' | 'used' | 'expired' | 'invalid';

export interface ReviewTokenInfo {
	state: ReviewTokenState;
	first_name?: string;
	products?: { id: string; name: string; image: string | null }[];
	/** % de descuento que recibe al enviarla (sólo si es su primera reseña). */
	reward_percent?: number | null;
}

export const getReviewTokenInfo = (token: string) =>
	callReviewSubmit<ReviewTokenInfo>({ action: 'get', token });

interface SignedUpload {
	path: string;
	token: string;
	signed_url: string;
	kind: ReviewMediaType;
}

export const requestReviewUploadUrls = async (
	token: string,
	files: { type: string; size: number }[]
) => {
	const r = await callReviewSubmit<{ uploads: SignedUpload[] }>({
		action: 'upload_urls',
		token,
		files,
	});
	return r.uploads;
};

/**
 * Sube un archivo a la URL firmada con XHR (fetch no informa progreso).
 * Mismo formato que storage.uploadToSignedUrl de supabase-js.
 */
export const uploadToSignedUrl = (
	signedUrl: string,
	file: File,
	onProgress: (pct: number) => void
) =>
	new Promise<void>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		const url = signedUrl.startsWith('http') ? signedUrl : `${SUPABASE_URL}/storage/v1${signedUrl}`;
		xhr.open('PUT', url);
		xhr.setRequestHeader('x-upsert', 'false');
		xhr.upload.onprogress = e => {
			if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
		};
		xhr.onload = () => {
			if (xhr.status >= 200 && xhr.status < 300) {
				onProgress(100);
				resolve();
			} else {
				reject(new Error('No se pudo subir el archivo. Probá de nuevo.'));
			}
		};
		xhr.onerror = () => reject(new Error('Se cortó la conexión subiendo el archivo.'));
		const fd = new FormData();
		fd.append('cacheControl', '31536000');
		fd.append('', file);
		xhr.send(fd);
	});

export const submitReview = (input: {
	token: string;
	rating: number;
	comment: string;
	product_id: string | null;
	media: ReviewMedia[];
}) =>
	callReviewSubmit<{ ok: true; coupon: { code: string; percent: number; expires_at: string } | null }>({
		action: 'submit',
		...input,
	});

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

export type ReviewStatus = 'pending' | 'approved' | 'rejected';

export interface AdminReview {
	id: string;
	order_id: number;
	customer_id: string | null;
	product_id: string | null;
	rating: number;
	comment: string | null;
	author_name: string;
	media: ReviewMedia[];
	status: ReviewStatus;
	featured: boolean;
	position: number | null;
	created_at: string;
	moderated_at: string | null;
	product?: { name: string; slug: string } | null;
	customer?: { full_name: string | null; email: string | null } | null;
}

export const getAdminReviews = async (status: ReviewStatus | 'all'): Promise<AdminReview[]> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	let q = (supabase as any)
		.from('reviews')
		.select('*, product:products(name, slug), customer:customers(full_name, email)')
		.order('created_at', { ascending: false })
		.limit(500);
	if (status !== 'all') q = q.eq('status', status);
	const { data, error } = await q;
	if (error) throw new Error(error.message);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return ((data ?? []) as any[]).map(r => ({
		...r,
		rating: Number(r.rating) || 0,
		media: Array.isArray(r.media) ? r.media : [],
	}));
};

export const updateReview = async (
	id: string,
	patch: Partial<Pick<AdminReview, 'status' | 'featured' | 'position' | 'author_name' | 'comment'>>
) => {
	const {
		data: { user },
	} = await supabase.auth.getUser();
	const extra = patch.status ? { moderated_at: new Date().toISOString(), moderated_by: user?.id ?? null } : {};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { error } = await (supabase as any)
		.from('reviews')
		.update({ ...patch, ...extra })
		.eq('id', id);
	if (error) throw new Error(error.message);
};

export const deleteReview = async (review: Pick<AdminReview, 'id' | 'media'>) => {
	const paths = review.media.map(m => m.path).filter(Boolean);
	if (paths.length > 0) {
		// Si falla el borrado de archivos igual se borra la reseña: lo importante
		// es que deje de existir; un archivo huérfano no se muestra en ningún lado.
		await supabase.storage.from('reviews').remove(paths);
	}
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { error } = await (supabase as any).from('reviews').delete().eq('id', review.id);
	if (error) throw new Error(error.message);
};

export interface ReviewRequestStats {
	sent: number;
	opened: number;
	submitted: number;
	failed: number;
}

export const getReviewRequestStats = async (): Promise<ReviewRequestStats> => {
	const count = async (apply: (q: unknown) => unknown) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const base = (supabase as any).from('review_requests').select('id', { count: 'exact', head: true });
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const { count: c, error } = await (apply(base) as any);
		if (error) throw new Error(error.message);
		return Number(c) || 0;
	};
	/* eslint-disable @typescript-eslint/no-explicit-any */
	const [sent, opened, submitted, failed] = await Promise.all([
		count((q: any) => q.eq('status', 'sent')),
		count((q: any) => q.eq('status', 'sent').not('opened_at', 'is', null)),
		count((q: any) => q.not('submitted_at', 'is', null)),
		count((q: any) => q.eq('status', 'failed')),
	]);
	/* eslint-enable @typescript-eslint/no-explicit-any */
	return { sent, opened, submitted, failed };
};

/** Edge review-request con la sesión del admin (vista previa / prueba en seco / correr ya). */
export const invokeReviewRequest = async <T = Record<string, unknown>>(body: {
	preview?: boolean;
	to?: string;
	dry_run?: boolean;
	force?: boolean;
	/** Pedir la reseña de esta compra ya (admin). */
	order_id?: number;
	/** Reenviar si ya se había mandado (mismo link). */
	resend?: boolean;
}): Promise<T> => {
	const {
		data: { session },
	} = await supabase.auth.getSession();
	if (!session?.access_token) throw new Error('Tenés que estar logueado como admin');
	const res = await fetch(`${SUPABASE_URL}/functions/v1/review-request`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			apikey: SUPABASE_ANON,
			Authorization: `Bearer ${session.access_token}`,
		},
		body: JSON.stringify(body),
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.ok === false) throw new Error(json?.error || `Error ${res.status}`);
	return json as T;
};

export interface ReviewsConfig {
	enabled: boolean;
	days_after: number;
	start_from: string | null;
	max_age_days: number;
	max_per_run: number;
	min_rating_home: number;
	home_limit: number;
	dedupe_days: number;
	exclude_emails: string[];
	/** Cupón por la PRIMERA reseña, que se emite al enviarla. */
	reward_enabled: boolean;
	reward_percent: number;
	reward_valid_days: number;
}

export const REVIEWS_CONFIG_DEFAULTS: ReviewsConfig = {
	enabled: false,
	days_after: 10,
	start_from: null,
	max_age_days: 60,
	max_per_run: 50,
	min_rating_home: 4,
	home_limit: 12,
	dedupe_days: 30,
	exclude_emails: [],
	reward_enabled: true,
	reward_percent: 5,
	reward_valid_days: 30,
};

/** Cupón que le quedó al cliente por su primera reseña (si sigue vigente y sin usar). */
export const getMyReviewCoupon = async (): Promise<{ code: string; percent: number; expires_at: string | null } | null> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase.rpc as any)('get_my_review_coupon');
	if (error || !data) return null;
	return { code: data.code, percent: Number(data.percent) || 0, expires_at: data.expires_at ?? null };
};
