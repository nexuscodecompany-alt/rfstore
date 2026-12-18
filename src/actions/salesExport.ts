import { supabase } from '../supabase/client';

// Exportar ventas a Excel (botón "Exportar ventas" en Órdenes).
// La RPC export_sales_report devuelve las ventas COBRADAS del período (mismo
// criterio que el dashboard); el CSV se arma acá.

type Row = Record<string, string | number | null>;

const COLUMNS: { key: string; label: string; num?: boolean }[] = [
	{ key: 'orden', label: 'Orden' },
	{ key: 'fecha', label: 'Fecha' },
	{ key: 'canal', label: 'Canal' },
	{ key: 'ml_orden', label: 'Orden ML' },
	{ key: 'estado', label: 'Estado' },
	{ key: 'metodo_pago', label: 'Método de pago' },
	{ key: 'cliente', label: 'Cliente' },
	{ key: 'email', label: 'Email' },
	{ key: 'telefono', label: 'Teléfono' },
	{ key: 'departamento', label: 'Departamento' },
	{ key: 'rut', label: 'RUT' },
	{ key: 'razon_social', label: 'Razón social' },
	{ key: 'concepto', label: 'Concepto (manual)' },
	{ key: 'descripcion', label: 'Descripción (manual)' },
	{ key: 'productos', label: 'Productos' },
	{ key: 'unidades', label: 'Unidades', num: true },
	{ key: 'moneda', label: 'Moneda' },
	{ key: 'total_moneda', label: 'Total en su moneda', num: true },
	{ key: 'cotizacion', label: 'Cotización', num: true },
	{ key: 'total_usd', label: 'Total USD', num: true },
	{ key: 'envio_usd', label: 'Envío cobrado USD', num: true },
	{ key: 'descuento_usd', label: 'Descuento USD', num: true },
	{ key: 'cupon', label: 'Cupón' },
	{ key: 'costo_usd', label: 'Costo USD (c/IVA)', num: true },
	{ key: 'comision_ml_usd', label: 'Comisión ML USD', num: true },
	{ key: 'envio_ml_usd', label: 'Envío ML USD', num: true },
	{ key: 'otros_usd', label: 'Otros costos USD', num: true },
	{ key: 'ganancia_usd', label: 'Ganancia estimada USD', num: true },
];

// Excel en español: separador ";" y decimales con coma (con punto, 12.50 lo lee
// como texto o como 1250). El BOM hace que los acentos salgan bien.
const cell = (value: unknown, num = false): string => {
	if (value === null || value === undefined || value === '') return '';
	if (num) {
		const n = Number(value);
		return Number.isFinite(n) ? String(Math.round(n * 100) / 100).replace('.', ',') : '';
	}
	const text = String(value);
	// Un texto que arranca con = + - @ lo toma Excel como fórmula: se neutraliza.
	const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
	return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Primer instante del mes en hora de Montevideo (UTC−3, sin horario de verano). */
const monthStartUy = (year: number, month0: number) =>
	new Date(Date.UTC(year, month0, 1, 3, 0, 0));

/** Descarga las ventas de un mes ("YYYY-MM") como CSV. Devuelve cuántas filas salieron. */
export const exportSalesMonth = async (ym: string): Promise<number> => {
	const m = /^(\d{4})-(\d{2})$/.exec(ym);
	if (!m) throw new Error('Elegí un mes');
	const year = Number(m[1]);
	const month0 = Number(m[2]) - 1;
	const from = monthStartUy(year, month0);
	const to = monthStartUy(year, month0 + 1);

	const { data, error } = await (supabase.rpc as any)('export_sales_report', {
		p_from: from.toISOString(),
		p_to: to.toISOString(),
	});
	if (error) throw new Error(error.message === 'solo_admin' ? 'Necesitás permisos de administrador' : error.message);
	const rows = (data ?? []) as Row[];
	if (!rows.length) throw new Error('No hay ventas cobradas en ese mes');

	const header = COLUMNS.map(c => cell(c.label)).join(';');
	const body = rows.map(r => COLUMNS.map(c => cell(r[c.key], c.num)).join(';'));
	// Fila de totales al final.
	const sum = (k: string) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
	const totals = COLUMNS.map(c => {
		if (c.key === 'orden') return 'TOTAL';
		if (['unidades', 'total_usd', 'envio_usd', 'descuento_usd', 'costo_usd', 'comision_ml_usd', 'envio_ml_usd', 'otros_usd', 'ganancia_usd'].includes(c.key))
			return cell(sum(c.key), true);
		return '';
	}).join(';');
	const csv = '\uFEFF' + [header, ...body, totals].join('\r\n');

	const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
	const link = document.createElement('a');
	link.href = url;
	link.download = `rfstore-ventas-${ym}.csv`;
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
	return rows.length;
};
