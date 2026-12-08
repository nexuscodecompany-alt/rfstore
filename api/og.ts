// Vercel API route: /api/og — versión en HTML plano para buscadores, IAs y redes.
//
// La tienda es una SPA (todo se dibuja con JavaScript). Los bots de las redes
// (WhatsApp, Facebook…) y la mayoría de los crawlers de IA (ChatGPT, Claude,
// Perplexity…) NO ejecutan JavaScript: sin esto ven una página en blanco.
// vercel.json manda acá SÓLO a esos bots (por user-agent); las personas
// reciben la SPA de siempre.
//
// Lo que se sirve es el MISMO contenido que ve una persona (nombre, precio,
// stock, descripción, imágenes), más datos estructurados schema.org (JSON-LD)
// para Google (rich results) y para que las IAs citen precio y disponibilidad.
//
// 08/12/2026: antes devolvía sólo meta tags + un link + un redirect por JS, y
// a Googlebot/bingbot también se lo mandaba acá: Google indexaba los productos
// como páginas vacías (y el redirect volvía a caer en esta misma ruta).
//
// Tipos: ?type=product&slug= | blog&slug= | home | tienda | empresas | nosotros
//        | blog-index | legal&slug=

export const config = { runtime: 'edge' };

const SUPABASE_URL =
	(globalThis as any).process?.env?.VITE_PROJECT_URL_SUPABASE ??
	(globalThis as any).process?.env?.SUPABASE_URL ??
	'https://bwjptocnkqedakdibosu.supabase.co';
const ANON_KEY =
	(globalThis as any).process?.env?.VITE_SUPABASE_API_KEY ??
	(globalThis as any).process?.env?.SUPABASE_ANON_KEY ??
	'';

const SITE_NAME = 'RF Store';
const PUBLIC_ORIGIN = 'https://www.rfstore.uy';
const PHONE = '+59898732327';
const LOGO = `${PUBLIC_ORIGIN}/img/img-docs/logoblancorf.jpg`;
const TAGLINE =
	'Tienda de tecnología en Uruguay: celulares, notebooks, smartwatches, tablets, PC, gaming, audio e impresión 3D. Garantía oficial, envíos a todo el país y hasta 18 cuotas.';

/* --------------------------------- helpers -------------------------------- */

const escapeHtml = (s: unknown) =>
	String(s ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');

const stripHtml = (html: string) =>
	String(html ?? '')
		.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
		.replace(/<[^>]*>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/\s+/g, ' ')
		.trim();

const clamp = (s: string, n = 160) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** JSON dentro de <script>: escapar "<" evita que un texto cierre el tag. */
const jsonLd = (data: unknown) =>
	`<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

const money = (n: number) =>
	`USD ${Number(n).toLocaleString('es-UY', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/**
 * Falla FUERTE (throw) si la base no responde: así el handler contesta 503 y
 * Google reintenta, en vez de un 404 que lo haría desindexar el producto.
 */
const rest = async (path: string): Promise<any[]> => {
	if (!ANON_KEY) throw new Error('sin key de Supabase');
	const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
		headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` },
	});
	if (!res.ok) throw new Error(`supabase ${res.status}`);
	const rows = await res.json();
	return Array.isArray(rows) ? rows : [];
};

interface FeedRow {
	id: string;
	title: string;
	description: string;
	slug: string;
	price: number | string;
	brand: string;
	product_type: string | null;
	stock: number;
	image_link: string;
	additional_images: string[] | null;
}

const ORG = {
	'@type': ['Organization', 'OnlineStore'],
	'@id': `${PUBLIC_ORIGIN}/#org`,
	name: SITE_NAME,
	url: PUBLIC_ORIGIN,
	logo: LOGO,
	description: TAGLINE,
	telephone: PHONE,
	areaServed: { '@type': 'Country', name: 'Uruguay' },
	address: { '@type': 'PostalAddress', addressCountry: 'UY', addressLocality: 'Montevideo' },
	contactPoint: {
		'@type': 'ContactPoint',
		telephone: PHONE,
		contactType: 'customer service',
		availableLanguage: ['es'],
		areaServed: 'UY',
	},
};

const NAV = `<nav><a href="${PUBLIC_ORIGIN}/">Inicio</a> · <a href="${PUBLIC_ORIGIN}/tienda">Tienda</a> · <a href="${PUBLIC_ORIGIN}/empresas">Empresas</a> · <a href="${PUBLIC_ORIGIN}/nosotros">Nosotros</a> · <a href="${PUBLIC_ORIGIN}/blog">Blog</a> · <a href="${PUBLIC_ORIGIN}/legal/envios">Envíos</a> · <a href="${PUBLIC_ORIGIN}/legal/preguntas-frecuentes">Preguntas frecuentes</a></nav>`;

const FOOTER = `<footer><p>${SITE_NAME} — ${escapeHtml(TAGLINE)}</p><p>WhatsApp: 098 732 327 · <a href="https://wa.me/59898732327">wa.me/59898732327</a></p></footer>`;

const page = (p: {
	title: string;
	description: string;
	url: string;
	image?: string;
	ogType?: string;
	body: string;
	ld?: unknown[];
}) => `<!DOCTYPE html>
<html lang="es-UY">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(p.title)}</title>
<meta name="description" content="${escapeHtml(p.description)}" />
<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />
<link rel="canonical" href="${escapeHtml(p.url)}" />
<meta property="og:site_name" content="${SITE_NAME}" />
<meta property="og:locale" content="es_UY" />
<meta property="og:type" content="${p.ogType ?? 'website'}" />
<meta property="og:title" content="${escapeHtml(p.title)}" />
<meta property="og:description" content="${escapeHtml(p.description)}" />
<meta property="og:url" content="${escapeHtml(p.url)}" />
${p.image ? `<meta property="og:image" content="${escapeHtml(p.image)}" />` : ''}
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escapeHtml(p.title)}" />
<meta name="twitter:description" content="${escapeHtml(p.description)}" />
${p.image ? `<meta name="twitter:image" content="${escapeHtml(p.image)}" />` : ''}
${(p.ld ?? []).map(jsonLd).join('\n')}
</head>
<body>
<header><a href="${PUBLIC_ORIGIN}/">${SITE_NAME}</a></header>
${NAV}
<main>
${p.body}
</main>
${FOOTER}
</body>
</html>`;

const breadcrumb = (items: { name: string; url: string }[]) => ({
	'@context': 'https://schema.org',
	'@type': 'BreadcrumbList',
	itemListElement: items.map((it, i) => ({
		'@type': 'ListItem',
		position: i + 1,
		name: it.name,
		item: it.url,
	})),
});

const productList = (rows: FeedRow[]) =>
	`<ul>${rows
		.map(
			r =>
				`<li><a href="${PUBLIC_ORIGIN}/producto/${encodeURIComponent(r.slug)}">${escapeHtml(r.title)}</a> — ${money(
					Number(r.price)
				)}${r.brand && r.brand !== SITE_NAME ? ` · ${escapeHtml(r.brand)}` : ''}${
					Number(r.stock) > 0 ? '' : ' · sin stock'
				}</li>`
		)
		.join('')}</ul>`;

const itemListLd = (rows: FeedRow[], name: string) => ({
	'@context': 'https://schema.org',
	'@type': 'ItemList',
	name,
	itemListElement: rows.map((r, i) => ({
		'@type': 'ListItem',
		position: i + 1,
		url: `${PUBLIC_ORIGIN}/producto/${encodeURIComponent(r.slug)}`,
		name: r.title,
	})),
});

/** Productos con stock para las páginas de listado (columnas mínimas). */
const listRows = (limit: number) =>
	rest(
		`products_feed?select=title,slug,price,brand,stock&stock=gt.0&order=price.desc&limit=${limit}`
	) as Promise<FeedRow[]>;

/* --------------------------------- páginas -------------------------------- */

const renderProduct = async (slug: string) => {
	const url = `${PUBLIC_ORIGIN}/producto/${encodeURIComponent(slug)}`;
	const [r] = (await rest(
		`products_feed?slug=eq.${encodeURIComponent(slug)}&select=*&limit=1`
	)) as FeedRow[];

	if (!r) {
		// No está en el catálogo visible (sin precio/imagen o inactivo): datos mínimos.
		const [p] = await rest(`products?slug=eq.${encodeURIComponent(slug)}&select=name,images&limit=1`);
		if (!p) return null;
		return page({
			title: `${p.name} | ${SITE_NAME}`,
			description: `${p.name} en ${SITE_NAME}. Consultanos disponibilidad por WhatsApp.`,
			url,
			image: Array.isArray(p.images) ? p.images[0] : undefined,
			ogType: 'product',
			body: `<h1>${escapeHtml(p.name)}</h1><p>Consultá disponibilidad por WhatsApp al 098 732 327.</p>`,
			ld: [{ '@context': 'https://schema.org', ...ORG }],
		});
	}

	const price = Number(r.price) || 0;
	const inStock = Number(r.stock) > 0;
	const images = [r.image_link, ...(r.additional_images ?? [])].filter(Boolean);
	const desc = (r.description || '').replace(/\s+/g, ' ').trim();
	const metaDesc = clamp(
		`${r.title} a ${money(price)} en ${SITE_NAME}. ${inStock ? 'En stock' : 'Sin stock'}, garantía oficial, envío a todo Uruguay y hasta 18 cuotas. ${desc}`,
		160
	);
	const cats = (r.product_type ?? '').split(' > ').filter(Boolean);
	const in30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);

	const productLd = {
		'@context': 'https://schema.org',
		'@type': 'Product',
		'@id': `${url}#product`,
		name: r.title,
		url,
		image: images.slice(0, 6),
		description: clamp(desc || r.title, 5000),
		sku: r.id,
		brand: { '@type': 'Brand', name: r.brand || SITE_NAME },
		category: r.product_type ?? undefined,
		offers: {
			'@type': 'Offer',
			url,
			price: price.toFixed(2),
			priceCurrency: 'USD',
			priceValidUntil: in30,
			availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
			itemCondition: 'https://schema.org/NewCondition',
			seller: { '@id': `${PUBLIC_ORIGIN}/#org` },
			shippingDetails: {
				'@type': 'OfferShippingDetails',
				shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'UY' },
			},
		},
	};

	const body = `
<nav aria-label="breadcrumb"><a href="${PUBLIC_ORIGIN}/">Inicio</a> › <a href="${PUBLIC_ORIGIN}/tienda">Tienda</a>${cats
		.map(c => ` › ${escapeHtml(c)}`)
		.join('')} › ${escapeHtml(r.title)}</nav>
<article>
<h1>${escapeHtml(r.title)}</h1>
${images.length ? `<img src="${escapeHtml(images[0])}" alt="${escapeHtml(r.title)}" width="600" height="600" />` : ''}
<p><strong>Precio: ${money(price)}</strong></p>
<p>Disponibilidad: ${inStock ? 'En stock' : 'Sin stock'}${r.brand ? ` · Marca: ${escapeHtml(r.brand)}` : ''}${
		r.product_type ? ` · Categoría: ${escapeHtml(r.product_type)}` : ''
	}</p>
<ul>
<li>Garantía oficial.</li>
<li>Envíos a todo Uruguay (Montevideo y Canelones con envío propio; resto del país por agencia).</li>
<li>Pagás con Mercado Pago, tarjeta (hasta 18 cuotas con Santander), transferencia o depósito.</li>
</ul>
<h2>Descripción</h2>
<p>${escapeHtml(desc || r.title)}</p>
${images
	.slice(1, 6)
	.map(src => `<img src="${escapeHtml(src)}" alt="${escapeHtml(r.title)}" loading="lazy" />`)
	.join('')}
<p><a href="${url}">Comprar ${escapeHtml(r.title)} en ${SITE_NAME}</a></p>
</article>`;

	return page({
		title: `${r.title} | ${SITE_NAME} Uruguay`,
		description: metaDesc,
		url,
		image: images[0],
		ogType: 'product',
		body,
		ld: [
			productLd,
			breadcrumb([
				{ name: 'Inicio', url: `${PUBLIC_ORIGIN}/` },
				{ name: 'Tienda', url: `${PUBLIC_ORIGIN}/tienda` },
				{ name: r.title, url },
			]),
		],
	});
};

const renderBlogPost = async (slug: string) => {
	const [post] = await rest(
		`posts?slug=eq.${encodeURIComponent(slug)}&status=eq.published&select=title,cover_image_url,content,created_at,updated_at&limit=1`
	);
	if (!post) return null;
	const url = `${PUBLIC_ORIGIN}/blog/${encodeURIComponent(slug)}`;
	const text = stripHtml(post.content ?? '');
	return page({
		title: `${post.title} | Blog ${SITE_NAME}`,
		description: clamp(text) || `Leé "${post.title}" en el blog de ${SITE_NAME}.`,
		url,
		image: post.cover_image_url || LOGO,
		ogType: 'article',
		body: `<article><h1>${escapeHtml(post.title)}</h1><p>${escapeHtml(text)}</p></article>`,
		ld: [
			{
				'@context': 'https://schema.org',
				'@type': 'BlogPosting',
				headline: post.title,
				image: post.cover_image_url || LOGO,
				datePublished: post.created_at,
				dateModified: post.updated_at || post.created_at,
				mainEntityOfPage: url,
				author: { '@id': `${PUBLIC_ORIGIN}/#org` },
				publisher: { '@id': `${PUBLIC_ORIGIN}/#org` },
			},
			{ '@context': 'https://schema.org', ...ORG },
		],
	});
};

const renderHome = async () => {
	const rows = await listRows(60);
	return page({
		title: `${SITE_NAME} | Tecnología en Uruguay — celulares, notebooks y más`,
		description: clamp(TAGLINE),
		url: `${PUBLIC_ORIGIN}/`,
		image: LOGO,
		body: `<h1>${SITE_NAME}: tienda de tecnología en Uruguay</h1>
<p>${escapeHtml(TAGLINE)}</p>
<h2>Por qué comprar en ${SITE_NAME}</h2>
<ul>
<li>Stock real y precios actualizados.</li>
<li>Garantía oficial en todos los productos.</li>
<li>Envío en Montevideo y Canelones; al resto del país por agencia.</li>
<li>Mercado Pago, tarjeta con hasta 18 cuotas con Santander, transferencia o depósito.</li>
<li>Atención por WhatsApp al 098 732 327.</li>
<li>Ventas a empresas con cotización a medida: <a href="${PUBLIC_ORIGIN}/empresas">RF Store Empresas</a>.</li>
</ul>
<h2>Productos destacados</h2>
${productList(rows)}
<p><a href="${PUBLIC_ORIGIN}/tienda">Ver todo el catálogo</a></p>`,
		ld: [
			{ '@context': 'https://schema.org', ...ORG },
			{
				'@context': 'https://schema.org',
				'@type': 'WebSite',
				'@id': `${PUBLIC_ORIGIN}/#website`,
				name: SITE_NAME,
				url: PUBLIC_ORIGIN,
				inLanguage: 'es-UY',
				publisher: { '@id': `${PUBLIC_ORIGIN}/#org` },
				potentialAction: {
					'@type': 'SearchAction',
					target: `${PUBLIC_ORIGIN}/tienda?q={search_term_string}`,
					'query-input': 'required name=search_term_string',
				},
			},
			itemListLd(rows, 'Productos destacados'),
		],
	});
};

const renderTienda = async () => {
	const rows = await listRows(200);
	return page({
		title: `Tienda | ${SITE_NAME} Uruguay`,
		description: clamp(
			`Catálogo de ${SITE_NAME}: celulares, notebooks, smartwatches, tablets, PC, gaming, audio e impresión 3D con stock real y envío a todo Uruguay.`
		),
		url: `${PUBLIC_ORIGIN}/tienda`,
		image: LOGO,
		body: `<h1>Tienda ${SITE_NAME}</h1><p>Productos con stock disponible. Precios en dólares, con IVA incluido.</p>${productList(rows)}`,
		ld: [
			itemListLd(rows, `Catálogo ${SITE_NAME}`),
			breadcrumb([
				{ name: 'Inicio', url: `${PUBLIC_ORIGIN}/` },
				{ name: 'Tienda', url: `${PUBLIC_ORIGIN}/tienda` },
			]),
		],
	});
};

const renderEmpresas = () =>
	page({
		title: `Empresas | Equipá tu empresa con ${SITE_NAME}`,
		description:
			'Notebooks, PCs, monitores y accesorios para empresas en Uruguay. Cotización a medida, precios preferenciales, renovación tecnológica y gestión de garantías.',
		url: `${PUBLIC_ORIGIN}/empresas`,
		image: LOGO,
		body: `<h1>Equipá tu empresa con ${SITE_NAME}</h1>
<p>Notebooks, PCs, monitores y accesorios. Te ayudamos a elegir según el uso y el presupuesto.</p>
<h2>Qué podés cotizar</h2>
<ul><li>Notebooks y PCs</li><li>Monitores y accesorios</li><li>Puestos completos</li><li>Compras por volumen</li></ul>
<h2>Cómo te ayudamos</h2>
<ul><li>Asesoramiento personalizado</li><li>Cotización a medida</li><li>Precios preferenciales</li><li>Renovación tecnológica</li><li>Preparación de equipos</li><li>Coordinación de la entrega</li><li>Gestión de garantías</li></ul>
<p>Pedí tu cotización por WhatsApp al 098 732 327 o con el formulario de <a href="${PUBLIC_ORIGIN}/empresas">${PUBLIC_ORIGIN}/empresas</a>.</p>`,
		ld: [
			{ '@context': 'https://schema.org', ...ORG },
			{
				'@context': 'https://schema.org',
				'@type': 'Service',
				name: `${SITE_NAME} Empresas`,
				serviceType: 'Venta de tecnología para empresas',
				provider: { '@id': `${PUBLIC_ORIGIN}/#org` },
				areaServed: 'UY',
			},
		],
	});

const renderNosotros = () =>
	page({
		title: `Nosotros | ${SITE_NAME}`,
		description: clamp(`Conocé ${SITE_NAME}. ${TAGLINE}`),
		url: `${PUBLIC_ORIGIN}/nosotros`,
		image: LOGO,
		body: `<h1>Sobre ${SITE_NAME}</h1><p>${escapeHtml(TAGLINE)}</p>`,
		ld: [{ '@context': 'https://schema.org', ...ORG }],
	});

const renderBlogIndex = async () => {
	const posts = await rest('posts?status=eq.published&select=title,slug&order=created_at.desc&limit=100');
	return page({
		title: `Blog | ${SITE_NAME}`,
		description: `Novedades, guías y consejos de tecnología de ${SITE_NAME}.`,
		url: `${PUBLIC_ORIGIN}/blog`,
		image: LOGO,
		body: `<h1>Blog ${SITE_NAME}</h1><ul>${posts
			.map(p => `<li><a href="${PUBLIC_ORIGIN}/blog/${encodeURIComponent(p.slug)}">${escapeHtml(p.title)}</a></li>`)
			.join('')}</ul>`,
	});
};

const renderLegal = async (slug: string) => {
	const [row] = await rest('app_settings?key=eq.legal_pages&select=value&limit=1');
	const doc = row?.value?.[slug];
	if (!doc) return null;
	const title = String(doc.title ?? slug).replace(/^[^\p{L}\p{N}]+/u, '').trim();
	const text = String(doc.content ?? '');
	const paragraphs = text
		.split(/\n{2,}/)
		.map(t => `<p>${escapeHtml(t).replace(/\n/g, '<br />')}</p>`)
		.join('\n');
	return page({
		title: `${title} | ${SITE_NAME}`,
		description: clamp(text.replace(/\s+/g, ' ').trim()),
		url: `${PUBLIC_ORIGIN}/legal/${encodeURIComponent(slug)}`,
		body: `<article><h1>${escapeHtml(title)}</h1>${paragraphs}</article>`,
		ld: [{ '@context': 'https://schema.org', ...ORG }],
	});
};

/* --------------------------------- handler -------------------------------- */

export default async function handler(request: Request): Promise<Response> {
	const url = new URL(request.url);
	const type = url.searchParams.get('type') ?? 'home';
	const slug = url.searchParams.get('slug') ?? '';

	const html = (body: string, status = 200) =>
		new Response(body, {
			status,
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'public, s-maxage=3600, stale-while-revalidate=86400',
				'x-robots-tag': 'index, follow',
				vary: 'user-agent',
			},
		});

	let out: string | null = null;
	try {
		switch (type) {
			case 'product':
				out = slug ? await renderProduct(slug) : null;
				break;
			case 'blog':
				out = slug ? await renderBlogPost(slug) : null;
				break;
			case 'blog-index':
				out = await renderBlogIndex();
				break;
			case 'tienda':
				out = await renderTienda();
				break;
			case 'empresas':
				out = renderEmpresas();
				break;
			case 'nosotros':
				out = renderNosotros();
				break;
			case 'legal':
				out = slug ? await renderLegal(slug) : null;
				break;
			default:
				out = await renderHome();
		}
	} catch {
		// Base caída o lenta: 503 temporal (Google reintenta y no desindexa).
		return new Response('Servicio temporalmente no disponible', {
			status: 503,
			headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '120', 'cache-control': 'no-store' },
		});
	}

	if (out) return html(out);
	// No existe: 404 real (no un "soft 404" con la home).
	return new Response(
		page({
			title: `Página no encontrada | ${SITE_NAME}`,
			description: TAGLINE,
			url: PUBLIC_ORIGIN,
			body: `<h1>No encontramos esta página</h1><p><a href="${PUBLIC_ORIGIN}/tienda">Ver la tienda</a></p>`,
		}).replace('index, follow, max-image-preview:large, max-snippet:-1', 'noindex'),
		{ status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, s-maxage=600' } }
	);
}
