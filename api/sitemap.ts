// Vercel API route: /api/sitemap  (alias público: /sitemap.xml)
//
// Sitemap para Google/Bing con todos los productos visibles en la tienda
// (vista products_feed: los mismos que van al catálogo de Meta), los artículos
// publicados del blog, las páginas legales y las páginas fijas.
//
// Se cachea 12 h en el CDN de Vercel: la consulta a la base corre unas pocas
// veces por día aunque los buscadores lo pidan seguido (cuida el Disk IO).

export const config = { runtime: 'edge' };

const SUPABASE_URL =
	(globalThis as any).process?.env?.VITE_PROJECT_URL_SUPABASE ??
	(globalThis as any).process?.env?.SUPABASE_URL ??
	'https://bwjptocnkqedakdibosu.supabase.co';
const ANON_KEY =
	(globalThis as any).process?.env?.VITE_SUPABASE_API_KEY ??
	(globalThis as any).process?.env?.SUPABASE_ANON_KEY ??
	'';

const ORIGIN = 'https://www.rfstore.uy';
const PAGE_SIZE = 1000;

const get = async (path: string, range?: [number, number]): Promise<any[]> => {
	const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
		headers: {
			apikey: ANON_KEY,
			Authorization: `Bearer ${ANON_KEY}`,
			...(range ? { Range: `${range[0]}-${range[1]}`, 'Range-Unit': 'items' } : {}),
		},
	});
	if (!res.ok) throw new Error(`supabase ${res.status}`);
	return (await res.json()) as any[];
};

const esc = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export default async function handler(): Promise<Response> {
	try {
		const products: { slug: string; image_link: string | null; title: string }[] = [];
		for (let page = 0; page < 25; page++) {
			const from = page * PAGE_SIZE;
			const batch = await get('products_feed?select=slug,title,image_link&order=slug.asc', [
				from,
				from + PAGE_SIZE - 1,
			]);
			products.push(...batch);
			if (batch.length < PAGE_SIZE) break;
		}
		const posts = await get('posts?status=eq.published&select=slug,updated_at,created_at');
		const [legal] = await get('app_settings?key=eq.legal_pages&select=value');
		const legalSlugs = Object.keys(legal?.value ?? {});

		const today = new Date().toISOString().slice(0, 10);
		const urls: string[] = [];
		const add = (loc: string, extra = '') =>
			urls.push(`<url><loc>${esc(loc)}</loc>${extra}</url>`);

		add(`${ORIGIN}/`, `<lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>1.0</priority>`);
		add(`${ORIGIN}/tienda`, `<lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>0.9</priority>`);
		add(`${ORIGIN}/empresas`, '<changefreq>monthly</changefreq><priority>0.7</priority>');
		add(`${ORIGIN}/nosotros`, '<changefreq>yearly</changefreq><priority>0.4</priority>');
		add(`${ORIGIN}/blog`, '<changefreq>weekly</changefreq><priority>0.5</priority>');
		for (const s of legalSlugs)
			add(`${ORIGIN}/legal/${encodeURIComponent(s)}`, '<changefreq>monthly</changefreq><priority>0.3</priority>');
		for (const p of posts)
			add(
				`${ORIGIN}/blog/${encodeURIComponent(p.slug)}`,
				`<lastmod>${String(p.updated_at || p.created_at).slice(0, 10)}</lastmod><priority>0.5</priority>`
			);
		for (const p of products) {
			if (!p.slug) continue;
			const img = p.image_link
				? `<image:image><image:loc>${esc(p.image_link)}</image:loc><image:title>${esc(p.title ?? '')}</image:title></image:image>`
				: '';
			add(`${ORIGIN}/producto/${encodeURIComponent(p.slug)}`, `<changefreq>daily</changefreq><priority>0.8</priority>${img}`);
		}

		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.join('\n')}
</urlset>`;
		return new Response(xml, {
			status: 200,
			headers: {
				'content-type': 'application/xml; charset=utf-8',
				'cache-control': 'public, s-maxage=43200, stale-while-revalidate=86400',
				'x-sitemap-urls': String(urls.length),
			},
		});
	} catch (e) {
		return new Response(`sitemap no disponible: ${(e as Error).message}`, {
			status: 503,
			headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '600', 'cache-control': 'no-store' },
		});
	}
}
