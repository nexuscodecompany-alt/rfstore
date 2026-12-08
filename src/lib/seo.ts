import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * SEO en la SPA (lo que ve Google al renderizar con JavaScript).
 *
 * - `useRouteSeo()` (en RootLayout): título, descripción y canonical por ruta.
 *   La canonical es SIEMPRE el dominio público + la ruta sin parámetros: los
 *   filtros de la tienda (?q=, ?page=, ?sort=…) no generan páginas "nuevas".
 * - `useSeo()` (en la ficha de producto / artículo): pisa título y descripción
 *   con los datos reales cuando cargan.
 *
 * Los bots que no ejecutan JavaScript (redes, IAs) reciben HTML ya armado
 * desde api/og.ts (ver vercel.json).
 */

const ORIGIN = 'https://www.rfstore.uy';
const BRAND = 'RF Store';
export const DEFAULT_DESCRIPTION =
	'Tienda de tecnología en Uruguay: celulares, notebooks, smartwatches, tablets, PC, gaming, audio e impresión 3D. Garantía oficial, envíos a todo el país y hasta 18 cuotas.';

const PRIVATE = /^\/(dashboard|checkout|account|carrito|resena|baja|login|registro|recuperar-contrasena)(\/|$)/;

const ROUTES: Record<string, { title: string; description?: string }> = {
	'/': { title: `${BRAND} | Tecnología en Uruguay — celulares, notebooks y más` },
	'/tienda': {
		title: `Tienda | ${BRAND} Uruguay`,
		description:
			'Catálogo de RF Store: celulares, notebooks, smartwatches, tablets, PC, gaming, audio e impresión 3D con stock real y envío a todo Uruguay.',
	},
	'/empresas': {
		title: `Empresas | Equipá tu empresa con ${BRAND}`,
		description:
			'Notebooks, PCs, monitores y accesorios para empresas en Uruguay. Cotización a medida, precios preferenciales, renovación tecnológica y gestión de garantías.',
	},
	'/nosotros': { title: `Nosotros | ${BRAND}` },
	'/blog': { title: `Blog | ${BRAND}`, description: 'Novedades, guías y consejos de tecnología de RF Store.' },
	'/login': { title: `Ingresar | ${BRAND}` },
	'/registro': { title: `Crear cuenta | ${BRAND}` },
	'/checkout': { title: `Finalizar compra | ${BRAND}` },
};

const ensureTag = (selector: string, create: () => HTMLElement): HTMLElement => {
	let el = document.head.querySelector<HTMLElement>(selector);
	if (!el) {
		el = create();
		document.head.appendChild(el);
	}
	return el;
};

const setMeta = (attr: 'name' | 'property', key: string, content: string) => {
	const el = ensureTag(`meta[${attr}="${key}"]`, () => {
		const m = document.createElement('meta');
		m.setAttribute(attr, key);
		return m;
	});
	el.setAttribute('content', content);
};

const apply = (p: { title: string; description: string; canonical?: string; robots?: string; image?: string }) => {
	document.title = p.title;
	setMeta('name', 'description', p.description);
	setMeta('property', 'og:title', p.title);
	setMeta('property', 'og:description', p.description);
	if (p.image) setMeta('property', 'og:image', p.image);
	setMeta('name', 'robots', p.robots ?? 'index, follow, max-image-preview:large');
	if (p.canonical) {
		setMeta('property', 'og:url', p.canonical);
		const link = ensureTag('link[rel="canonical"]', () => {
			const l = document.createElement('link');
			l.setAttribute('rel', 'canonical');
			return l;
		});
		link.setAttribute('href', p.canonical);
	}
};

/** Defaults por ruta. Va UNA vez, en el layout público. */
export const useRouteSeo = () => {
	const { pathname } = useLocation();
	useEffect(() => {
		const path = pathname.replace(/\/+$/, '') || '/';
		const r = ROUTES[path];
		const isPrivate = PRIVATE.test(path);
		const canonical = `${ORIGIN}${path === '/' ? '/' : path}`;
		// Ficha de producto / artículo: título y descripción los pone la página
		// (useSeo). Los efectos del hijo corren ANTES que los del layout, así
		// que acá no los pisamos: sólo canonical.
		if (/^\/(producto|blog)\/[^/]+$/.test(path)) {
			const link = ensureTag('link[rel="canonical"]', () => {
				const l = document.createElement('link');
				l.setAttribute('rel', 'canonical');
				return l;
			});
			link.setAttribute('href', canonical);
			setMeta('property', 'og:url', canonical);
			setMeta('name', 'robots', 'index, follow, max-image-preview:large');
			return;
		}
		apply({
			title: r?.title ?? BRAND,
			description: r?.description ?? DEFAULT_DESCRIPTION,
			canonical,
			robots: isPrivate ? 'noindex, nofollow' : undefined,
		});
	}, [pathname]);
};

/** Título y descripción reales de una página con datos (producto, artículo). */
export const useSeo = (p: { title?: string | null; description?: string | null; image?: string | null } | null) => {
	const title = p?.title ?? null;
	const description = p?.description ?? null;
	const image = p?.image ?? null;
	useEffect(() => {
		if (!title) return;
		const clean = (description ?? '').replace(/\s+/g, ' ').trim();
		apply({
			title: `${title} | ${BRAND} Uruguay`,
			description: clean ? (clean.length > 160 ? clean.slice(0, 159).trimEnd() + '…' : clean) : DEFAULT_DESCRIPTION,
			image: image ?? undefined,
		});
	}, [title, description, image]);
};
