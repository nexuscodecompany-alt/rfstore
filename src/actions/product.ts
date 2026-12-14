import { extractFilePath, normalizeSearch, searchWords } from '../helpers';
import { ProductInput } from '../interfaces';
import { supabase } from '../supabase/client';

// Regla de negocio: los productos sincronizados de CDR sin stock NO se muestran
// en la web. (Los productos locales/manuales se muestran siempre, aunque tengan
// stock 0.) Se aplica a las consultas que van directo a la tabla `products`;
// el listado de tienda y el home usan la vista `products_with_price`, que ya
// filtra estos productos a nivel de base de datos.
type StockedRow = {
    source?: string | null;
    variants?: ({ stock?: number | null } | null)[] | null;
};

export const hideOutOfStockCdrProducts = <T extends StockedRow>(rows: T[]): T[] =>
    rows.filter(p => {
        if (p.source !== 'cdr') return true;
        const totalStock = (p.variants ?? []).reduce(
            (sum, v) => sum + (v?.stock ?? 0),
            0
        );
        return totalStock > 0;
    });

export const getProducts = async (page: number) => {
    const itemsPerPage = 10;
    const from = (page - 1) * itemsPerPage;
    const to = from + itemsPerPage - 1;

    const {
        data: products,
        error,
        count,
    } = await supabase
        .from('products')
        .select('*, variants(*), brand:brands(*), category:categories(*)', { count: 'exact' })
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to);

    if (error) {
        console.log(error.message);
        throw new Error(error.message);
    }

    return { products, count };
};



export const getRecentProducts = async () => {
    const { data: products, error } = await supabase
        .from('products')
        .select('*, variants(*), brand:brands(*), category:categories(*)')
        .eq('active', true)
        .order('created_at', { ascending: false })
        .limit(4);

    if (error) {
        console.log(error.message);
        throw new Error(error.message);
    }

    return hideOutOfStockCdrProducts(products);
};

export const getRandomProducts = async () => {
    const { data: products, error } = await supabase
        .from('products')
        .select('*, variants(*), brand:brands(*), category:categories(*)')
        .eq('active', true)
        .limit(20);

    if (error) {
        console.log(error.message);
        throw new Error(error.message);
    }

    const randomProducts = hideOutOfStockCdrProducts(products)
        .sort(() => 0.5 - Math.random())
        .slice(0, 8);

    return randomProducts;
};

export const getProductBySlug = async (slug: string) => {
    const { data, error } = await supabase
        .from('products')
        .select('*, variants(*), brand:brands(*), category:categories(*)')
        .eq('slug', slug)
        .single();

    if (error) {
        console.log(error.message);
        throw new Error(error.message);
    }

    return data;
};

export const getSimilarProductsByCategory = async (
    categoryId: string,
    excludeProductId: string
) => {
    const { data: products, error } = await supabase
        .from('products')
        .select('*, variants(*), brand:brands(*), category:categories(*)')
        .eq('category_id', categoryId)
        .eq('active', true)
        .neq('id', excludeProductId)
        .order('created_at', { ascending: false })
        .limit(4);

    if (error) {
        console.log(error.message);
        throw new Error(error.message);
    }

    return hideOutOfStockCdrProducts(products);
};

export const searchProducts = async (searchTerm: string) => {
    // Búsqueda inteligente: separa en palabras y exige que TODAS aparezcan
    // (en cualquier orden), sin importar acentos, sobre el nombre + código del
    // producto (columna generada `search_text`). Ej: "sony auricular" encuentra
    // "Auriculares Sony WH-1000XM5"; "microfono genius" encuentra "Micrófono Genius".
    // MISMA regla que la tienda (getFilteredProducts): el desplegable del header
    // y la página de resultados tienen que coincidir.
    const words = searchWords(searchTerm);
    if (words.length === 0) return [];
    const fullTerm = normalizeSearch(searchTerm);

    const SELECT = '*, variants(*), brand:brands(*), category:categories(*)';

    // 1) Coincidencia por texto (nombre + código): todas las palabras.
    let textQuery = supabase.from('products').select(SELECT).eq('active', true);
    for (const word of words) {
        textQuery = textQuery.ilike('search_text', `%${word}%`);
    }

    // 2) Coincidencia por NOMBRE de marca / categoría / subcategoría. Así
    //    "celulares" devuelve los productos de la categoría Celulares aunque el
    //    nombre del producto no diga "celular", y "deerma" trae los de esa marca
    //    aunque el título no la repita.
    const [catsRes, subsRes, brandsRes] = await Promise.all([
        supabase.from('categories').select('id, name'),
        supabase.from('subcategories').select('id, name'),
        supabase.from('brands').select('id, name'),
    ]);
    const nameMatches = (name: string) => {
        const n = normalizeSearch(name);
        return n.length >= 3 && (n.includes(fullTerm) || fullTerm.includes(n));
    };
    const matchCatIds = (catsRes.data ?? [])
        .filter(c => nameMatches(c.name ?? ''))
        .map(c => c.id);
    const matchSubIds = (subsRes.data ?? [])
        .filter(s => nameMatches(s.name ?? ''))
        .map(s => s.id);
    const matchBrandIds = (brandsRes.data ?? [])
        .filter(b => nameMatches(b.name ?? ''))
        .map(b => b.id);

    const queries = [textQuery.limit(40)];
    if (matchCatIds.length || matchSubIds.length || matchBrandIds.length) {
        let taxQuery = supabase.from('products').select(SELECT).eq('active', true);
        const ors: string[] = [];
        if (matchCatIds.length) ors.push(`category_id.in.(${matchCatIds.join(',')})`);
        if (matchSubIds.length) ors.push(`subcategory_id.in.(${matchSubIds.join(',')})`);
        if (matchBrandIds.length) ors.push(`brand_id.in.(${matchBrandIds.join(',')})`);
        taxQuery = taxQuery.or(ors.join(','));
        queries.push(taxQuery.limit(40));
    }

    const results = await Promise.all(queries);
    for (const r of results) {
        if (r.error) {
            console.log(r.error.message);
            throw new Error(r.error.message);
        }
    }

    // Merge único: primero los de texto (más relevantes), luego los de categoría.
    const map = new Map<string, any>();
    for (const r of results) {
        for (const p of (r.data ?? []) as any[]) {
            if (!map.has(p.id)) map.set(p.id, p);
        }
    }

    return hideOutOfStockCdrProducts([...map.values()] as any);
};

/* ********************************** */
/* ADMINISTRADOR          */
/* ********************************** */
// Campos por los que el admin puede ordenar el listado clickeando el encabezado.
export type AdminSortField = 'name' | 'stock' | 'price' | 'active' | 'created_at' | 'ml_ready' | 'stock_updated';

// Mapeo a columnas reales de products. Se usa como whitelist: nunca mandamos a
// PostgREST un nombre de columna que venga del front sin validar.
const ADMIN_SORT_COLUMNS: Record<AdminSortField, string> = {
    name: 'name',
    stock: 'total_stock',
    price: 'price_usd',
    active: 'active',
    created_at: 'created_at',
    ml_ready: 'ml_ready_percent',
    // Ultima vez que el stock CAMBIO de valor (no que se sincronizo): CDR puede seguir
    // mandando el producto en el feed todos los dias arrastrando el mismo numero viejo.
    stock_updated: 'stock_changed_at',
};

// Listado para el panel admin: trae TODOS los productos (activos e inactivos,
// y CDR con o sin stock) con búsqueda + paginación. A diferencia de la tienda,
// no usa la vista products_with_price para que el admin pueda gestionarlos todos.
export const getAdminProducts = async (
    page: number,
    searchTerm = '',
    brandId = '',
    categoryId = '',
    source: '' | 'local' | 'cdr' = '',
    activeFilter: '' | 'active' | 'inactive' = '',
    newOnly = false,
    mlFilter: '' | 'in' | 'out' = '',
    minReadiness = 0,
    contentDirtyOnly = false,
    sortBy: AdminSortField = 'created_at',
    sortDir: 'asc' | 'desc' = 'desc',
    withStockOnly = false,
    uneditedOnly = false
) => {
    const itemsPerPage = 25;
    const from = (page - 1) * itemsPerPage;
    const to = from + itemsPerPage - 1;

    // Ordenamos en la BASE (no en memoria): así el orden aplica sobre TODO el catálogo
    // y no sólo sobre los 25 de la página visible. El stock sale de products.total_stock
    // (denormalizado por trigger) porque el stock real vive en variants.
    const sortColumn = ADMIN_SORT_COLUMNS[sortBy] ?? 'created_at';

    let query = supabase
        .from('products')
        .select(
            '*, variants(*), brand:brands(*), category:categories(*), ml_item_mapping(id, ml_item_id, permalink, status, variant_id)',
            {
                count: 'exact',
            }
        )
        .order(sortColumn, { ascending: sortDir === 'asc', nullsFirst: false })
        // Desempate estable: sin esto, filas con el mismo valor pueden saltar de página.
        .order('id', { ascending: true });

    // Filtro "En Mercado Libre": usa la columna denormalizada products.is_in_ml
    // (mantenida por trigger sobre ml_item_mapping). Compone bien con búsqueda,
    // marca, categoría, paginación y count — sin pasar cientos de IDs por la URL.
    if (mlFilter === 'in') query = query.eq('is_in_ml', true);
    else if (mlFilter === 'out') query = query.eq('is_in_ml', false);

    // Misma regla de búsqueda que la tienda: todas las palabras, en cualquier
    // orden, sin acentos, sobre search_text (nombre + código). Antes buscaba la
    // frase entera y pegada contra name/slug, así que en el panel tampoco se
    // podía buscar "asus vivobook".
    if (searchTerm.trim()) {
        for (const word of searchWords(searchTerm)) {
            query = query.ilike('search_text', `%${word}%`);
        }
    }

    if (brandId) query = query.eq('brand_id', brandId);

    if (categoryId === 'none') query = query.is('category_id', null);
    else if (categoryId) query = query.eq('category_id', categoryId);

    if (source === 'local') query = query.or('source.eq.local,source.is.null');
    else if (source === 'cdr') query = query.eq('source', 'cdr');

    if (activeFilter === 'active') query = query.eq('active', true);
    else if (activeFilter === 'inactive') query = query.eq('active', false);

    if (newOnly) query = query.is('seen_at', null);

    // "Ingresos de CDR sin modificar": productos de CDR que ningún admin editó todavía
    // (tal cual llegaron del feed). admin_edited_at lo pone un trigger de la base sólo
    // cuando un ADMIN cambia datos del producto; la sincronización nunca lo toca.
    if (uneditedOnly) query = query.eq('source', 'cdr').is('admin_edited_at', null);

    // "Solo con stock": el orden por antiguedad de stock sirve para encontrar numeros que
    // CDR arrastra sin mover, y eso solo tiene sentido sobre lo que dice tener stock.
    if (withStockOnly) query = query.gt('total_stock', 0);

    // Filtro "Cambió en CDR (pendiente ML)": productos publicados en ML cuyo contenido
    // (nombre/descripción) cambió en CDR y todavía no se empujó a la publicación.
    if (contentDirtyOnly) query = query.eq('ml_content_dirty', true);

    // Filtro por "% listo para ML": columna computada ml_ready_percent (función SQL).
    // Filtra a nivel base => respeta paginación y total, no solo la página visible.
    if (minReadiness > 0) query = query.gte('ml_ready_percent', minReadiness);

    const { data: products, error, count } = await query.range(from, to);
    if (error) throw new Error(error.message);
    return { products: products ?? [], count: count ?? 0 };
};

export const getNewProductsCount = async (): Promise<number> => {
    const { data, error } = await (supabase.rpc as any)('count_new_products');
    if (error) throw new Error(error.message);
    return Number(data ?? 0);
};

// Cuántos productos publicados en ML tienen cambios de contenido de CDR sin aplicar
// (para el chip "Cambió en CDR" del listado admin).
export const getContentDirtyCount = async (): Promise<number> => {
    const { count, error } = await supabase
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('ml_content_dirty', true);
    if (error) throw new Error(error.message);
    return count ?? 0;
};

export const markProductsSeen = async (ids?: string[]): Promise<number> => {
    const { data, error } = await (supabase.rpc as any)('mark_products_seen', {
        p_ids: ids && ids.length > 0 ? ids : null,
    });
    if (error) throw new Error(error.message);
    return Number(data ?? 0);
};

// Activa / inactiva un producto (para ocultarlo o mostrarlo en la web).
export const setProductActive = async (id: string, active: boolean) => {
    const { error } = await supabase
        .from('products')
        .update({ active })
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Candado de contenido: cuando está en true, el sync de CDR NO pisa
// nombre/descripción/features de este producto (para no perder ediciones manuales).
export const setProductContentLocked = async (id: string, locked: boolean) => {
    const { error } = await supabase
        .from('products')
        .update({ content_locked: locked })
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Candado de STOCK: cuando está en true, el sync de CDR NO pisa el stock de las
// variantes de este producto. Se usa cuando RF compró la mercadería y la tiene
// físicamente aunque CDR ya no tenga (el precio se sigue sincronizando).
export const setProductStockLocked = async (id: string, locked: boolean) => {
    const { error } = await supabase
        .from('products')
        .update({ stock_locked: locked } as never)
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Candado de PRECIO: con esto en true el sync de CDR no pisa el costo del producto.
export const setProductPriceLocked = async (id: string, locked: boolean) => {
    const { error } = await supabase
        .from('products')
        .update({ price_locked: locked } as never)
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Candados de sync de CDR, de a uno o varios a la vez. Sólo escribe las claves
// que vengan: así el modal puede tocar el precio sin resetear stock/contenido.
export interface CdrSyncLocks {
    price?: boolean;
    content?: boolean;
    stock?: boolean;
}
export const setProductSyncLocks = async (id: string, locks: CdrSyncLocks) => {
    const patch: Record<string, boolean> = {};
    if (locks.price !== undefined) patch.price_locked = locks.price;
    if (locks.content !== undefined) patch.content_locked = locks.content;
    if (locks.stock !== undefined) patch.stock_locked = locks.stock;
    if (Object.keys(patch).length === 0) return;

    const { error } = await supabase
        .from('products')
        .update(patch as never)
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Margen manual del producto. `null` lo devuelve al margen automático por tramo.
// Rige para la web y para Mercado Libre (mismo valor en los dos canales).
export const setProductMarginOverride = async (
    id: string,
    percent: number | null
) => {
    const { error } = await supabase
        .from('products')
        .update({ margin_override_percent: percent } as never)
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Pausa TOTAL del sync de CDR para un producto: prende (o apaga) los tres candados
// de una — contenido, precio y stock. El producto queda 100% manual hasta reanudar.
export const setProductSyncPaused = async (id: string, paused: boolean) => {
    const { error } = await supabase
        .from('products')
        .update({
            content_locked: paused,
            price_locked: paused,
            stock_locked: paused,
        } as never)
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Aviso de stock bajo en CDR: con `enabled` en true, cuando el stock de CDR baja de
// `threshold` le llega un mail al admin (trigger variants_cdr_stock_alert + edge
// stock-alert-notify). Avisa una vez por cruce y se rearma cuando CDR repone.
export const setProductStockAlert = async (
    id: string,
    enabled: boolean,
    threshold: number
) => {
    const { error } = await supabase
        .from('products')
        .update({
            stock_alert_enabled: enabled,
            stock_alert_threshold: threshold,
        } as never)
        .eq('id', id);
    if (error) throw new Error(error.message);
};

// Stock manual de una variante. El trigger variants_stock_to_ml encola el cambio
// para Mercado Libre, así que la publicación queda con la misma cantidad.
export const setVariantStock = async (variantId: string, stock: number) => {
    const { error } = await supabase
        .from('variants')
        .update({ stock } as never)
        .eq('id', variantId);
    if (error) throw new Error(error.message);
};

export const createProduct = async (productInput: ProductInput) => {
    const { data: product, error: productError } = await supabase
        .from('products')
        .insert({
            name: productInput.name,
            slug: productInput.slug,
            features: productInput.features,
            description: productInput.description,
            images: [],
            brand_id: productInput.brandId,
            category_id: productInput.categoryId,
            subcategory_id: productInput.subcategoryId || null,
            // Sin esto el producto queda "por consulta" (comportamiento histórico).
            online_payment: productInput.onlinePayment === true,
            fulfillment: productInput.fulfillment ?? 'propio',
            // Márgenes manuales por canal (null = automático por tramo).
            margin_override_percent: productInput.marginOverride ?? null,
            ml_margin_override_percent: productInput.mlMarginOverride ?? null,
            ml_profit_override_percent: productInput.mlProfitOverride ?? null,
            // Si no viene, el trigger lo prende solo para impresoras/AMS Bambu Lab.
            ...(productInput.pvpFloor ? { pvp_floor: true } : {}),
        })
        .select()
        .single();

    if (productError) throw new Error(productError.message);

    const folderName = product.id;

    const uploadedImages = await Promise.all(
        productInput.images.map(async image => {
            const { data, error } = await supabase.storage
                .from('product-images')
                .upload(`${folderName}/${product.id}-${image.name}`, image);

            if (error) throw new Error(error.message);

            return supabase.storage
                .from('product-images')
                .getPublicUrl(data.path).data.publicUrl;
        })
    );

    const { error: updatedError } = await supabase
        .from('products')
        .update({ images: uploadedImages })
        .eq('id', product.id);

    if (updatedError) throw new Error(updatedError.message);

    const variants = productInput.variants.map(variant => ({
        product_id: product.id,
        stock: variant.stock,
        price: variant.price,
        storage: variant.storage,
        color: variant.color,
        color_name: variant.colorName,
    }));

    const { error: variantsError } = await supabase
        .from('variants')
        .insert(variants);

    if (variantsError) throw new Error(variantsError.message);

    return product;
};

export const deleteProduct = async (productId: string) => {
    // Las variants tienen FK con order_items (RESTRICT). Si el producto tiene ventas
    // históricas, borramos primero los order_items asociados.
    const { data: variants, error: getVariantsError } = await supabase
        .from('variants')
        .select('id')
        .eq('product_id', productId);
    if (getVariantsError) throw new Error(getVariantsError.message);

    const variantIds = (variants ?? []).map(v => v.id);
    if (variantIds.length > 0) {
        const { error: deleteOrderItemsError } = await supabase
            .from('order_items')
            .delete()
            .in('variant_id', variantIds);
        if (deleteOrderItemsError) throw new Error(deleteOrderItemsError.message);
    }

    // Obtener imágenes ANTES de borrar el producto (después no se puede recuperar).
    const { data: productImages, error: productImagesError } = await supabase
        .from('products')
        .select('images')
        .eq('id', productId)
        .single();
    if (productImagesError) throw new Error(productImagesError.message);

    // Las variants se borran en cascada por la FK products → variants.
    const { error: productDeleteError } = await supabase
        .from('products')
        .delete()
        .eq('id', productId);
    if (productDeleteError) throw new Error(productDeleteError.message);

    const paths = (productImages?.images ?? [])
        .map(extractFilePath)
        .filter((path): path is string => path !== null);

    if (paths.length > 0) {
        const { error: storageError } = await supabase.storage
            .from('product-images')
            .remove(paths);
        // Si falla la limpieza de storage, el producto ya quedó borrado.
        // Lo reportamos como warning para no romper la UI.
        if (storageError) console.warn('Storage cleanup:', storageError.message);
    }

    return true;
};

export const updateProduct = async (
    productId: string,
    productInput: ProductInput
) => {
    const { data: currentProduct, error: currentProductError } =
        await supabase
            .from('products')
            .select('images, slug, name')
            .eq('id', productId)
            .single();

    if (currentProductError)
        throw new Error(currentProductError.message);

    const existingImages = currentProduct.images || [];
    const currentSlug = currentProduct.slug;

    let finalSlug = productInput.slug;
    if (productInput.name !== currentProduct.name) {
        try {
            const { generateUniqueSlug } = await import('../helpers');
            finalSlug = await generateUniqueSlug(productInput.name, currentSlug);
        } catch (error) {
            console.error('Error generating unique slug:', error);
            finalSlug = currentSlug;
        }
    }

    const { data: updatedProduct, error: productError } = await supabase
        .from('products')
        .update({
            name: productInput.name,
            slug: finalSlug,
            features: productInput.features,
            description: productInput.description,
            brand_id: productInput.brandId,
            category_id: productInput.categoryId,
            subcategory_id: productInput.subcategoryId || null,
            online_payment: productInput.onlinePayment === true,
            fulfillment: productInput.fulfillment ?? 'propio',
            // `undefined` = el form no toca el margen; `null` = volver a automático.
            ...(productInput.marginOverride === undefined
                ? {}
                : { margin_override_percent: productInput.marginOverride }),
            ...(productInput.mlMarginOverride === undefined
                ? {}
                : { ml_margin_override_percent: productInput.mlMarginOverride }),
            ...(productInput.mlProfitOverride === undefined
                ? {}
                : { ml_profit_override_percent: productInput.mlProfitOverride }),
            ...(productInput.pvpFloor === undefined ? {} : { pvp_floor: productInput.pvpFloor }),
        })
        .eq('id', productId)
        .select()
        .single();

    if (productError) throw new Error(productError.message);

    const folderName = productId;

    const validImages = productInput.images.filter(image => image) as [
        File | string
    ];

    const imagesToDelete = existingImages.filter(
        image => !validImages.includes(image)
    );

    const filesToDelete = imagesToDelete
        .map(extractFilePath)
        .filter((path): path is string => path !== null);

    if (filesToDelete.length > 0) {
        const { error: deleteImagesError } = await supabase.storage
            .from('product-images')
            .remove(filesToDelete);

        if (deleteImagesError) {
            console.log(deleteImagesError);
            throw new Error(deleteImagesError.message);
        } else {
            console.log('Imágenes eliminadas con éxito:', filesToDelete);
        }
    }

    const newImages = await Promise.all(
        validImages.map(async image => {
            if (typeof image === 'string') return image;

            const { data, error } = await supabase.storage
                .from('product-images')
                .upload(`${folderName}/${productId}-${image.name}`, image);

            if (error) throw new Error(error.message);

            return `${
                supabase.storage
                    .from('product-images')
                    .getPublicUrl(data.path).data.publicUrl
            }`;
        })
    );

    const { error: updateImagesError } = await supabase
        .from('products')
        .update({ images: newImages })
        .eq('id', productId);

    if (updateImagesError) throw new Error(updateImagesError.message);

    // "Ambos" de CDR: el total (variants.stock) lo arma el sistema como CDR + propio.
    // Escribir acá el número viejo del form lo pisaba y además mandaba un stock falso a ML.
    const ownedMode =
        productInput.fulfillment === 'ambos' && productInput.ownedStock !== undefined;

    for (const variant of productInput.variants) {
        if (variant.id) {
            const { error: updateVariantError } = await supabase
                .from('variants')
                .update({
                    price: variant.price,
                    ...(ownedMode ? {} : { stock: variant.stock }),
                    storage: variant.storage,
                    color: variant.color,
                    color_name: variant.colorName,
                })
                .eq('id', variant.id);

            if (updateVariantError)
                throw new Error(updateVariantError.message);

            if (ownedMode) {
                const { error: ownedError } = await (supabase as any).rpc('set_owned_stock', {
                    p_variant_id: variant.id,
                    p_qty: productInput.ownedStock,
                });
                if (ownedError) throw new Error(ownedError.message);
            }
        } else {
            const { error: createVariantError } = await supabase
                .from('variants')
                .insert({
                    product_id: productId,
                    price: variant.price,
                    stock: variant.stock,
                    storage: variant.storage,
                    color: variant.color,
                    color_name: variant.colorName,
                });

            if (createVariantError)
                throw new Error(createVariantError.message);
        }
    }

    return updatedProduct;
};
/* ********************************** */
/* EXPORTAR CATÁLOGO A CSV            */
/* ********************************** */

// Una fila por producto con todo lo que el dueño mira para decidir: si está publicado en
// cada canal, stock, ventas y hace cuánto que no se mueve el stock.
export interface ProductReportRow {
    codigo: string | null;
    producto: string;
    marca: string;
    categoria: string;
    subcategoria: string;
    origen: string;
    publicado_en_rfstore: string;
    estado_en_ml: string;
    ml_id: string;
    ml_link: string;
    stock: number;
    precio_usd: number | null;
    unidades_vendidas: number;
    ventas: number;
    vendidas_en_ml: number;
    vendidas_en_rfstore: number;
    ultima_venta: string | null;
    stock_actualizado: string | null;
    visto_en_cdr: string | null;
    fecha_alta: string | null;
    precio_bloqueado: string;
    stock_manual: string;
    contenido_bloqueado: string;
    rubro_cdr: string;
}

// El reporte viene de una RPC que devuelve UN jsonb con todo: si devolviera filas,
// PostgREST lo cortaría en max_rows (5000) y el catálogo ya tiene más que eso — en
// silencio y sin error, que es la peor forma de perder datos.
export const getProductsReport = async (): Promise<ProductReportRow[]> => {
    const { data, error } = await (supabase.rpc as any)('export_products_report');
    if (error) throw new Error(error.message);
    return (data ?? []) as ProductReportRow[];
};

// Encabezados en el orden en que se leen en la planilla.
const CSV_COLUMNS: { key: keyof ProductReportRow; label: string }[] = [
    { key: 'codigo', label: 'Código' },
    { key: 'producto', label: 'Producto' },
    { key: 'marca', label: 'Marca' },
    { key: 'categoria', label: 'Categoría' },
    { key: 'subcategoria', label: 'Subcategoría' },
    { key: 'origen', label: 'Origen' },
    { key: 'publicado_en_rfstore', label: 'Publicado en RF Store' },
    { key: 'estado_en_ml', label: 'Estado en ML' },
    { key: 'stock', label: 'Stock' },
    { key: 'precio_usd', label: 'Costo USD' },
    { key: 'ventas', label: 'Ventas' },
    { key: 'unidades_vendidas', label: 'Unidades vendidas' },
    { key: 'vendidas_en_ml', label: 'Unidades vendidas en ML' },
    { key: 'vendidas_en_rfstore', label: 'Unidades vendidas en RF Store' },
    { key: 'ultima_venta', label: 'Última venta' },
    { key: 'stock_actualizado', label: 'Stock actualizado' },
    { key: 'visto_en_cdr', label: 'Visto en CDR' },
    { key: 'fecha_alta', label: 'Fecha de alta' },
    { key: 'stock_manual', label: 'Stock manual' },
    { key: 'precio_bloqueado', label: 'Precio bloqueado' },
    { key: 'contenido_bloqueado', label: 'Contenido bloqueado' },
    { key: 'rubro_cdr', label: 'Rubro en CDR' },
    { key: 'ml_id', label: 'ID de ML' },
    { key: 'ml_link', label: 'Link de ML' },
];

// Excel en español abre bien el CSV sólo si el separador es ";" (con "," mete todo en
// una columna). El BOM es lo que hace que los acentos y las ñ no salgan rotos.
const csvCell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    const text = String(value);
    // Un texto que arranca con = + - @ lo interpreta Excel como fórmula: se neutraliza.
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const buildProductsCsv = (rows: ProductReportRow[]): string => {
    const header = CSV_COLUMNS.map(c => csvCell(c.label)).join(';');
    const body = rows.map(r => CSV_COLUMNS.map(c => csvCell(r[c.key])).join(';'));
    return '\uFEFF' + [header, ...body].join('\r\n');
};
