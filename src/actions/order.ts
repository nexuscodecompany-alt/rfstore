import { OrderInput, OrderWithCustomer } from '../interfaces';
import { supabase } from '../supabase/client';
import { fetchAllRows } from '../supabase/fetchAll';

export const createOrder = async (order: OrderInput) => {
	// La creación de la orden (validación de stock, dirección, items y descuento
	// de stock) se hace de forma atómica en el servidor vía la función place_order,
	// que corre con privilegios y resuelve el cliente a partir del usuario autenticado.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase as any).rpc('place_order', {
		p_items: order.cartItems.map(item => ({
			variant_id: item.variantId,
			quantity: item.quantity,
			price: item.price,
		})),
		p_total: order.totalAmount,
		p_address: {
			address_line1: order.address.addressLine1,
			address_line2: order.address.addressLine2 ?? null,
			city: order.address.city,
			state: order.address.state,
			postal_code: order.address.postalCode ?? null,
			country: order.address.country,
		},
	});

	if (error) {
		console.log(error);
		throw new Error(error.message || 'No se pudo crear la orden');
	}

	return { id: data as number };
};

export const getOrdersByCustomerId = async () => {
	const { data, error } = await supabase.auth.getUser();

	if (error) {
		console.log(error);
		throw new Error('No se pudo obtener el usuario');
	}

	if (!data.user) {
		throw new Error('Usuario no autenticado');
	}

	const userId = data.user.id;

	const { data: customer, error: customerError } = await supabase
		.from('customers')
		.select('id')
		.eq('user_id', userId)
		.single();

	if (customerError) {
		console.log(customerError);
		throw new Error('No se pudo obtener el cliente');
	}

	const customerId = customer.id;

	const { data: orders, error: ordersError } = await supabase
		.from('orders')
		.select('id, total_amount, status, created_at')
		.eq('customer_id', customerId)
		.order('created_at', { ascending: false });

	if (ordersError) throw new Error(ordersError.message);

	return orders;
};

export const getOrderById = async (orderId: number) => {
	const { data, error: errorUser } = await supabase.auth.getUser();

	if (errorUser) {
		console.log(errorUser);
		throw new Error('No se pudo obtener la sesión');
	}

	if (!data.user) {
		throw new Error('Usuario no autenticado');
	}

	// Mail y teléfono del CLIENTE (no de la sesión): quien compra como invitado
	// tiene una sesión anónima sin mail.
	const { data: customer, error: customerError } = await (supabase as any)
		.from('customers')
		.select('id, full_name, email, phone')
		.eq('user_id', data.user.id)
		.single();

	if (customerError) {
		console.log(customerError);
		throw new Error('No se pudo obtener el cliente');
	}

	const customerId = customer.id;

	// `as any`: src/supabase/types.ts está desactualizado (no tiene fx_rate /
	// fx_source / total_original). Mismo criterio que el resto del archivo.
	const { data: order, error } = await (supabase as any)
		.from('orders')
		.select(
			`
				id, total_amount, status, created_at, payment_method, payment_status,
				payment_split, paid_mp_usd, paid_transfer_usd,
				fx_rate, fx_source, total_original,
				shipping_zone, shipping_barrio, shipping_department, shipping_cost_usd,
				discount_usd, coupon_code,
				addresses:addresses(*),
				order_items:order_items(quantity, price, is_extra, variants(color_name, storage, products(id, name, images)))
			`
		)
		.eq('id', orderId)
		.eq('customer_id', customerId)
		.single();

	if (error) {
		console.log(error);
		throw new Error(error.message);
	}

	return {
		id: order.id,
		orderItems: order.order_items.map((item: any) => ({
			// productId = content_id del catálogo de Meta (ver src/lib/pixel.ts).
			productId: item.variants?.products?.id || '',
			productImage: item.variants?.products?.images?.[0] || '',
			productName: item.variants?.products?.name || '',
			price: item.price,
			quantity: item.quantity,
			isExtra: item.is_extra === true,
			color_name: item.variants ? item.variants.color_name : '',
			storage: item.variants ? item.variants.storage : '',
		})),
		totalAmount: order.total_amount,
		status: order.status,
		paymentMethod: order.payment_method as string | null,
		paymentStatus: order.payment_status as string,
		// Pago combinado: cuánto va por cada medio y cuánto se acreditó ya.
		paymentSplit:
			((order as { payment_split?: { mercadopago?: number; transfer?: number; card?: string } | null })
				.payment_split as { mercadopago?: number; transfer?: number; card?: string } | null) ?? null,
		paidMpUsd: Number((order as { paid_mp_usd?: number }).paid_mp_usd ?? 0) || 0,
		paidTransferUsd:
			Number((order as { paid_transfer_usd?: number }).paid_transfer_usd ?? 0) || 0,
		created_at: order.created_at,
		// Cotización CONGELADA al comprar: la página de gracias y los mails
		// muestran el mismo número que vio el cliente en el checkout, aunque el
		// dólar se haya movido después.
		fxRate: (order as { fx_rate?: number | null }).fx_rate ?? null,
		fxSource: (order as { fx_source?: string | null }).fx_source ?? null,
		totalUyuFrozen: (order as { total_original?: number | null }).total_original ?? null,
		shipping: {
			zone: (order as { shipping_zone?: string | null }).shipping_zone ?? null,
			barrio: (order as { shipping_barrio?: string | null }).shipping_barrio ?? null,
			department: (order as { shipping_department?: string | null }).shipping_department ?? null,
			costUsd: Number((order as { shipping_cost_usd?: number | null }).shipping_cost_usd ?? 0) || 0,
		},
		discountUsd: Number((order as { discount_usd?: number | null }).discount_usd ?? 0) || 0,
		couponCode: (order as { coupon_code?: string | null }).coupon_code ?? null,
		address: {
			addressLine1: order.addresses?.address_line1 ?? '',
			addressLine2: order.addresses?.address_line2 ?? null,
			city: order.addresses?.city ?? '',
			state: order.addresses?.state ?? '',
			postalCode: order.addresses?.postal_code ?? null,
			country: order.addresses?.country ?? '',
		},
		customer: {
			full_name: data.user.user_metadata.full_name || customer.full_name || '',
			email: (customer.email as string | null) || data.user.email || '',
			phone: (customer.phone as string | null) || '',
		},
	};
};

/* ********************************** */
/*            ADMINISTRADOR           */
/* ********************************** */
export const getAllOrders = async () => {
	// Casteo a any: las columnas nuevas (manual_description, concept_id) aún no están
	// en los tipos generados de Supabase.
	// Paginado obligatorio: el panel suma totales y cuenta órdenes sobre esta lista,
	// y Supabase corta cualquier consulta en `max_rows` (1000) sin dar error. Al
	// pasar las 1000 ventas, una consulta suelta dejaría las cifras mal en silencio.
	const data = await fetchAllRows<OrderWithCustomer>(
		(from, to) =>
			(supabase as any)
				.from('orders')
				.select(
					'id, customer_id, total_amount, total_original, ml_currency, fx_rate, status, created_at, channel, ml_order_id, ml_pack_id, payment_method, payment_status, paid_mp_usd, paid_transfer_usd, concept_id, manual_description, customers(full_name, email), sale_concepts:concept_id(name)'
				)
				.order('created_at', { ascending: false })
				.range(from, to),
		{ label: 'getAllOrders' }
	);

	return data as OrderWithCustomer[];
};

export const updateOrderStatus = async ({
	id,
	status,
}: {
	id: number;
	status: string;
}) => {
	// Vía RPC: si el nuevo estado es de cancelación, devuelve el stock (RF + ML) de
	// forma idempotente; si reactivás una orden cancelada, lo vuelve a descontar.
	const { error } = await (supabase as any).rpc('change_order_status', {
		p_order_id: id,
		p_status: status,
	});
	if (error) throw new Error(error.message);
};

export const getOrderByIdAdmin = async (id: number) => {
	const { data: order, error } = await (supabase as any)
		.from('orders')
		.select(
			`
				id, total_amount, status, created_at, channel, ml_order_id, ml_pack_id,
				payment_method, payment_status, payment_proof_url, paid_at,
				payment_split, paid_mp_usd, paid_transfer_usd,
				invoice_requested, invoice_rut, invoice_business_name, invoice_trade_name,
				invoice_address, invoice_city, invoice_state, invoice_email,
				ml_currency, fx_rate, total_original,
				ml_commission_usd, ml_shipping_cost_usd, ml_other_costs_usd,
				shipping_zone, shipping_barrio, shipping_department, shipping_cost_usd,
				discount_usd, coupon_code,
				addresses:addresses(*),
				order_items:order_items(quantity, price, cost_usd, is_extra, extra_source, variants(color_name, storage, products(name, images, slug, external_code))),
				customers:customers(full_name, email, phone, document_ci)
			`
		)
		.eq('id', id)
		.single();

	if (error) throw new Error(error.message);

	// ── Ventas ML en "carrito" (pack): ML parte una compra de varios productos en
	// una orden por producto, todas con el mismo ml_pack_id. Las unificamos acá:
	// juntamos los items y sumamos totales/costos de todas las hermanas, así el admin
	// ve UNA sola venta y carga margen/envío una vez. (Ver getOrderByIdAdmin.)
	const packId = (order as { ml_pack_id?: string | null }).ml_pack_id ?? null;
	let packOrderIds: number[] = [order.id];
	if (packId) {
		const { data: siblings, error: sibErr } = await (supabase as any)
			.from('orders')
			.select(
				`
					id, total_amount, total_original, ml_order_id,
					ml_commission_usd, ml_shipping_cost_usd, ml_other_costs_usd,
					order_items:order_items(quantity, price, cost_usd, variants(color_name, storage, products(name, images, slug, external_code)))
				`
			)
			.eq('ml_pack_id', packId)
			.eq('channel', 'ml')
			.order('id', { ascending: true });
		if (sibErr) throw new Error(sibErr.message);

		if (siblings && siblings.length > 1) {
			packOrderIds = siblings.map((s: any) => s.id);
			// Items unificados de todo el pack.
			order.order_items = siblings.flatMap((s: any) => s.order_items ?? []);
			// Totales y costos sumados (total_amount: USD interno; total_original: moneda real).
			order.total_amount = siblings.reduce((acc: number, s: any) => acc + Number(s.total_amount ?? 0), 0);
			order.total_original = siblings.reduce((acc: number, s: any) => acc + Number(s.total_original ?? 0), 0);
			order.ml_commission_usd = siblings.reduce((acc: number, s: any) => acc + Number(s.ml_commission_usd ?? 0), 0);
			order.ml_shipping_cost_usd = siblings.reduce((acc: number, s: any) => acc + Number(s.ml_shipping_cost_usd ?? 0), 0);
			order.ml_other_costs_usd = siblings.reduce((acc: number, s: any) => acc + Number(s.ml_other_costs_usd ?? 0), 0);
		}
	}

	// Las órdenes de Mercado Libre no tienen dirección ni cliente local (address/customer null).
	const addr = order.addresses as
		| {
				address_line1: string;
				address_line2: string | null;
				city: string;
				state: string;
				postal_code: string | null;
				country: string;
		  }
		| null;

	return {
		id: order.id,
		channel: (order.channel as 'web' | 'ml' | null) ?? 'web',
		ml_order_id: (order.ml_order_id as string | null) ?? null,
		mlPackId: packId,
		packOrderIds,
		paymentMethod: (order.payment_method as string | null) ?? null,
		paymentStatus: (order.payment_status as string | null) ?? null,
		paymentProofUrl: (order.payment_proof_url as string | null) ?? null,
		paidAt: (order.paid_at as string | null) ?? null,
		// Pago combinado: lo comprometido por cada medio y lo que ya entró.
		paymentSplit:
			(order.payment_split as { mercadopago?: number; transfer?: number; card?: string } | null) ?? null,
		paidMpUsd: Number(order.paid_mp_usd ?? 0) || 0,
		paidTransferUsd: Number(order.paid_transfer_usd ?? 0) || 0,
		// Datos fiscales, si pidió factura con RUT.
		invoice: order.invoice_requested
			? {
					rut: (order.invoice_rut as string | null) ?? '',
					businessName: (order.invoice_business_name as string | null) ?? '',
					tradeName: (order.invoice_trade_name as string | null) ?? null,
					address: (order.invoice_address as string | null) ?? '',
					city: (order.invoice_city as string | null) ?? null,
					state: (order.invoice_state as string | null) ?? null,
					email: (order.invoice_email as string | null) ?? null,
			  }
			: null,
		orderItems: (order.order_items as any[]).map((item: any) => ({
			productImage: item.variants?.products?.images?.[0] || '',
			productName: item.variants?.products?.name || '',
			// Slug para linkear a la ficha en la tienda: con dos productos de nombre
			// idéntico es la única forma de saber cuál se vendió.
			productSlug: (item.variants?.products?.slug as string | null) ?? null,
			productCode: (item.variants?.products?.external_code as string | null) ?? null,
			price: item.price,
			cost: (item as { cost_usd: number | null }).cost_usd ?? null,
			quantity: item.quantity,
			color_name: item.variants ? item.variants.color_name : '',
			storage: item.variants ? item.variants.storage : '',
			// Vino del bloque "Sumá a tu compra" del checkout, no lo buscó el cliente.
			isExtra: (item as { is_extra?: boolean }).is_extra === true,
		})),
		totalAmount: order.total_amount,
		// Moneda real de la venta (ML puede cobrar en UYU). fx_rate = pesos por USD.
		mlCurrency: ((order as { ml_currency?: string | null }).ml_currency as 'USD' | 'UYU' | null) ?? null,
		fxRate: Number((order as { fx_rate?: number | null }).fx_rate ?? 1) || 1,
		totalOriginal:
			(order as { total_original?: number | null }).total_original != null
				? Number((order as { total_original?: number | null }).total_original)
				: null,
		mlCommissionUsd: Number((order as { ml_commission_usd?: number }).ml_commission_usd ?? 0),
		mlShippingCostUsd: Number((order as { ml_shipping_cost_usd?: number }).ml_shipping_cost_usd ?? 0),
		mlOtherCostsUsd: Number((order as { ml_other_costs_usd?: number }).ml_other_costs_usd ?? 0),
		shippingZone:
			((order as { shipping_zone?: string | null }).shipping_zone as
				| 'montevideo'
				| 'canelones'
				| 'metropolitana'
				| 'interior'
				| null) ?? null,
		shippingBarrio: (order as { shipping_barrio?: string | null }).shipping_barrio ?? null,
		shippingDepartment:
			(order as { shipping_department?: string | null }).shipping_department ?? null,
		shippingCostUsd: Number((order as { shipping_cost_usd?: number | null }).shipping_cost_usd ?? 0),
		// Cupón: lo que se le descontó al cliente (USD). Resta de la ganancia.
		discountUsd: Number((order as { discount_usd?: number | null }).discount_usd ?? 0) || 0,
		couponCode: (order as { coupon_code?: string | null }).coupon_code ?? null,
		status: order.status,
		created_at: order.created_at,
		address: addr
			? {
					addressLine1: addr.address_line1,
					addressLine2: addr.address_line2,
					city: addr.city,
					state: addr.state,
					postalCode: addr.postal_code,
					country: addr.country,
			  }
			: null,
		customer: {
			full_name: order.customers?.full_name || '',
			email: order.customers?.email || '',
			// El teléfono se pide sí o sí en el checkout: es la vía real de contacto
			// (WhatsApp) cuando hay que coordinar el envío o avisar algo del pedido.
			phone: (order.customers?.phone as string | null) || '',
			// Cédula: el checkout la pide en compras grandes (DGI) o el cliente la cargó.
			document_ci: (order.customers?.document_ci as string | null) || '',
		},
	};
};

// Costos/comisiones de ML cargados a mano por orden (USD), para la ganancia real.
export const updateOrderMlCosts = async (
	orderId: number,
	costs: { commission: number; shipping: number; other: number }
): Promise<void> => {
	const { error } = await (supabase as any)
		.from('orders')
		.update({
			ml_commission_usd: costs.commission,
			ml_shipping_cost_usd: costs.shipping,
			ml_other_costs_usd: costs.other,
		})
		.eq('id', orderId);
	if (error) throw new Error(error.message);
};

// Para una venta ML de varios productos (pack/carrito), los costos se cargan UNA vez
// para toda la venta. Guardamos el total en la orden principal (la primera del pack) y
// dejamos las demás en 0, así la suma del pack queda correcta sin duplicar.
export const updatePackMlCosts = async (
	packOrderIds: number[],
	costs: { commission: number; shipping: number; other: number }
): Promise<void> => {
	if (!packOrderIds.length) return;
	const [primaryId, ...rest] = [...packOrderIds].sort((a, b) => a - b);
	const { error: primErr } = await (supabase as any)
		.from('orders')
		.update({
			ml_commission_usd: costs.commission,
			ml_shipping_cost_usd: costs.shipping,
			ml_other_costs_usd: costs.other,
		})
		.eq('id', primaryId);
	if (primErr) throw new Error(primErr.message);
	if (rest.length) {
		const { error: restErr } = await (supabase as any)
			.from('orders')
			.update({ ml_commission_usd: 0, ml_shipping_cost_usd: 0, ml_other_costs_usd: 0 })
			.in('id', rest);
		if (restErr) throw new Error(restErr.message);
	}
};
