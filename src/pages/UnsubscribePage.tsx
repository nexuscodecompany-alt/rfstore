import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ImSpinner2 } from 'react-icons/im';
import { HiOutlineCheckCircle, HiOutlineEnvelope } from 'react-icons/hi2';
import { confirmUnsubscribe, getUnsubscribeInfo } from '../actions/emailCampaigns';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Destino del link "date de baja" de los mails de campañas.
 *
 * Abrir el link NO da de baja: hay que tocar el botón. Los antivirus de correo
 * corporativo abren todos los links de cada mail y darían de baja a gente que
 * nunca lo pidió. (La baja en un clic de Gmail/Yahoo va por otro lado: la edge
 * function email-unsubscribe, vía la cabecera List-Unsubscribe.)
 *
 * Sólo afecta los mails de novedades: los avisos de pedidos siguen llegando.
 */
export const UnsubscribePage = () => {
	const { token = '' } = useParams<{ token: string }>();
	const valid = UUID_RE.test(token);
	const [done, setDone] = useState<string | null>(null);

	const info = useQuery({
		queryKey: ['unsubscribe-info', token],
		queryFn: () => getUnsubscribeInfo(token),
		enabled: valid,
		retry: false,
	});

	const { mutate, isPending, isError } = useMutation({
		mutationFn: () => confirmUnsubscribe(token),
		onSuccess: r => setDone(r.ok ? (r.email ?? '') : null),
	});

	const box = (children: React.ReactNode) => (
		<div className='flex min-h-[70vh] items-center justify-center px-4 py-16'>
			<div className='w-full max-w-md space-y-4 rounded-2xl border border-ink-200/70 bg-white p-8 text-center shadow-soft'>
				{children}
				<Link to='/' className='inline-block pt-2 text-sm font-semibold text-brand-700 hover:text-brand-900'>
					Ir a RF Store
				</Link>
			</div>
		</div>
	);

	if (token === 'prueba') {
		return box(
			<>
				<HiOutlineEnvelope className='mx-auto text-ink-400' size={40} />
				<h1 className='text-xl font-bold text-ink-900'>Esto es un mail de prueba</h1>
				<p className='text-sm text-ink-500'>
					En los mails reales, este link da de baja al destinatario de las novedades de RF Store.
				</p>
			</>
		);
	}

	if (!valid || (info.data && !info.data.ok) || info.isError) {
		return box(
			<>
				<HiOutlineEnvelope className='mx-auto text-ink-400' size={40} />
				<h1 className='text-xl font-bold text-ink-900'>Link inválido</h1>
				<p className='text-sm text-ink-500'>
					No encontramos esta suscripción. Si querés dejar de recibir nuestros mails,
					respondé cualquiera de ellos y te damos de baja.
				</p>
			</>
		);
	}

	if (info.isLoading) {
		return (
			<div className='flex min-h-[70vh] items-center justify-center'>
				<ImSpinner2 className='h-9 w-9 animate-spin text-brand-600' />
			</div>
		);
	}

	if (done !== null || info.data?.unsubscribed) {
		return box(
			<>
				<HiOutlineCheckCircle className='mx-auto text-emerald-500' size={44} />
				<h1 className='text-xl font-bold text-ink-900'>Listo, te diste de baja</h1>
				<p className='text-sm text-ink-500'>
					{done || info.data?.email} no va a recibir más mails de novedades de RF Store. Los
					avisos de tus pedidos te siguen llegando igual.
				</p>
			</>
		);
	}

	return box(
		<>
			<HiOutlineEnvelope className='mx-auto text-brand-600' size={40} />
			<h1 className='text-xl font-bold text-ink-900'>¿Dejar de recibir novedades?</h1>
			<p className='text-sm text-ink-500'>
				Vamos a dejar de mandarle mails de novedades y promociones a <b>{info.data?.email}</b>.
				Los avisos de tus pedidos te van a seguir llegando.
			</p>
			{isError && <p className='text-sm text-rose-600'>No se pudo completar. Probá de nuevo.</p>}
			<button
				onClick={() => mutate()}
				disabled={isPending}
				className='w-full rounded-full bg-black px-7 py-3.5 text-xs font-semibold uppercase tracking-widest text-white disabled:opacity-60'
			>
				{isPending ? 'Procesando…' : 'Darme de baja'}
			</button>
		</>
	);
};
