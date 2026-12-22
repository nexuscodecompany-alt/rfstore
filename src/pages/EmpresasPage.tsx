import { useRef, useState } from 'react';
import { useForm, ValidationError } from '@formspree/react';
import {
	HiOutlineChatBubbleLeftRight,
	HiOutlineDocumentText,
	HiOutlineComputerDesktop,
	HiOutlineTruck,
	HiOutlineShieldCheck,
	HiOutlineCheckCircle,
	HiOutlineTag,
	HiOutlineArrowPath,
} from 'react-icons/hi2';
import { MdLaptopMac, MdMonitor, MdOutlineChair, MdInventory2 } from 'react-icons/md';
import { FaWhatsapp } from 'react-icons/fa';
import WhatsAppButton from '../components/shared/WhatsAppButton';
import { ChristmasOrnaments } from '../components/shared/ChristmasDecor';

/**
 * /empresas — ventas a empresas (pedido del dueño 07/12/2026, según su boceto).
 * La consulta va por Formspree (el mismo formulario que Contacto: le llega al
 * mail de la tienda) o por WhatsApp. "Empresas que confían" queda afuera hasta
 * que el dueño confirme qué nombres puede mostrar.
 */

const WHATSAPP = '59898732327';
const waLink = (msg: string) => `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(msg)}`;

const QUE_COTIZAR = [
	{ t: 'Notebooks y PCs', d: 'Equipos para oficina, diseño o desarrollo, según el uso de cada puesto.', icon: MdLaptopMac },
	{ t: 'Monitores y accesorios', d: 'Monitores, teclados, mouse, auriculares, webcams y docks.', icon: MdMonitor },
	{ t: 'Puestos completos', d: 'Todo lo que necesita una persona para trabajar, listo para usar.', icon: MdOutlineChair },
	{ t: 'Compras por volumen', d: 'Precios especiales para equipar a todo el equipo o renovar el parque.', icon: MdInventory2 },
];

const AYUDA = [
	{ t: 'Asesoramiento personalizado', icon: HiOutlineChatBubbleLeftRight },
	{ t: 'Cotización a medida', icon: HiOutlineDocumentText },
	{ t: 'Precios preferenciales', icon: HiOutlineTag },
	{ t: 'Renovación tecnológica', icon: HiOutlineArrowPath },
	{ t: 'Preparación de equipos', icon: HiOutlineComputerDesktop },
	{ t: 'Coordinación de la entrega', icon: HiOutlineTruck },
	{ t: 'Gestión de garantías', icon: HiOutlineShieldCheck },
];

const input =
	'w-full rounded-lg border border-ink-200 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-brand-500 focus:ring-2 focus:ring-brand-200';

export const EmpresasPage = () => {
	const [state, handleSubmit] = useForm('mvgqddop');
	const [mensaje, setMensaje] = useState('');
	const formRef = useRef<HTMLDivElement>(null);

	const irAlFormulario = (item?: string) => {
		if (item) setMensaje(m => (m.trim() ? m : `Quiero cotizar: ${item}.\n`));
		formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	};

	return (
		<div className='space-y-16 pb-16'>
			{/* Hero */}
			<section className='relative overflow-hidden rounded-3xl bg-[#0b1630] px-6 py-14 text-white sm:px-12 sm:py-20'>
				<ChristmasOrnaments side='right' />
				<div
					aria-hidden
					className='pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-brand-600/40 blur-3xl'
				/>
				<div
					aria-hidden
					className='pointer-events-none absolute -bottom-32 right-24 h-72 w-72 rounded-full bg-sky-500/20 blur-3xl'
				/>
				<div className='relative grid items-center gap-10 lg:grid-cols-[1.2fr_1fr]'>
					<div>
						<p className='mb-4 text-xs font-semibold uppercase tracking-[0.2em] text-sky-300'>RF Store Empresas</p>
						<h1 className='text-3xl font-bold leading-tight sm:text-5xl'>Equipá tu empresa con RF Store</h1>
						<p className='mt-5 max-w-xl text-base text-white/80 sm:text-lg'>
							Notebooks, PCs, monitores y accesorios. Te ayudamos a elegir según el uso y el presupuesto.
						</p>
						<div className='mt-8 flex flex-col gap-3 sm:flex-row'>
							<button
								onClick={() => irAlFormulario()}
								className='rounded-lg bg-brand-600 px-6 py-3 text-sm font-semibold text-white transition hover:bg-brand-500'
							>
								Solicitar cotización
							</button>
							<a
								href={waLink('Hola RF Store! Quiero cotizar equipos para mi empresa.')}
								target='_blank'
								rel='noreferrer'
								className='inline-flex items-center justify-center gap-2 rounded-lg border border-white/40 px-6 py-3 text-sm font-semibold text-white transition hover:bg-white/10'
							>
								<FaWhatsapp size={18} /> Consultar por WhatsApp
							</a>
						</div>
					</div>
					<div className='mx-auto hidden w-full max-w-[300px] grid-cols-2 gap-3 lg:grid' aria-hidden>
						{[MdLaptopMac, MdMonitor, HiOutlineComputerDesktop, MdInventory2].map((Icon, i) => (
							<div
								key={i}
								className={`flex aspect-square items-center justify-center rounded-2xl border border-white/10 bg-white/5 ${
									i % 2 ? 'translate-y-6' : ''
								}`}
							>
								<Icon className='text-sky-300' size={44} />
							</div>
						))}
					</div>
				</div>
			</section>

			{/* Qué podés cotizar */}
			<section>
				<h2 className='text-2xl font-bold text-ink-900 sm:text-3xl'>Qué podés cotizar</h2>
				<div className='mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
					{QUE_COTIZAR.map(({ t, d, icon: Icon }) => (
						<button
							key={t}
							onClick={() => irAlFormulario(t)}
							className='group flex flex-col rounded-2xl border border-ink-200 bg-white p-5 text-left transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-card'
						>
							<span className='flex h-14 w-14 items-center justify-center rounded-xl bg-brand-50 text-brand-700 transition group-hover:bg-brand-600 group-hover:text-white'>
								<Icon size={30} />
							</span>
							<span className='mt-4 text-lg font-bold text-ink-900'>{t}</span>
							<span className='mt-1 text-sm text-ink-500'>{d}</span>
							<span className='mt-4 text-sm font-semibold text-brand-700'>Cotizar →</span>
						</button>
					))}
				</div>
			</section>

			{/* Cómo te ayudamos */}
			<section className='rounded-3xl bg-ink-50 px-4 py-8 sm:p-10'>
				<h2 className='text-center text-2xl font-bold text-ink-900 sm:text-3xl'>Cómo te ayudamos</h2>
				<ul className='mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-7'>
					{AYUDA.map(({ t, icon: Icon }) => (
						<li
							key={t}
							className='flex h-full flex-col items-center justify-center rounded-2xl bg-white px-3 py-6 text-center shadow-soft'
						>
							<span className='flex h-14 w-14 items-center justify-center rounded-full bg-brand-50 text-brand-600'>
								<Icon size={30} />
							</span>
							<span className='mt-3 text-sm font-semibold leading-snug text-ink-800'>{t}</span>
						</li>
					))}
				</ul>
			</section>

			{/* Formulario */}
			<section ref={formRef} className='scroll-mt-24'>
				<h2 className='text-2xl font-bold text-ink-900 sm:text-3xl'>Pedí tu cotización</h2>
				<p className='mt-1 text-sm text-ink-500'>Te respondemos a la brevedad con una propuesta para tu empresa.</p>

				{state.succeeded ? (
					<div className='mt-6 flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-900'>
						<HiOutlineCheckCircle size={26} className='shrink-0' />
						<div>
							<p className='font-semibold'>¡Recibimos tu consulta!</p>
							<p className='text-sm'>Te vamos a contactar a la brevedad. Si es urgente, escribinos por WhatsApp.</p>
						</div>
					</div>
				) : (
					<form onSubmit={handleSubmit} className='mt-6 max-w-3xl space-y-4'>
						<input type='hidden' name='_subject' value='Cotización para empresa (rfstore.uy/empresas)' />
						<input type='hidden' name='origen' value='Página Empresas' />
						<div className='grid gap-4 sm:grid-cols-2'>
							<label className='block'>
								<span className='mb-1 block text-sm font-medium text-ink-700'>Nombre</span>
								<input name='nombre' required autoComplete='name' className={input} />
							</label>
							<label className='block'>
								<span className='mb-1 block text-sm font-medium text-ink-700'>Empresa</span>
								<input name='empresa' required autoComplete='organization' className={input} />
							</label>
						</div>
						<label className='block'>
							<span className='mb-1 block text-sm font-medium text-ink-700'>Email</span>
							<input name='email' type='email' required autoComplete='email' className={input} />
						</label>
						<ValidationError field='email' prefix='Email' errors={state.errors} className='text-sm text-rose-600' />
						<label className='block'>
							<span className='mb-1 block text-sm font-medium text-ink-700'>Teléfono</span>
							<input name='telefono' type='tel' required autoComplete='tel' inputMode='tel' className={input} />
						</label>
						<label className='block'>
							<span className='mb-1 block text-sm font-medium text-ink-700'>¿Qué necesitás?</span>
							<textarea
								name='mensaje'
								required
								rows={5}
								value={mensaje}
								onChange={e => setMensaje(e.target.value)}
								placeholder='Ej.: 10 notebooks para oficina con monitor, teclado y mouse.'
								className={input}
							/>
						</label>
						<ValidationError errors={state.errors} className='text-sm text-rose-600' />
						<button
							type='submit'
							disabled={state.submitting}
							className='rounded-lg bg-brand-600 px-8 py-3 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60'
						>
							{state.submitting ? 'Enviando…' : 'Enviar consulta'}
						</button>
					</form>
				)}
			</section>

			<WhatsAppButton />
		</div>
	);
};
