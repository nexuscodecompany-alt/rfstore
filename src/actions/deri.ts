import { supabase } from '../supabase/client';

/** Integración con Deri (Gestión Post). La API key vive en los secrets de Supabase. */
export interface DeriConfig {
	enabled: boolean;
	/** true = se crean solos; false = a demanda, con el botón de cada orden. */
	auto_create: boolean;
	zones: string[];
	start_from: string | null;
	is_prepared: boolean;
	service_type_id: string | null;
	shipment_type_id: string | null;
	package: { width: number; height: number; length: number; weight: number };
	/** Tamaño de paquete de Deri. Si está elegido se usa ese; si no, se mandan las medidas. */
	package_size_id: string | null;
	delivery_days: number;
	notify_customer: boolean;
	max_per_run: number;
}

export const DEFAULT_DERI_CONFIG: DeriConfig = {
	enabled: false,
	auto_create: true,
	zones: ['montevideo', 'canelones'],
	start_from: null,
	is_prepared: false,
	service_type_id: null,
	shipment_type_id: null,
	package: { width: 30, height: 20, length: 20, weight: 2 },
	package_size_id: null,
	delivery_days: 3,
	notify_customer: true,
	max_per_run: 20,
};

export interface DeriShipment {
	order_id: number;
	state: 'pending' | 'created' | 'failed' | 'cancelled';
	deri_id: string | null;
	tracking_url: string | null;
	status_id: string | null;
	status_name: string | null;
	status_at: string | null;
	prepared: boolean;
	operator_name: string | null;
	delivery_start: string | null;
	delivery_end: string | null;
	attempts: number;
	last_error: string | null;
	last_attempt_at: string | null;
	customer_notified_at: string | null;
}

export interface DeriPrice {
	amount: number;
	currency: string;
}

/** Tipo de envío que Deri ofrece para la dirección de una orden, con su costo y franjas. */
export interface DeriShipOption {
	id: string;
	external_id: string | null;
	name: string;
	description: string | null;
	price: DeriPrice | null;
	slots: { id: string; name: string | null; time: string | null; start: string | null; end: string | null; price: DeriPrice | null }[];
	slots_error: string | null;
}

export interface DeriShipOptions {
	ok: boolean;
	default_id: string | null;
	options: DeriShipOption[];
}

export interface DeriTracking {
	tracking_url: string | null;
	tracking_code: string | null;
	status_id: string | null;
	status_name: string | null;
	status_at: string | null;
	delivery_start: string | null;
	delivery_end: string | null;
}

export interface DeriCatalogItem {
	id: string;
	name: string;
	description?: string | null;
	externalId?: string | null;
}

export interface DeriCatalog {
	ok: boolean;
	connected: boolean;
	error?: string;
	base?: string;
	settings?: Record<string, unknown>;
	service_types?: DeriCatalogItem[];
	shipment_types?: DeriCatalogItem[];
	package_sizes?: DeriCatalogItem[];
	webhook_url?: string | null;
}

export const getDeriConfig = async (): Promise<DeriConfig> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase as any)
		.from('app_settings')
		.select('value')
		.eq('key', 'deri_config')
		.maybeSingle();
	if (error) throw new Error(error.message);
	const v = (data?.value ?? {}) as Partial<DeriConfig>;
	return { ...DEFAULT_DERI_CONFIG, ...v, package: { ...DEFAULT_DERI_CONFIG.package, ...(v.package ?? {}) } };
};

export const saveDeriConfig = async (cfg: DeriConfig): Promise<void> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { error } = await (supabase as any)
		.from('app_settings')
		.upsert({ key: 'deri_config', value: cfg, updated_at: new Date().toISOString() });
	if (error) throw new Error(error.message);
};

/** Llama a la edge `deri`. Devuelve el JSON aunque la respuesta sea un error (para mostrar el motivo). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const deriAction = async <T = any>(action: string, params: Record<string, unknown> = {}): Promise<T> => {
	const { data, error } = await supabase.functions.invoke('deri', { body: { action, ...params } });
	if (error) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const ctx = (error as any).context;
		let msg = error.message;
		try {
			const j = await ctx?.json?.();
			if (j?.error) msg = j.error;
		} catch {
			/* sin cuerpo */
		}
		throw new Error(msg);
	}
	// `catalog` devuelve ok:false + datos útiles (URL del webhook) cuando falta la clave.
	if (data && data.ok === false && data.error && action !== 'catalog') throw new Error(data.error);
	return data as T;
};

export const getDeriShipment = async (orderId: number): Promise<DeriShipment | null> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase as any)
		.from('deri_shipments')
		.select('*')
		.eq('order_id', orderId)
		.maybeSingle();
	if (error) throw new Error(error.message);
	return (data ?? null) as DeriShipment | null;
};

export const getOrderTracking = async (orderId: number): Promise<DeriTracking | null> => {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const { data, error } = await (supabase.rpc as any)('get_order_tracking', { p_order_id: orderId });
	if (error) return null;
	return (data ?? null) as DeriTracking | null;
};

/** Colores del estado de Deri para los badges. */
export const deriStatusClass = (statusId: string | null | undefined) => {
	switch (statusId) {
		case 'FINISHED':
			return 'bg-emerald-100 text-emerald-800';
		case 'ON_THE_WAY':
		case 'IN_PROGRESS':
		case 'IN_DEPOSIT':
			return 'bg-sky-100 text-sky-800';
		case 'PREPARED':
			return 'bg-indigo-100 text-indigo-800';
		case 'INACTIVE':
		case 'UNDELIVERED':
		case 'CANCELLED':
			return 'bg-rose-100 text-rose-800';
		default:
			return 'bg-ink-100 text-ink-700';
	}
};
