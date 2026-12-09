import { useEffect, useRef, useState } from 'react';
import { useCartStore } from '../../store/cart.store';
import { useCheckoutShippingStore } from '../../store/checkoutShipping.store';
import {
	createMpPreference,
	createPlacetopaySession,
	getAppSettings,
	checkCdrStock,
	ensureBuyerSession,
	sendPaymentInstructionsEmail,
	trackCheckoutLead,
	type CartItemForMP,
	type InvoiceDataForOrder,
} from '../../actions';
import { useUser, useUsdUyuRate, useShippingRates, usePlacetopayMode, useRoleUser } from '../../hooks';
import { validateCoupon, type CouponValidation } from '../../actions/coupons';
import { dlCouponApplied } from '../../lib/analytics';
import { forgetClaimedCoupon, getMyWelcomeCoupon, promoConditionsText } from '../../actions/signupPromo';
import { getMyReviewCoupon } from '../../actions/reviews';
import { CouponCountdown } from '../shared/CouponCountdown';
import { bundleSummary } from '../../helpers/bundleDiscount';
import { useQuery } from '@tanstack/react-query';
import { leerCuponRecuperado, guardarCuponRecuperado } from '../../actions/abandonedCart';
import { getCartAnonId } from '../../hooks/useCartTracking';
import {
	URUGUAY_DEPARTMENTS,
	DEFAULT_SHIPPING_RATES,
	quoteShipping,
	isLocalDelivery,
	zoneForDepartment,
	freeShippingAppliesTo,
	deliveryEtaText,
} from '../../constants/shipping';
import toast from 'react-hot-toast';
import { HiOutlineTruck, HiOutlineCheckCircle } from 'react-icons/hi2';
import { formatMoney, formatPrice, shippingSummary } from '../../helpers';
import { isValidCI } from '../../helpers/documents';
import { ItemsCheckout } from './ItemsCheckout';
import { Link, useNavigate } from 'react-router-dom';
import { ImSpinner2 } from 'react-icons/im';
import { supabase } from '../../supabase/client';

// 'hybrid' = una parte por MercadoPago y otra por transferencia. El pedido no se
// concreta hasta que entren las dos.
// 'placetopay' = tarjeta por Getnet (Placetopay). Convive con MercadoPago.
type Method = 'mercadopago' | 'transfer' | 'deposit' | 'hybrid' | 'placetopay';

interface TransferInfo {
	banco?: string;
	titular?: string;
	rut?: string;
	moneda?: string;
	cuenta_santander?: string;
	sucursal_santander?: string;
	cuenta_externa?: string;
}
interface DepositInfo {
	abitab?: string;
	redpagos?: string;
	instrucciones?: string;
}

const INVOICE_CFG_OFF = { enabled: false, ui_value_uyu: 6.3, id_required_above_ui: 5000 };

export const CdrCheckoutForm = () => {
	const navigate = useNavigate();
	const { session: accountSession, guestSession } = useUser();
	// Sin cuenta se compra igual, como invitado: al confirmar se abre una sesión
	// anónima (ver ensureBuyerSession). Si ya compró como invitado en este
	// navegador, se reusa esa sesión y sus datos.
	const session = accountSession ?? guestSession;
	// Tarjeta por Getnet: con el interruptor en 'admins' sólo la ve un administrador.
	const { data: ptpMode = 'off' } = usePlacetopayMode();
	const { data: role } = useRoleUser(accountSession?.user.id ?? '');
	const showPlacetopay = ptpMode === 'all' || (ptpMode === 'admins' && role === 'admin');
	const cartItems = useCartStore(s => s.items);
	const totalAmount = useCartStore(s => s.totalAmount);

	const [method, setMethod] = useState<Method>('mercadopago');
	// Si la tarjeta por Getnet está disponible, arranca marcada (menos comisión).
	// Sólo la primera vez: si el cliente ya eligió otro medio, no se lo cambia.
	const ptpDefaulted = useRef(false);
	useEffect(() => {
		if (showPlacetopay && !ptpDefaulted.current) {
			ptpDefaulted.current = true;
			setMethod(m => (m === 'mercadopago' ? 'placetopay' : m));
		}
	}, [showPlacetopay]);
	const [submitting, setSubmitting] = useState(false);
	const [transferInfo, setTransferInfo] = useState<TransferInfo>({});
	const [depositInfo, setDepositInfo] = useState<DepositInfo>({});
	const { data: fx } = useUsdUyuRate();

	const [form, setForm] = useState({
		fullName: '',
		email: '',
		phone: '',
		line1: '',
		line2: '',
		// El departamento lo elige el cliente: de él sale el costo del envío.
		state: '',
		barrio: '',
		city: '',
		postalCode: '',
		country: 'Uruguay',
		// Cédula: sólo se pide si la compra supera 5000 UI (ver ciRequired).
		ci: '',
	});

	// Envío por departamento (constants/shipping): Montevideo y Canelones tarifa
	// fija, gratis desde el mínimo sólo en Montevideo; el interior va por DAC y lo paga el cliente al
	// retirar, así que nunca entra en este total. Esto es sólo lo que se MUESTRA:
	// el servidor recalcula con la misma regla (rf_shipping_quote).
	const { data: shippingRates = DEFAULT_SHIPPING_RATES } = useShippingRates();

	// --- Cupón ---
	const [couponInput, setCouponInput] = useState('');
	const [coupon, setCoupon] = useState<CouponValidation | null>(null);
	const [couponMsg, setCouponMsg] = useState<string | null>(null);
	const [applyingCoupon, setApplyingCoupon] = useState(false);

	// Descuento por sumar productos vs. cupón: NO se acumulan. El servidor
	// (apply_coupon) decide cuál gana; si el cupón es válido es porque ganó, y
	// entonces los productos van a precio de lista.
	const bundle = bundleSummary(cartItems);
	const couponActive = coupon?.valid === true;
	const productsSubtotal = couponActive ? bundle.listSubtotal : totalAmount;
	const bundleUsd = couponActive ? 0 : bundle.bundleUsd;

	const quote = quoteShipping(form.state, productsSubtotal, shippingRates);
	const shippingZone = quote.zone;
	const localDelivery = isLocalDelivery(shippingZone);
	const qualifiesForFree = quote.freeByThreshold;
	const shippingCostUsd = quote.shippingUsd;

	const couponFreeShipping = coupon?.valid && coupon.free_shipping === true;
	const effectiveShippingUsd = couponFreeShipping ? 0 : shippingCostUsd;
	const discountUsd = coupon?.valid ? Number(coupon.discount_usd ?? 0) : 0;
	const grandTotalUsd = Math.max(0, productsSubtotal + effectiveShippingUsd - discountUsd);
	const totalUyu = fx ? Math.round(grandTotalUsd * fx.rate) : null;


	/* ---------------- Pago combinado (MercadoPago + transferencia) ------------ */
	// Los montos se guardan como TEXTO mientras el cliente escribe: si se
	// guardaran como número, borrar el último dígito lo convertiría en 0 y el
	// campo pelearía con el teclado.
	const [splitMp, setSplitMp] = useState('');
	const [splitTr, setSplitTr] = useState('');
	const esHibrido = method === 'hybrid';
	// La parte con tarjeta del combinado puede ir por Getnet o por MercadoPago
	// (09/12/2026). El monto de esa parte viaja igual como `mercadopago` en el
	// desglose (campo de siempre); `card` dice por dónde se cobra.
	const [hybridCard, setHybridCard] = useState<'placetopay' | 'mercadopago'>('mercadopago');
	const hybridCardEfectiva: 'placetopay' | 'mercadopago' =
		hybridCard === 'placetopay' && showPlacetopay ? 'placetopay' : 'mercadopago';
	const hybridCardLabel = hybridCardEfectiva === 'placetopay' ? 'tarjeta' : 'MercadoPago';

	const nMp = Number(splitMp.replace(',', '.')) || 0;
	const nTr = Number(splitTr.replace(',', '.')) || 0;
	const sumaSplit = Math.round((nMp + nTr) * 100) / 100;
	const faltaSplit = Math.round((grandTotalUsd - sumaSplit) * 100) / 100;
	// El total cambia si el cliente agrega un extra o toca el envío. El desglose
	// se revalida solo contra el total del momento, así que un pedido con el
	// reparto viejo no puede avanzar.
	const splitOk =
		esHibrido && nMp > 0 && nTr > 0 && Math.abs(faltaSplit) <= 0.01;
	// El equivalente en pesos del monto que va por transferencia (todo el total
	// si no es híbrido).
	const montoTransferUyu = fx
		? Math.round((esHibrido ? nTr : grandTotalUsd) * fx.rate)
		: null;

	// Al completar uno de los dos, el otro se autocompleta con el resto: es lo
	// que la gente espera y evita el ida y vuelta con los centavos.
	const completarResto = (campo: 'mp' | 'tr') => {
		if (grandTotalUsd <= 0) return;
		if (campo === 'mp') {
			const resto = Math.round((grandTotalUsd - nMp) * 100) / 100;
			if (nMp > 0 && resto > 0) setSplitTr(String(resto));
		} else {
			const resto = Math.round((grandTotalUsd - nTr) * 100) / 100;
			if (nTr > 0 && resto > 0) setSplitMp(String(resto));
		}
	};

	/* ---------------- Moneda de la factura ----------------------------------- */
	// El cliente elige en qué moneda le facturamos (09/12/2026). Mientras no la
	// toque, sigue al medio de pago: MercadoPago cobra en pesos; el resto, en dólares.
	const [invoiceCurrencyPicked, setInvoiceCurrencyPicked] = useState<'UYU' | 'USD' | null>(null);
	const invoiceCurrency: 'UYU' | 'USD' =
		invoiceCurrencyPicked ?? (method === 'mercadopago' ? 'UYU' : 'USD');

	/* ---------------- Factura con RUT ---------------------------------------- */
	const [wantsInvoice, setWantsInvoice] = useState(false);
	// Factura electrónica: en ventas de más de 5000 UI DGI exige documento y
	// domicilio del comprador. Si pidió factura con RUT, el RUT ya lo cubre.
	const [invoiceCfg, setInvoiceCfg] = useState(INVOICE_CFG_OFF);
	const ciRequired =
		invoiceCfg.enabled &&
		!wantsInvoice &&
		totalUyu !== null &&
		totalUyu > invoiceCfg.id_required_above_ui * invoiceCfg.ui_value_uyu;

	const [invoice, setInvoice] = useState({
		rut: '',
		businessName: '',
		tradeName: '',
		address: '',
		city: '',
		state: '',
		email: '',
	});
	// El RUT uruguayo son 12 dígitos; el cliente lo escribe con puntos o guiones.
	const rutDigits = invoice.rut.replace(/\D/g, '');
	const rutOk = rutDigits.length === 12;
	const invoiceOk =
		!wantsInvoice ||
		(rutOk && invoice.businessName.trim() !== '' && invoice.address.trim() !== '');

	/** Los datos fiscales tal como los espera el servidor, o null si no pidió factura. */
	const datosFactura = (): InvoiceDataForOrder | null =>
		wantsInvoice
			? {
					requested: true as const,
					rut: rutDigits,
					business_name: invoice.businessName.trim(),
					trade_name: invoice.tradeName.trim() || null,
					address: invoice.address.trim(),
					city: invoice.city.trim() || null,
					state: invoice.state.trim() || null,
					// Si no puso uno aparte, la factura va al mail de la compra.
					email: invoice.email.trim() || form.email.trim() || null,
			  }
			: null;

	// Texto de cuotas de la tarjeta por Getnet (las cuotas las habilita Getnet en
	// su sitio; acá sólo se avisa). Se edita en /dashboard/getnet.
	const { data: ptpInstallmentsNote = '' } = useQuery({
		queryKey: ['app_setting', 'placetopay_installments_note'],
		queryFn: async () => {
			const { data } = await supabase
				.from('app_settings')
				.select('value')
				.eq('key', 'placetopay_installments_note')
				.maybeSingle();
			return typeof data?.value === 'string' ? data.value.trim() : '';
		},
		staleTime: 5 * 60_000,
	});

	// Cupón de bienvenida (promo de registro): se sugiere, no se aplica solo,
	// porque puede estar atado a un medio de pago.
	const { data: welcomeCoupon } = useQuery({
		queryKey: ['welcome-coupon', accountSession?.user?.id],
		queryFn: getMyWelcomeCoupon,
		enabled: !!accountSession?.user?.id,
		staleTime: 60_000,
	});
	// El que ganó por su primera reseña (personal, 1 uso).
	const { data: reviewCoupon } = useQuery({
		queryKey: ['review-coupon', accountSession?.user?.id],
		queryFn: getMyReviewCoupon,
		enabled: !!accountSession?.user?.id,
		staleTime: 60_000,
	});

	const applyCoupon = async (codeOverride?: string, silent = false) => {
		const code = (codeOverride ?? couponInput).trim();
		if (!code) return;
		setApplyingCoupon(true);
		if (!silent) setCouponMsg(null);
		try {
			const res = await validateCoupon({
				code,
				items: cartItems.map(i => ({
					variant_id: i.variantId,
					price: i.price,
					quantity: i.quantity,
					// El descuento por sumar es sólo para lo recomendado: el servidor lo necesita para comparar.
					is_extra: i.isExtra === true,
					extra_source: i.isExtra ? i.extraSource ?? null : null,
				})),
				subtotal: totalAmount,
				shipping: shippingCostUsd,
				// El servidor necesita el método para decidir: hay cupones que sólo
				// valen por transferencia.
				paymentMethod: method,
			});
			if (res.valid) {
				setCoupon(res);
				setCouponMsg(null);
				// GTM: una vez por código y sesión (las revalidaciones no suman).
				dlCouponApplied({
					code: res.code ?? code,
					discountUsd: Number(res.discount_usd ?? 0),
					cartValueUsd: totalAmount,
					freeShipping: res.free_shipping === true,
				});
			} else {
				setCoupon(null);
				setCouponMsg(res.reason ?? 'Cupón inválido');
			}
		} catch (e) {
			setCoupon(null);
			setCouponMsg((e as Error).message);
		} finally {
			setApplyingCoupon(false);
		}
	};
	const removeCoupon = () => { setCoupon(null); setCouponInput(''); setCouponMsg(null); };

	// Cambiar el método de pago revalida el cupón. Es lo que hace visible la
	// regla: si tenés un cupón de sólo-transferencia y pasás a MercadoPago, se
	// desaplica en el momento con el motivo, y el total vuelve a su valor. Sin
	// esto el cliente vería un descuento que el servidor después le va a negar.
	const codigoAplicado = coupon?.valid ? coupon.code ?? null : null;
	useEffect(() => {
		if (!codigoAplicado) return;
		applyCoupon(codigoAplicado, true);
		// También al cambiar el carrito: con otros productos puede pasar a ganar
		// el descuento por sumar productos.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [method, totalAmount]);

	// --- Vuelta desde el mail de carrito abandonado ---
	// El cupón viene preparado por la página de recuperación. Se preselecciona
	// transferencia (es el único método con el que vale) y se aplica solo: el
	// cliente recién acá se entera de cuánto es el descuento.
	const [recuperado, setRecuperado] = useState<{ percent: number; expiresAt: string | null } | null>(null);
	const cuponPrecargado = useRef(false);
	useEffect(() => {
		if (cuponPrecargado.current || cartItems.length === 0) return;
		const c = leerCuponRecuperado();
		if (!c) return;
		cuponPrecargado.current = true;
		const soloTransferencia =
			c.payment_methods.length > 0 && !c.payment_methods.includes('mercadopago');
		if (soloTransferencia) setMethod('transfer');
		setCouponInput(c.code);
		setRecuperado({ percent: c.percent, expiresAt: c.expires_at });
		// Un respiro para que el método ya esté seteado cuando se valide.
		const t = setTimeout(() => applyCoupon(c.code, true), 250);
		return () => clearTimeout(t);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [cartItems.length]);

	// Sincronizamos el label con el resumen lateral.
	const setShippingLabel = useCheckoutShippingStore(s => s.setShippingLabel);
	const setSummary = useCheckoutShippingStore(s => s.setSummary);
	const resetShippingLabel = useCheckoutShippingStore(s => s.reset);

	// Empujamos el desglose real (envío, descuento, total) al resumen lateral para
	// que ItemsCheckout muestre exactamente lo que se va a cobrar.
	useEffect(() => {
		setSummary({
			shippingUsd: effectiveShippingUsd,
			discountUsd,
			couponCode: coupon?.valid ? coupon.code ?? null : null,
			grandTotalUsd,
			couponActive,
		});
	}, [setSummary, effectiveShippingUsd, discountUsd, coupon, grandTotalUsd, couponActive]);
	// Resumen de envío: MISMO texto en el checkout, en el resumen lateral, en la
	// página de gracias y en los mails.
	const shippingInfo = shippingSummary({
		zone: shippingZone,
		barrio: form.barrio.trim() || null,
		department: form.state || null,
		costUsd: effectiveShippingUsd,
		freeByThreshold: qualifiesForFree,
		freeMinUsd: shippingRates.free_min_usd,
		freeByCoupon: couponFreeShipping === true,
	});

	useEffect(() => {
		setShippingLabel(shippingInfo.label);
		return () => resetShippingLabel();
	}, [shippingInfo.label, setShippingLabel, resetShippingLabel]);

	// En Montevideo la ciudad es Montevideo; en el resto la escribe el cliente.
	// Al cambiar de departamento se limpian barrio y ciudad: "Las Piedras" no
	// puede quedar como ciudad de un pedido a Rocha.
	const setDepartment = (state: string) =>
		setForm(f => ({
			...f,
			state,
			barrio: isLocalDelivery(zoneForDepartment(state)) ? f.barrio : '',
			city: state === 'Montevideo' ? 'Montevideo' : f.state === state ? f.city : '',
		}));

	// Registro del "llegó al checkout": guardamos contacto + foto del carrito
	// apenas el cliente tiene datos cargados. Sirve para el panel de clientes
	// (los "casi compran"). Se marca como convertido solo si termina comprando.
	// Best-effort y con respiro: si falla, la compra sigue igual.
	useEffect(() => {
		if (!session?.user?.id) return;
		if (cartItems.length === 0) return;
		if (!form.email && !form.phone) return;
		const t = setTimeout(() => {
			trackCheckoutLead({
				email: form.email,
				phone: form.phone,
				fullName: form.fullName,
				// variantId: lo necesita el link "Retomar mi compra" del mail para rearmar el carrito.
				cart: cartItems.map(i => ({
					variantId: i.variantId,
					name: i.name,
					image: i.image,
					quantity: i.quantity,
					price: i.price,
				})),
				total: totalAmount,
				anonId: getCartAnonId(),
				shippingZone: shippingZone,
				shippingDepartment: form.state || null,
			});
		}, 1500);
		return () => clearTimeout(t);
	}, [
		session?.user?.id,
		cartItems,
		form.email,
		form.phone,
		form.fullName,
		totalAmount,
		shippingZone,
		form.state,
	]);

	// Prefill datos del cliente desde la tabla customers (persistente entre
	// compras): nombre, teléfono y email se cargan al loguearse.
	useEffect(() => {
		if (!session?.user?.id) return;
		(async () => {
			try {
				// `as any`: types.ts no tiene document_ci (columna nueva).
				const { data } = await (supabase as any)
					.from('customers')
					.select('full_name, phone, email, document_ci')
					.eq('user_id', session.user.id)
					.maybeSingle();
				if (data) {
					setForm(f => ({
						...f,
						fullName: data.full_name ?? f.fullName,
						phone: data.phone ?? f.phone,
						email: data.email ?? session.user.email ?? f.email,
						ci: data.document_ci ?? f.ci,
					}));
				} else if (session.user.email) {
					setForm(f => ({ ...f, email: session.user.email ?? '' }));
				}
			} catch (e) {
				console.warn('prefill customer:', e);
			}
		})();
	}, [session?.user?.id, session?.user?.email]);

	useEffect(() => {
		(async () => {
			try {
				const map = await getAppSettings();
				setTransferInfo((map.get('payment_transfer_info') as TransferInfo) ?? {});
				setDepositInfo((map.get('payment_deposit_info') as DepositInfo) ?? {});
				setInvoiceCfg({ ...INVOICE_CFG_OFF, ...((map.get('invoice_config') as Partial<typeof INVOICE_CFG_OFF>) ?? {}) });
			} catch (e) {
				console.warn('settings load:', e);
			}
		})();
	}, []);

	const onSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!form.fullName.trim()) {
			toast.error('Ingresá tu nombre completo');
			return;
		}
		const phoneDigits = form.phone.replace(/\D/g, '');
		if (phoneDigits.length < 8) {
			toast.error('Ingresá un teléfono válido (mín. 8 dígitos)');
			return;
		}
		if (!form.email.trim() || !/^.+@.+\..+$/.test(form.email)) {
			toast.error('Ingresá un email válido');
			return;
		}
		if (!form.state) {
			toast.error('Elegí el departamento de destino');
			return;
		}
		if (localDelivery && !form.barrio.trim()) {
			toast.error('Ingresá tu barrio');
			return;
		}
		if (!form.line1 || !form.city) {
			toast.error('Completá la dirección de envío');
			return;
		}
		if (ciRequired && !isValidCI(form.ci)) {
			toast.error(form.ci.trim() ? 'La cédula no es válida: revisá el número' : 'Ingresá tu cédula: DGI la exige en compras de este monto');
			return;
		}
		// Factura con RUT: si la pidió, los datos fiscales tienen que estar. El
		// servidor lo vuelve a validar; esto es para no hacerle esperar el viaje.
		if (wantsInvoice && !invoiceOk) {
			toast.error(
				!rutOk
					? 'El RUT tiene que tener 12 dígitos'
					: 'Completá razón social y domicilio fiscal para la factura'
			);
			return;
		}
		// Pago combinado: el reparto tiene que cubrir el total EXACTO del momento.
		if (esHibrido && !splitOk) {
			toast.error(
				nMp <= 0 || nTr <= 0
					? 'Cargá un monto en los dos medios de pago'
					: faltaSplit > 0
					? `Faltan ${formatPrice(faltaSplit)} para cubrir el total`
					: `Los montos se pasan por ${formatPrice(Math.abs(faltaSplit))}`
			);
			return;
		}

		setSubmitting(true);
		try {
			// El pedido necesita un dueño: con cuenta es el cliente logueado; sin
			// cuenta se abre una sesión de invitado y su ficha de cliente con los
			// datos del formulario (de ahí salen los mails del pedido).
			await ensureBuyerSession({
				fullName: form.fullName,
				phone: form.phone,
				email: form.email,
				documentCi: ciRequired || form.ci.trim() ? form.ci : undefined,
			});
			// 1. Validar stock real contra CDR (sólo para los items CDR: los
			// productos manuales con pago online no están en el WS de CDR, su stock
			// es el de la base y lo validan place_cdr_order / mp-create-preference).
			// IMPORTANTE: si el WS responde error o "sin stock" para todos los items,
			// no bloqueamos la compra. Logueamos para debug y avisamos al cliente que
			// confirmaremos el stock por WhatsApp. Esto evita perder ventas cuando el
			// SOAP de CDR está inestable o devuelve códigos que no matchean.
			const codes = cartItems
				.filter(i => i.source === 'cdr')
				.map(i => i.externalCode!)
				.filter(Boolean);
			const qtyMap: Record<string, number> = {};
			for (const it of cartItems) {
				if (it.source !== 'cdr' || !it.externalCode) continue;
				qtyMap[it.externalCode] = (qtyMap[it.externalCode] ?? 0) + it.quantity;
			}
			// El edge function ya combina SOAP CDR + fallback a variants.stock,
			// así que confiamos en su resultado. Si "ok" es false, bloqueamos
			// con el detalle de los códigos sin stock.
			if (codes.length > 0) {
				try {
					const stockRes = await checkCdrStock(codes, qtyMap);
					if (!stockRes.ok) {
						const all = [...stockRes.insufficient, ...stockRes.missing];
						console.warn('[checkout] CDR stock check no-ok:', stockRes);
						// Mapeamos códigos → nombres para que el toast sea útil al cliente.
						const namesByCode = new Map(
							cartItems
								.filter(i => i.externalCode)
								.map(i => [i.externalCode!, i.name])
						);
						const names = all.map(c => namesByCode.get(c) ?? c);
						toast.error(`Sin stock: ${names.join(', ')}`);
						setSubmitting(false);
						return;
					}
				} catch (stockErr) {
					// El edge function devolvió 5xx (red caída, etc.). En este caso no
					// pudimos validar nada — bloqueamos para evitar oversell y pedimos
					// reintentar.
					console.warn('[checkout] CDR stock check failed:', stockErr);
					toast.error(
						'No pudimos verificar disponibilidad. Reintentá en unos segundos.'
					);
					setSubmitting(false);
					return;
				}
			}

			if (method === 'mercadopago') {
				const items: CartItemForMP[] = cartItems.map(i => ({
					// null en los manuales: la edge function resuelve origen y precio
					// por variant_id contra la base.
					external_code: i.externalCode ?? null,
					variant_id: i.variantId,
					quantity: i.quantity,
					title: i.name,
					unit_price_usd: i.price,
					is_extra: i.isExtra === true,
					extra_source: i.isExtra ? i.extraSource ?? null : null,
				}));
				const res = await createMpPreference({
					items,
					address: {
						line1: form.line1,
						line2: form.line2,
						city: form.city,
						state: form.state,
						postal_code: form.postalCode,
						country: form.country,
					},
					customer_email: form.email,
					customer_name: form.fullName,
					// El costo del envío NO se manda: lo calcula el servidor a partir
					// del departamento.
					// quoteShipping nunca devuelve 'metropolitana' (sólo órdenes viejas).
					shipping_zone: (shippingZone as 'montevideo' | 'canelones' | 'interior' | null) ?? undefined,
					shipping_barrio: form.barrio.trim() || undefined,
					shipping_department: form.state,
					coupon_code: coupon?.valid ? coupon.code : undefined,
					invoice: datosFactura(),
				});
				// Moneda de la factura: la orden ya existe; si no se pudo guardar, la
				// compra sigue igual (el admin la puede elegir al facturar).
				try {
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					await (supabase as any).rpc('set_order_invoice_currency', {
						p_order_id: res.order_id,
						p_currency: invoiceCurrency,
					});
				} catch (curErr) {
					console.warn('moneda de la factura:', curErr);
				}
				// NO limpiamos el carrito acá. Si limpiáramos antes del redirect,
				// la CheckoutPage re-renderizaría mostrando "carrito vacío" por una
				// fracción de segundo. El carrito se limpia en ThankyouPage cuando
				// el usuario vuelva exitosamente desde MP.
				if (coupon?.valid) forgetClaimedCoupon(coupon.code);
				window.location.href = res.init_point;
				return;
			}

			// Método manual: creamos la orden vía RPC place_cdr_order, que valida
			// stock, crea address+order+items y RESERVA el stock de forma atómica.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const { data: orderIdData, error: rpcErr } = await (supabase as any).rpc('place_cdr_order', {
				p_items: cartItems.map(i => ({
					variant_id: i.variantId,
					quantity: i.quantity,
					price: i.price,
					// Atribución del módulo de extras (no afecta el cobro).
					is_extra: i.isExtra === true,
					extra_source: i.isExtra ? i.extraSource ?? null : null,
				})),
				p_total: grandTotalUsd,
				p_address: {
					address_line1: form.line1,
					address_line2: form.line2 || null,
					city: form.city,
					state: form.state,
					postal_code: form.postalCode,
					country: form.country,
				},
				p_payment_method: method,
				p_shipping_zone: shippingZone,
				p_shipping_barrio: form.barrio.trim() || null,
				p_shipping_department: form.state,
				// null = el servidor calcula el envío desde el departamento.
				p_shipping_cost_usd: null,
					p_coupon_code: coupon?.valid ? coupon.code : null,
				// La moneda de la factura viaja siempre (pida o no factura con RUT).
				p_invoice: { ...(datosFactura() ?? { requested: false }), currency: invoiceCurrency },
				// El servidor revalida que el reparto cubra el total que ÉL calcula:
				// si el cliente sumó un extra y no se recalculó, la orden no entra.
				p_payment_split: esHibrido
					? { mercadopago: nMp, transfer: nTr, card: hybridCardEfectiva }
					: null,
			});
			if (rpcErr) throw new Error(rpcErr.message);
			const orderId = orderIdData as number;
			if (coupon?.valid) forgetClaimedCoupon(coupon.code);

			// --- Tarjeta por Getnet: la orden ya existe; se pide la sesión de pago y
			// se manda al cliente a pagar. Si no se pudo abrir, el servidor ya canceló
			// la orden: el cliente sigue acá con su carrito y elige otro medio. ---
			if (method === 'placetopay') {
				const ses = await createPlacetopaySession(orderId);
				guardarCuponRecuperado(null);
				window.location.href = ses.process_url;
				return;
			}

			// Transferencia Y depósito: le mandamos al comprador los datos para pagar
			// (y al admin el aviso de pedido pendiente). Antes esto sólo corría para
			// 'transfer', así que quien elegía depósito no recibía ningún mail.
			// No bloqueamos el checkout si el mail falla — el cliente igual ve los
			// datos en /thank-you.
			if (method === 'transfer' || method === 'deposit' || esHibrido) {
				try {
					await sendPaymentInstructionsEmail(orderId);
				} catch (mailErr) {
					console.warn('No se pudo enviar el mail con los datos de pago:', mailErr);
				}
			}

			// --- Pago combinado: falta cobrar la parte de MercadoPago ---
			// La orden ya existe y reservó el stock; acá sólo se pide la preferencia
			// por el monto de esa parte y se manda al cliente a pagarla. El mail con
			// los datos de la transferencia ya salió arriba.
			if (esHibrido && hybridCardEfectiva === 'placetopay') {
				// Parte con tarjeta por Getnet: misma idea, se pide la sesión sólo por
				// ese monto. Si no abre, el pedido queda vivo (stock reservado y datos
				// de la transferencia ya enviados) y se reintenta desde la página de gracias.
				guardarCuponRecuperado(null);
				try {
					const ses = await createPlacetopaySession(orderId);
					window.location.href = ses.process_url;
					return;
				} catch (ptpErr) {
					console.warn('sesión Getnet del pago combinado:', ptpErr);
					toast.error(
						'Registramos tu pedido, pero no pudimos abrir el pago con tarjeta. Podés reintentarlo desde la próxima pantalla.'
					);
					navigate(`/checkout/${orderId}/thank-you?pago=tarjeta`);
					return;
				}
			}
			if (esHibrido) {
				guardarCuponRecuperado(null);
				try {
					const pref = await createMpPreference({
						existing_order_id: orderId,
						amount_usd: nMp,
					});
					window.location.href = pref.init_point;
					return;
				} catch (mpErr) {
					// La orden quedó creada y con el stock reservado: no se pierde nada.
					console.warn('preferencia MP del pago combinado:', mpErr);
					toast.error(
						'Registramos tu pedido, pero no pudimos abrir MercadoPago. Te contactamos para completarlo.'
					);
					navigate(`/checkout/${orderId}/thank-you?status=pending`);
					return;
				}
			}

			// El cleanCart sucede en ThankyouPage al montar; así evitamos el
			// flash de "carrito vacío" durante el navigate.
			// El cupón de recuperación ya se consumió: se limpia para que no se
			// vuelva a preaplicar en la próxima compra.
			guardarCuponRecuperado(null);

			toast.success('Pedido registrado. Te avisamos cuando confirmemos el pago.');
			navigate(`/checkout/${orderId}/thank-you?status=pending`);
		} catch (err) {
			toast.error((err as Error).message);
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<>
			{submitting && <CheckoutSubmittingOverlay method={method} />}
			<form className='flex flex-col gap-6' onSubmit={onSubmit}>
				{/* Sin cuenta se compra igual; iniciar sesión es opcional. */}
				{!accountSession && (
					<p className='rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-ink-700'>
						¿Ya tenés cuenta?{' '}
						<Link to='/login?next=/checkout' className='font-semibold text-ink-900 underline'>
							Iniciá sesión
						</Link>{' '}
						para usar tus datos guardados. Si no, completá tus datos y comprá sin registrarte.
					</p>
				)}
				{/* Vuelta desde el mail de recuperación: acá se revela el descuento. */}
				{recuperado && (
					<div
						className={`rounded-xl border p-4 ${
							coupon?.valid
								? 'border-emerald-300 bg-emerald-50'
								: 'border-amber-300 bg-amber-50'
						}`}
					>
						<p className='text-sm font-bold text-ink-900'>
							{coupon?.valid
								? `¡Listo! Tenés ${recuperado.percent}% de descuento en esta compra`
								: `Tu descuento del ${recuperado.percent}% está reservado`}
						</p>
						<p className='mt-1 text-[13px] leading-relaxed text-ink-700'>
							Es de <b>un solo uso</b> y sólo para tu cuenta. Se aplica{' '}
							<b>únicamente pagando por transferencia bancaria</b>: si elegís otro
							medio de pago, el pedido se toma sin descuento.
						</p>
						{discountUsd > 0 && (
							<p className='mt-2 text-sm font-semibold text-emerald-800'>
								Ahorrás {formatMoney(discountUsd)} — pagás{' '}
								{formatMoney(grandTotalUsd)} en vez de{' '}
								{formatMoney(bundle.listSubtotal + effectiveShippingUsd)}
							</p>
						)}
						{recuperado.expiresAt && (
							<p className='mt-1 text-[11px] text-ink-500'>
								Válido hasta el{' '}
								{new Date(recuperado.expiresAt).toLocaleString('es-UY', {
									day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit',
								})}
								.
							</p>
						)}
					</div>
				)}

				<section className='space-y-3'>
					<h3 className='text-lg font-semibold'>Datos de contacto</h3>
				<input
					className='border rounded p-2 w-full invalid:border-rose-400'
					placeholder='Nombre completo *'
					value={form.fullName}
					onChange={e => setForm({ ...form, fullName: e.target.value })}
					required
					minLength={2}
				/>
				<input
					type='email'
					className='border rounded p-2 w-full invalid:border-rose-400'
					placeholder='Email *'
					value={form.email}
					onChange={e => setForm({ ...form, email: e.target.value })}
					required
				/>
				<input
					type='tel'
					inputMode='tel'
					className='border rounded p-2 w-full invalid:border-rose-400'
					placeholder='Teléfono * (ej: 098 732 327)'
					value={form.phone}
					onChange={e => setForm({ ...form, phone: e.target.value })}
					required
					minLength={8}
				/>
				{ciRequired && (
					<div>
						<input
							inputMode='numeric'
							className='border rounded p-2 w-full invalid:border-rose-400'
							placeholder='Cédula de identidad * (ej: 1.234.567-2)'
							value={form.ci}
							onChange={e => setForm({ ...form, ci: e.target.value })}
							required
						/>
						<p className='mt-1 text-xs text-ink-500'>
							En compras de este monto DGI exige la cédula para la factura.
						</p>
					</div>
				)}
			</section>

			<section className='space-y-3'>
				<h3 className='text-lg font-semibold'>Dirección de envío</h3>
				<input
					className='border rounded p-2 w-full'
					placeholder='Calle y número'
					value={form.line1}
					onChange={e => setForm({ ...form, line1: e.target.value })}
					required
				/>
				<input
					className='border rounded p-2 w-full'
					placeholder='Apartamento / referencias (opcional)'
					value={form.line2}
					onChange={e => setForm({ ...form, line2: e.target.value })}
				/>
				<select
					className='border rounded p-2 w-full bg-white'
					value={form.state}
					onChange={e => setDepartment(e.target.value)}
					aria-label='Departamento'
					required
				>
					<option value=''>Departamento *</option>
					{URUGUAY_DEPARTMENTS.map(d => (
						<option key={d} value={d}>
							{d}
						</option>
					))}
				</select>
				{localDelivery && (
					<input
						className='border rounded p-2 w-full'
						placeholder={shippingZone === 'canelones' ? 'Barrio / localidad *' : 'Barrio *'}
						value={form.barrio}
						onChange={e => setForm({ ...form, barrio: e.target.value })}
						required
					/>
				)}

				{/* Costo y plazo según el departamento elegido. */}
				{localDelivery && (
					<div className='flex items-start gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md p-2'>
						<HiOutlineCheckCircle size={16} className='mt-0.5 shrink-0' />
						<div>
							<p>
								Envío a domicilio en <b>{form.state}</b>:{' '}
								<b>{qualifiesForFree ? 'gratis' : formatPrice(quote.baseUsd)}</b>
							</p>
							<p>{deliveryEtaText(shippingRates.same_day_cutoff_hour)}</p>
						</div>
					</div>
				)}
				{shippingZone === 'interior' && (
					<div className='flex items-center gap-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md p-2'>
						<HiOutlineTruck size={16} className='shrink-0' />
						<span>
							Envío al interior por <b>DAC</b>. El costo lo abonás al retirar en la
							agencia.
						</span>
					</div>
				)}

				<div className='grid grid-cols-2 gap-3'>
					{form.state === 'Montevideo' ? (
						// En Montevideo la ciudad es fija (Montevideo).
						<input
							className='border rounded p-2 bg-ink-50'
							value='Montevideo'
							readOnly
							aria-label='Ciudad'
						/>
					) : (
						<input
							className='border rounded p-2'
							placeholder='Ciudad / localidad'
							value={form.city}
							onChange={e => setForm({ ...form, city: e.target.value })}
							required
						/>
					)}
					<input
						className='border rounded p-2'
						placeholder='Código postal (opcional)'
						value={form.postalCode}
						onChange={e => setForm({ ...form, postalCode: e.target.value })}
					/>
					<input
						className='border rounded p-2 bg-ink-50'
						value={form.country}
						readOnly
					/>
				</div>
			</section>

			{/* Factura con RUT. Los campos son los que pide DGI para una e-Factura:
			    sin RUT, razón social y domicilio fiscal el comprobante no se puede
			    emitir, así que son obligatorios apenas se tilda la casilla. */}
			<section className='space-y-3'>
				{/* Moneda de la factura (ticket o e-Factura): la elige el cliente. */}
				<div className='space-y-1.5'>
					<span className='block font-medium'>¿En qué moneda querés la factura?</span>
					<div className='flex flex-wrap gap-2'>
						{(
							[
								['UYU', 'Pesos uruguayos'],
								['USD', 'Dólares'],
							] as const
						).map(([val, label]) => (
							<label
								key={val}
								className={`flex cursor-pointer items-center gap-2 rounded border px-3 py-2 text-sm ${
									invoiceCurrency === val ? 'border-brand-400 bg-brand-50/50 font-semibold' : ''
								}`}
							>
								<input
									type='radio'
									name='invoiceCurrency'
									value={val}
									checked={invoiceCurrency === val}
									onChange={() => setInvoiceCurrencyPicked(val)}
								/>
								{label}
							</label>
						))}
					</div>
					{invoiceCurrency === 'UYU' && (
						<span className='block text-xs text-ink-500'>
							{totalUyu !== null
								? `Tu factura sale por UYU ${totalUyu.toLocaleString('es-UY')} (al dólar BROU de hoy). `
								: 'Se factura en pesos al dólar BROU del día de la compra. '}
							{method === 'mercadopago'
								? 'MercadoPago cobra en pesos.'
								: 'El pago se hace en dólares; sólo la factura va en pesos.'}
						</span>
					)}
					{invoiceCurrency === 'USD' && method === 'mercadopago' && (
						<span className='block text-xs text-ink-500'>
							MercadoPago cobra en pesos; la factura sale en dólares.
						</span>
					)}
				</div>

				<label className='flex items-start gap-2 cursor-pointer'>
					<input
						type='checkbox'
						checked={wantsInvoice}
						onChange={e => setWantsInvoice(e.target.checked)}
						className='mt-1'
					/>
					<span>
						<span className='block font-medium'>Necesito factura con RUT</span>
						<span className='block text-xs text-ink-500'>
							Para empresas. Si no la pedís, te emitimos un ticket a consumidor final.
						</span>
					</span>
				</label>

				{wantsInvoice && (
					<div className='space-y-3 rounded-lg border border-ink-200 bg-ink-50/60 p-4'>
						<div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									RUT *
								</span>
								<input
									className={`w-full rounded border p-2 ${
										invoice.rut && !rutOk ? 'border-rose-400' : ''
									}`}
									placeholder='12 dígitos'
									inputMode='numeric'
									value={invoice.rut}
									onChange={e => setInvoice({ ...invoice, rut: e.target.value })}
								/>
								{invoice.rut && !rutOk && (
									<span className='mt-1 block text-[11px] text-rose-600'>
										El RUT tiene 12 dígitos (van {rutDigits.length}).
									</span>
								)}
							</label>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Razón social *
								</span>
								<input
									className='w-full rounded border p-2'
									placeholder='Como figura en DGI'
									value={invoice.businessName}
									onChange={e =>
										setInvoice({ ...invoice, businessName: e.target.value })
									}
								/>
							</label>
							<label className='block sm:col-span-2'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Domicilio fiscal *
								</span>
								<input
									className='w-full rounded border p-2'
									placeholder='Calle y número'
									value={invoice.address}
									onChange={e => setInvoice({ ...invoice, address: e.target.value })}
								/>
							</label>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Localidad
								</span>
								<input
									className='w-full rounded border p-2'
									value={invoice.city}
									onChange={e => setInvoice({ ...invoice, city: e.target.value })}
								/>
							</label>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Departamento
								</span>
								<input
									className='w-full rounded border p-2'
									value={invoice.state}
									onChange={e => setInvoice({ ...invoice, state: e.target.value })}
								/>
							</label>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Nombre comercial
								</span>
								<input
									className='w-full rounded border p-2'
									placeholder='Opcional'
									value={invoice.tradeName}
									onChange={e =>
										setInvoice({ ...invoice, tradeName: e.target.value })
									}
								/>
							</label>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Mail para la factura
								</span>
								<input
									type='email'
									className='w-full rounded border p-2'
									placeholder={form.email || 'Opcional'}
									value={invoice.email}
									onChange={e => setInvoice({ ...invoice, email: e.target.value })}
								/>
							</label>
						</div>
						<p className='text-[11px] text-ink-500'>
							* Obligatorios. Sin estos datos no podemos emitir la factura.
						</p>
					</div>
				)}
			</section>

			<section className='space-y-3'>
				<h3 className='text-lg font-semibold'>Método de pago</h3>
				<div className='space-y-2'>
					{/* Tarjeta por Getnet PRIMERA y marcada por defecto: es el medio con
					    menos comisión, así que es el que se incentiva. */}
					{showPlacetopay && (
						<label
							className={`flex items-center gap-2 rounded border p-3 cursor-pointer ${
								method === 'placetopay' ? 'border-emerald-400 bg-emerald-50/40' : ''
							}`}
						>
							<input
								type='radio'
								name='method'
								value='placetopay'
								checked={method === 'placetopay'}
								onChange={() => setMethod('placetopay')}
							/>
							<span className='flex flex-1 flex-wrap items-center gap-x-2 gap-y-1'>
								<span className='font-medium'>Tarjeta de crédito o débito</span>
								{ptpInstallmentsNote && (
									<span className='inline-flex items-center rounded-full bg-[#ec0000] px-2.5 py-1 text-xs font-bold tracking-tight text-white shadow-sm'>
										{ptpInstallmentsNote}
									</span>
								)}
								{ptpMode === 'admins' && (
									<span className='rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800'>
										Sólo admins · prueba
									</span>
								)}
							</span>
							<span
								className='inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700'
								title='Pago procesado por Getnet en un entorno seguro'
							>
								<HiOutlineCheckCircle className='h-4 w-4' />
								Pago seguro
							</span>
						</label>
					)}
					<label className='flex items-center gap-2 border rounded p-3 cursor-pointer'>
						<input
							type='radio'
							name='method'
							value='mercadopago'
							checked={method === 'mercadopago'}
							onChange={() => setMethod('mercadopago')}
						/>
						<span className='font-medium'>MercadoPago (tarjeta, débito, Abitab)</span>
					</label>
					<label className='flex items-center gap-2 border rounded p-3 cursor-pointer'>
						<input
							type='radio'
							name='method'
							value='transfer'
							checked={method === 'transfer'}
							onChange={() => setMethod('transfer')}
						/>
						<span className='font-medium'>Transferencia bancaria</span>
					</label>
					<label className='flex items-center gap-2 border rounded p-3 cursor-pointer'>
						<input
							type='radio'
							name='method'
							value='deposit'
							checked={method === 'deposit'}
							onChange={() => setMethod('deposit')}
						/>
						<span className='font-medium'>Depósito en redes (Abitab / Redpagos)</span>
					</label>

					{/* Pago combinado: para cuando la tarjeta no cubre todo el pedido. */}
					<label
						className={`flex items-start gap-2 rounded border p-3 cursor-pointer ${
							esHibrido ? 'border-brand-400 bg-brand-50/50' : ''
						}`}
					>
						<input
							type='checkbox'
							checked={esHibrido}
							onChange={e => {
								setMethod(
									e.target.checked
										? 'hybrid'
										: showPlacetopay
										? 'placetopay'
										: 'mercadopago'
								);
								// Getnet primero si está disponible (menos comisión).
								setHybridCard(showPlacetopay ? 'placetopay' : 'mercadopago');
								setSplitMp('');
								setSplitTr('');
							}}
							className='mt-1'
						/>
						<span>
							<span className='block font-medium'>
								Pago combinado: tarjeta + transferencia
							</span>
							<span className='block text-xs text-ink-500'>
								Pagás una parte con tarjeta y el resto por transferencia.
							</span>
						</span>
					</label>
				</div>

				{esHibrido && (
					<div className='space-y-3 rounded-lg border border-brand-200 bg-brand-50/40 p-4'>
						<p className='text-sm text-ink-700'>
							Repartí el total de <b>{formatPrice(grandTotalUsd)}</b> entre los dos
							medios. Completá uno y el otro se calcula solo.
						</p>

						{showPlacetopay && (
							<div className='space-y-1.5'>
								<span className='block text-xs font-semibold text-ink-700'>
									La parte con tarjeta la pagás con:
								</span>
								<div className='flex flex-wrap gap-2'>
									{(
										[
											['placetopay', 'Tarjeta de crédito o débito'],
											['mercadopago', 'MercadoPago'],
										] as const
									).map(([val, label]) => (
										<label
											key={val}
											className={`flex cursor-pointer items-center gap-2 rounded border bg-white px-3 py-2 text-sm ${
												hybridCardEfectiva === val ? 'border-brand-400 font-semibold' : ''
											}`}
										>
											<input
												type='radio'
												name='hybridCard'
												value={val}
												checked={hybridCardEfectiva === val}
												onChange={() => setHybridCard(val)}
											/>
											{label}
										</label>
									))}
								</div>
							</div>
						)}

						<div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Con {hybridCardLabel} (USD)
								</span>
								<input
									type='text'
									inputMode='decimal'
									className='w-full rounded border p-2'
									placeholder='0,00'
									value={splitMp}
									onChange={e => setSplitMp(e.target.value.replace(/[^\d.,]/g, ''))}
									onBlur={() => completarResto('mp')}
								/>
							</label>
							<label className='block'>
								<span className='mb-1 block text-xs font-semibold text-ink-700'>
									Por transferencia (USD)
								</span>
								<input
									type='text'
									inputMode='decimal'
									className='w-full rounded border p-2'
									placeholder='0,00'
									value={splitTr}
									onChange={e => setSplitTr(e.target.value.replace(/[^\d.,]/g, ''))}
									onBlur={() => completarResto('tr')}
								/>
							</label>
						</div>

						{/* Estado del reparto, siempre a la vista. */}
						{splitOk ? (
							<p className='rounded-md bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800'>
								✓ El reparto cubre el total: {formatPrice(nMp)} con {hybridCardLabel} y{' '}
								{formatPrice(nTr)} por transferencia.
							</p>
						) : (
							<p className='rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800'>
								{nMp <= 0 || nTr <= 0
									? 'Cargá un monto en los dos medios para continuar.'
									: faltaSplit > 0
									? `Faltan ${formatPrice(faltaSplit)} para llegar al total.`
									: `Te estás pasando por ${formatPrice(Math.abs(faltaSplit))}.`}
							</p>
						)}

						<p className='text-xs text-ink-600'>
							Tu pedido queda <b>reservado 24 horas</b> y se procesa cuando estén
							acreditados los dos pagos. Después de confirmar te mostramos los datos
							para la transferencia y te llevamos a pagar la parte con{' '}
							{hybridCardEfectiva === 'placetopay' ? 'tarjeta' : 'MercadoPago'}.
						</p>
					</div>
				)}

				{(method === 'transfer' || esHibrido) && (
					<div className='bg-gray-50 p-3 rounded text-sm space-y-2'>
						<div className='flex items-center justify-between rounded-md bg-emerald-50 border border-emerald-200 px-3 py-2'>
							<span className='font-semibold text-emerald-800'>
								{esHibrido ? 'A transferir (parte del pago)' : 'Monto a transferir'}
							</span>
							<span className='text-right'>
								<span className='block font-bold text-base text-ink-900'>
									{formatPrice(esHibrido ? nTr : grandTotalUsd)}
								</span>
								{montoTransferUyu !== null && (
									<span className='block text-[11px] text-emerald-700'>
										≈ UYU {montoTransferUyu.toLocaleString('es-UY')} (al dólar BROU de hoy)
									</span>
								)}
							</span>
						</div>
						{transferInfo.banco && (
							<p><strong>Banco:</strong> {transferInfo.banco}</p>
						)}
						{transferInfo.titular && (
							<p><strong>Titular:</strong> {transferInfo.titular}</p>
						)}
						{transferInfo.rut && (
							<p><strong>RUT:</strong> {transferInfo.rut}</p>
						)}
						{transferInfo.moneda && (
							<p><strong>Moneda:</strong> {transferInfo.moneda}</p>
						)}
						{(transferInfo.cuenta_santander || transferInfo.sucursal_santander) && (
							<div className='border-t border-gray-200 pt-2 mt-2'>
								<p className='font-semibold text-xs uppercase text-gray-600 mb-1'>
									Dentro de Santander
								</p>
								{transferInfo.cuenta_santander && (
									<p><strong>Cuenta:</strong> {transferInfo.cuenta_santander}</p>
								)}
								{transferInfo.sucursal_santander && (
									<p><strong>Sucursal:</strong> {transferInfo.sucursal_santander}</p>
								)}
							</div>
						)}
						{transferInfo.cuenta_externa && (
							<div className='border-t border-gray-200 pt-2 mt-2'>
								<p className='font-semibold text-xs uppercase text-gray-600 mb-1'>
									Desde otros bancos
								</p>
								<p><strong>Cuenta:</strong> {transferInfo.cuenta_externa}</p>
							</div>
						)}
						<p className='pt-2 text-xs text-gray-600'>
							Vas a poder enviarnos el comprobante después de confirmar el pedido (subiéndolo, por mail o WhatsApp).
						</p>
					</div>
				)}

				{method === 'deposit' && (
					<div className='bg-gray-50 p-3 rounded text-sm space-y-1'>
						<p>
							<strong>Abitab:</strong> {depositInfo.abitab || '(configurar)'}
						</p>
						<p>
							<strong>Redpagos:</strong> {depositInfo.redpagos || '(configurar)'}
						</p>
						{depositInfo.instrucciones && (
							<p className='whitespace-pre-line'>{depositInfo.instrucciones}</p>
						)}
						<p className='pt-2 text-xs text-gray-600'>
							Vas a poder enviarnos el comprobante después de confirmar el pedido (subiéndolo, por mail o WhatsApp).
						</p>
					</div>
				)}
			</section>

			{/* Resumen (mobile) */}
			<div className='md:hidden'>
				<ItemsCheckout />
			</div>

{/* Cupon de descuento */}
				<div className='border-t border-ink-200 pt-3'>
					{!coupon?.valid ? (
						<div className='flex flex-col gap-1'>
							<label className='text-sm font-medium text-ink-700'>¿Tenés un código de descuento?</label>
							<div className='flex gap-2'>
								<input
									className='border rounded p-2 flex-1 uppercase'
									placeholder='Ingresá tu código'
									value={couponInput}
									onChange={e => setCouponInput(e.target.value.toUpperCase())}
									onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyCoupon(); } }}
								/>
								<button
									type='button'
									onClick={() => applyCoupon()}
									disabled={applyingCoupon || !couponInput.trim()}
									className='px-4 py-2 bg-stone-800 text-white rounded-md text-sm disabled:opacity-50'
								>
									{applyingCoupon ? '...' : 'Aplicar'}
								</button>
							</div>
							{couponMsg && <p className='text-xs text-rose-600'>{couponMsg}</p>}
							{welcomeCoupon && (
								<div className='mt-1 flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-2.5'>
									<p className='text-xs text-emerald-800'>
										🎁 Tenés tu cupón de bienvenida <b>{welcomeCoupon.code}</b> ({welcomeCoupon.percent}% OFF).
										<span className='block text-[11px] text-emerald-700/80'>
											{promoConditionsText({ ...welcomeCoupon, valid_days: null }).replace(' No acumulable.', '')}
										</span>
										{welcomeCoupon.expires_at && (
											<span className='block text-[11px] text-emerald-800'>
												Vence en <CouponCountdown expiresAt={welcomeCoupon.expires_at} />
											</span>
										)}
									</p>
									<button
										type='button'
										onClick={() => {
											setCouponInput(welcomeCoupon.code);
											applyCoupon(welcomeCoupon.code);
										}}
										disabled={applyingCoupon}
										className='shrink-0 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50'
									>
										Usarlo
									</button>
								</div>
							)}
							{reviewCoupon && !welcomeCoupon && (
								<div className='mt-1 flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-2.5'>
									<p className='text-xs text-emerald-800'>
										🎁 Tenés <b>{reviewCoupon.percent}% OFF</b> por tu reseña: <b>{reviewCoupon.code}</b>.
										<span className='block text-[11px] text-emerald-700/80'>Una sola vez. No acumulable.</span>
										{reviewCoupon.expires_at && (
											<span className='block text-[11px] text-emerald-800'>
												Vale hasta el {new Date(reviewCoupon.expires_at).toLocaleDateString('es-UY', { day: 'numeric', month: 'long' })}
											</span>
										)}
									</p>
									<button
										type='button'
										onClick={() => {
											setCouponInput(reviewCoupon.code);
											applyCoupon(reviewCoupon.code);
										}}
										disabled={applyingCoupon}
										className='shrink-0 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50'
									>
										Usarlo
									</button>
								</div>
							)}
						</div>
					) : (
						<div className='flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-md p-2.5'>
							<p className='text-sm text-emerald-800'>
								Cupón <b>{coupon.code}</b> aplicado
								{couponFreeShipping ? ' — envío gratis' : discountUsd > 0 ? ` — ${formatMoney(discountUsd)} off` : ''}
							</p>
							<button type='button' onClick={removeCoupon} className='text-xs font-semibold text-rose-600 hover:text-rose-800'>Quitar</button>
						</div>
					)}
				</div>

			<div className='space-y-1 border-t border-ink-200 pt-3'>
				<div className='flex items-center justify-between text-sm text-ink-600'>
					<span>Subtotal</span>
					<span>{formatMoney(bundle.listSubtotal)}</span>
				</div>
				{bundleUsd > 0 && (
					<div className='flex items-center justify-between text-sm text-emerald-700'>
						<span>Descuento por sumar productos ({bundle.bundlePct}%)</span>
						<span>- {formatMoney(bundleUsd)}</span>
					</div>
				)}
				<div className='flex items-center justify-between text-sm text-ink-600'>
					<span>
						Envío{shippingZone === 'interior' ? ' (DAC)' : ''}
					</span>
					<span>{shippingInfo.label}</span>
				</div>
				{shippingInfo.note && (
					<p className='text-[11px] text-ink-500'>{shippingInfo.note}</p>
				)}
				{freeShippingAppliesTo(shippingZone, shippingRates) &&
					!qualifiesForFree &&
					!couponFreeShipping && (
						<p className='text-[11px] text-amber-700'>
							Sumá USD {Math.ceil(shippingRates.free_min_usd - productsSubtotal)} más para
							obtener envío gratis en {form.state}.
						</p>
					)}
{discountUsd > 0 && (
						<div className='flex items-center justify-between text-sm text-emerald-700'>
							<span>Descuento ({coupon?.code})</span>
							<span>- {formatMoney(discountUsd)}</span>
						</div>
					)}
					{couponFreeShipping && (
						<div className='flex items-center justify-between text-sm text-emerald-700'>
							<span>Envío (cupón {coupon?.code})</span>
							<span>Gratis</span>
						</div>
					)}
				<div className='flex items-center justify-between gap-3 pt-2 border-t border-ink-100'>
					<p className='text-sm font-semibold text-gray-700'>Total a pagar</p>
					<div className='text-right'>
						<p className='font-bold text-lg'>{formatMoney(grandTotalUsd)}</p>
						{/* Tarjeta (Getnet) se cobra en dólares: el equivalente en pesos sólo para MP. */}
						{method === 'mercadopago' && totalUyu !== null && fx && (
							<p className='text-[11px] text-gray-500'>
								≈ UYU {totalUyu.toLocaleString('es-UY')}{' '}
								<span title={`Cotización: ${fx.rate.toFixed(2)} (${fx.source})`}>
									(al dólar BROU de hoy)
								</span>
							</p>
						)}
					</div>
				</div>
				{/* Factura en pesos con un cobro en dólares: que se vea en pesos qué
				    va a decir la factura, y que el pago sigue siendo en dólares. */}
				{invoiceCurrency === 'UYU' && method !== 'mercadopago' && totalUyu !== null && fx && (
					<div className='mt-2 rounded-md bg-sky-50 px-3 py-2 text-[12px] leading-relaxed text-sky-900'>
						<div className='flex items-center justify-between gap-3 font-semibold'>
							<span>Tu factura (en pesos)</span>
							<span className='tabular-nums'>UYU {totalUyu.toLocaleString('es-UY')}</span>
						</div>
						<p className='mt-0.5 text-sky-800'>
							Al dólar BROU de hoy ({fx.rate.toFixed(2)}). El pago se hace en dólares
							{esHibrido ? ' (tarjeta y transferencia)' : ''}: {formatMoney(grandTotalUsd)}.
						</p>
					</div>
				)}
			</div>

			<button
				type='submit'
				className='bg-black text-white py-3.5 font-bold tracking-wide rounded-md disabled:opacity-70'
				disabled={submitting}
			>
				{submitting
					? 'Procesando…'
					: method === 'mercadopago'
					? 'Pagar con MercadoPago'
					: method === 'placetopay'
					? 'Pagar con tarjeta'
					: 'Confirmar pedido'}
			</button>
			</form>
		</>
	);
};

const CheckoutSubmittingOverlay = ({ method }: { method: Method }) => {
	const message =
		method === 'mercadopago'
			? 'Te estamos redirigiendo a Mercado Pago…'
			: method === 'placetopay'
			? 'Te estamos llevando a la página de pago…'
			: 'Procesando tu pedido…';
	const sub =
		method === 'mercadopago' || method === 'placetopay'
			? 'No cierres ni recargues esta ventana.'
			: 'Estamos confirmando los datos. Esto demora unos segundos.';
	return (
		<div className='fixed inset-0 z-[100] bg-black/40 backdrop-blur-sm flex items-center justify-center animate-fade-in'>
			<div className='bg-white rounded-2xl shadow-2xl px-8 py-7 max-w-sm w-[90%] flex flex-col items-center gap-4'>
				<ImSpinner2 className='w-10 h-10 animate-spin text-brand-600' />
				<p className='text-base font-semibold text-ink-900 text-center'>
					{message}
				</p>
				<p className='text-xs text-ink-500 text-center leading-relaxed'>{sub}</p>
			</div>
		</div>
	);
};
