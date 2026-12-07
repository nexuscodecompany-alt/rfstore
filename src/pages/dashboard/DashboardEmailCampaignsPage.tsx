import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
	HiOutlineEnvelope,
	HiOutlinePaperAirplane,
	HiOutlineExclamationTriangle,
} from 'react-icons/hi2';
import {
	createCampaign,
	deleteCampaign,
	getAudienceList,
	getCampaignProblems,
	getCampaignSends,
	getCampaigns,
	getRecipientCount,
	previewCampaign,
	sendCampaignChunk,
	sendCampaignTest,
	updateCampaign,
	type CampaignInput,
	type CampaignStatus,
	type EmailCampaign,
} from '../../actions/emailCampaigns';
import { Loader } from '../../components/shared/Loader';

const EMPTY: CampaignInput = {
	subject: '',
	preheader: '',
	body: '',
	cta_text: 'Ver en la tienda',
	cta_url: 'https://www.rfstore.uy/tienda',
	image_url: '',
	recipient_emails: null,
};

const statusLabel: Record<CampaignStatus, { t: string; cls: string }> = {
	draft: { t: 'Borrador', cls: 'bg-ink-100 text-ink-600' },
	sending: { t: 'Enviando', cls: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200' },
	sent: { t: 'Enviada', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' },
	failed: { t: 'Con error', cls: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' },
};

const fmt = (iso: string | null) =>
	iso
		? new Date(iso).toLocaleString('es-UY', {
				day: '2-digit',
				month: '2-digit',
				year: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
			})
		: '—';

const toInput = (c: EmailCampaign): CampaignInput => ({
	subject: c.subject,
	preheader: c.preheader ?? '',
	body: c.body,
	cta_text: c.cta_text ?? '',
	cta_url: c.cta_url ?? '',
	image_url: c.image_url ?? '',
	recipient_emails: c.recipient_emails ?? null,
});

const listKey = (l: string[] | null | undefined) => [...(l ?? [])].sort().join('|');

const sameContent = (a: CampaignInput, b: CampaignInput) =>
	(['subject', 'preheader', 'body', 'cta_text', 'cta_url', 'image_url'] as const).every(
		k => (a[k] ?? '').trim() === (b[k] ?? '').trim()
	) && listKey(a.recipient_emails) === listKey(b.recipient_emails);

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export const DashboardEmailCampaignsPage = () => {
	const queryClient = useQueryClient();
	const [form, setForm] = useState<CampaignInput>(EMPTY);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [testTo, setTestTo] = useState('');
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [running, setRunning] = useState<string | null>(null);
	const [problemsOf, setProblemsOf] = useState<string | null>(null);
	const [sendsOf, setSendsOf] = useState<string | null>(null);
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);

	const { data: campaigns = [], isLoading } = useQuery({
		queryKey: ['email-campaigns'],
		queryFn: getCampaigns,
		// Mientras algo se está mandando, el historial se refresca solo.
		refetchInterval: q =>
			(q.state.data ?? []).some(c => c.status === 'sending') ? 5000 : false,
	});

	const { data: recipientCount, isLoading: loadingCount } = useQuery({
		queryKey: ['email-campaign-recipients'],
		queryFn: getRecipientCount,
	});

	const current = campaigns.find(c => c.id === editingId) ?? null;
	const locked = !!current && current.status !== 'draft';
	const dirty = !current || !sameContent(form, toInput(current));

	// --- Vista previa: la arma la edge function (mismo HTML que se envía) ---
	const [debounced, setDebounced] = useState(form);
	useEffect(() => {
		const t = setTimeout(() => setDebounced(form), 600);
		return () => clearTimeout(t);
	}, [form]);
	const preview = useQuery({
		queryKey: ['email-campaign-preview', debounced],
		queryFn: () => previewCampaign(debounced),
		placeholderData: keepPreviousData,
		staleTime: 60_000,
	});

	const invalidate = () => {
		queryClient.invalidateQueries({ queryKey: ['email-campaigns'] });
		queryClient.invalidateQueries({ queryKey: ['email-campaign-recipients'] });
	};

	const validate = () => {
		if (!form.subject.trim()) throw new Error('Escribí el asunto');
		if (!form.body.trim()) throw new Error('Escribí el texto del mail');
		if (form.cta_text?.trim() && !/^https?:\/\/\S+$/i.test(form.cta_url?.trim() ?? ''))
			throw new Error('El botón necesita un link que empiece con https://');
		if (form.image_url?.trim() && !/^https?:\/\/\S+$/i.test(form.image_url.trim()))
			throw new Error('La imagen tiene que ser un link https://');
	};

	const { mutateAsync: save, isPending: saving } = useMutation({
		mutationFn: async () => {
			validate();
			if (editingId) return updateCampaign(editingId, form);
			return createCampaign(form);
		},
		onSuccess: c => {
			setEditingId(c.id);
			invalidate();
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const { mutate: remove } = useMutation({
		mutationFn: deleteCampaign,
		onSuccess: (_d, id) => {
			toast.success('Borrador eliminado');
			if (id === editingId) newCampaign();
			invalidate();
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const { mutate: sendTest, isPending: testing } = useMutation({
		mutationFn: async () => {
			const to = testTo.trim();
			if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('Ingresá un mail válido');
			// La prueba manda lo GUARDADO: si hay cambios, se guardan antes.
			let id = editingId;
			if (!locked && (dirty || !id)) id = (await save()).id;
			return sendCampaignTest(id!, to);
		},
		onSuccess: r => {
			toast.success(`Prueba enviada a ${r.to}`);
			invalidate();
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const newCampaign = () => {
		setEditingId(null);
		setForm(EMPTY);
	};

	const openCampaign = (c: EmailCampaign) => {
		setEditingId(c.id);
		setForm(toInput(c));
		window.scrollTo({ top: 0, behavior: 'smooth' });
	};

	const duplicate = (c: EmailCampaign) => {
		setEditingId(null);
		setForm(toInput(c));
		toast('Copia lista: editala y guardala como borrador nuevo.');
		window.scrollTo({ top: 0, behavior: 'smooth' });
	};

	/**
	 * Manda por tandas. Cada llamada trabaja ~45 s en el servidor; si no
	 * terminó, se vuelve a llamar. Si se cierra la página a mitad de camino, la
	 * campaña queda "Enviando" y el botón "Continuar" retoma desde donde quedó.
	 */
	const runSend = async (
		id: string,
		opts: { expectedCount?: number; retryFailed?: boolean } = {}
	) => {
		setRunning(id);
		let first = true;
		let idle = 0;
		try {
			while (alive.current) {
				const r = await sendCampaignChunk(id, first ? opts : {});
				first = false;
				invalidate();
				if (r.done) {
					if (r.failed_count > 0)
						toast.error(
							`Terminó: ${r.sent_count} enviados, ${r.failed_count} con error.`
						);
					else toast.success(`¡Listo! Se envió a ${r.sent_count} personas.`);
					break;
				}
				if (r.stopped_by) {
					toast.error(`Envío pausado: ${r.stopped_by}. Probá "Continuar" en un rato.`);
					break;
				}
				if (r.sent_now + r.failed_now === 0) {
					// Hay un lote "en vuelo" (otra pestaña o un corte reciente): el
					// servidor lo retoma solo después de 2 minutos.
					if (++idle > 6) {
						toast('Quedó un lote pendiente. Tocá "Continuar" en unos minutos.');
						break;
					}
					await sleep(30_000);
				} else idle = 0;
			}
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			if (alive.current) setRunning(null);
			invalidate();
		}
	};

	// Con destinatarios elegidos, se manda sólo a esos (el servidor vuelve a
	// contar y frena si el número no coincide).
	const elegidos = form.recipient_emails ?? [];
	const sendCount = elegidos.length > 0 ? elegidos.length : (recipientCount ?? 0);

	const confirmSendAll = async () => {
		setConfirmOpen(false);
		if (!editingId || recipientCount == null) return;
		await runSend(editingId, { expectedCount: sendCount });
	};

	const eligiendoSinNadie = form.recipient_emails !== null && elegidos.length === 0;
	const canSendAll =
		!!current && current.status === 'draft' && !dirty && !running && sendCount > 0 && !eligiendoSinNadie;

	return (
		<div className='max-w-6xl space-y-6'>
			<div>
				<h1 className='flex items-center gap-2 text-2xl font-bold text-ink-900'>
					<HiOutlineEnvelope className='text-brand-600' /> Mails a clientes
				</h1>
				<p className='text-sm text-ink-500'>
					Armá un mail y mandáselo a todos los usuarios registrados en la web o sólo a los que elijas. Cada
					persona lo recibe por separado, con su nombre y un link para darse de baja.
				</p>
			</div>

			<div className='grid gap-6 lg:grid-cols-2'>
				{/* ------------------------------ Editor ----------------------------- */}
				<div className='space-y-4 rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
					<div className='flex items-center justify-between gap-2'>
						<h2 className='font-bold text-ink-900'>
							{!current ? 'Nuevo mail' : locked ? 'Mail enviado (sólo lectura)' : 'Editar borrador'}
						</h2>
						{editingId && (
							<button
								onClick={newCampaign}
								className='text-xs font-semibold text-brand-700 hover:text-brand-900'
							>
								+ Nuevo mail
							</button>
						)}
					</div>

					<Field label='Asunto'>
						<input
							className='inp'
							disabled={locked}
							value={form.subject}
							maxLength={150}
							onChange={e => setForm(f => ({ ...f, subject: e.target.value }))}
							placeholder='Llegaron las ofertas de diciembre'
						/>
					</Field>
					<Field label='Texto de vista previa (opcional)' hint='Lo que Gmail muestra al lado del asunto.'>
						<input
							className='inp'
							disabled={locked}
							value={form.preheader}
							maxLength={200}
							onChange={e => setForm(f => ({ ...f, preheader: e.target.value }))}
							placeholder='Hasta 20% en notebooks y celulares'
						/>
					</Field>
					<Field
						label='Mensaje'
						hint='El saludo "¡Hola Juan!" se agrega solo. Línea en blanco = párrafo nuevo · **negrita** · [texto](https://link) · líneas que empiezan con "- " = lista.'
					>
						<textarea
							className='inp min-h-[220px] font-[inherit]'
							disabled={locked}
							value={form.body}
							onChange={e => setForm(f => ({ ...f, body: e.target.value }))}
							placeholder={'Te contamos que esta semana tenemos **descuentos** en toda la tienda.\n\n- Notebooks\n- Celulares\n- Impresoras 3D'}
						/>
					</Field>
					<div className='grid gap-4 sm:grid-cols-2'>
						<Field label='Texto del botón (opcional)'>
							<input
								className='inp'
								disabled={locked}
								value={form.cta_text ?? ''}
								onChange={e => setForm(f => ({ ...f, cta_text: e.target.value }))}
								placeholder='Ver ofertas'
							/>
						</Field>
						<Field label='Link del botón'>
							<input
								className='inp'
								disabled={locked}
								value={form.cta_url ?? ''}
								onChange={e => setForm(f => ({ ...f, cta_url: e.target.value }))}
								placeholder='https://www.rfstore.uy/tienda'
							/>
						</Field>
					</div>
					<Field label='Imagen de cabecera (opcional)' hint='Link https:// a una imagen ya publicada (ancho ideal 1200 px).'>
						<input
							className='inp'
							disabled={locked}
							value={form.image_url ?? ''}
							onChange={e => setForm(f => ({ ...f, image_url: e.target.value }))}
							placeholder='https://…/banner.jpg'
						/>
					</Field>

					{!locked && (
						<button
							onClick={async () => {
								try {
									await save();
									toast.success('Borrador guardado');
								} catch {
									/* el toast de error lo muestra onError */
								}
							}}
							disabled={saving || !dirty}
							className='rounded-full bg-brand-600 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50'
						>
							{saving ? 'Guardando…' : current ? (dirty ? 'Guardar cambios' : 'Guardado') : 'Guardar borrador'}
						</button>
					)}

					{/* ----------------------------- Envío ----------------------------- */}
					<div className='space-y-3 border-t border-ink-100 pt-4'>
						<Field label='Enviar prueba a…'>
							<div className='flex gap-2'>
								<input
									className='inp'
									type='email'
									value={testTo}
									onChange={e => setTestTo(e.target.value)}
									placeholder='tu@mail.com'
								/>
								<button
									onClick={() => sendTest()}
									disabled={testing || saving || !!running}
									className='shrink-0 rounded-full border border-ink-300 px-4 py-2 text-sm font-semibold text-ink-700 hover:bg-ink-50 disabled:opacity-50'
								>
									{testing ? 'Enviando…' : 'Enviar prueba'}
								</button>
							</div>
						</Field>
						{current?.last_test_at && (
							<p className='text-xs text-ink-500'>
								Última prueba: {current.last_test_to} · {fmt(current.last_test_at)}
							</p>
						)}

						{(!current || current.status === 'draft') && (
							<div className='rounded-xl bg-ink-50 p-3'>
								<RecipientPicker
									value={form.recipient_emails}
									onChange={v => setForm(f => ({ ...f, recipient_emails: v }))}
									total={loadingCount ? null : (recipientCount ?? 0)}
								/>
								<button
									onClick={() => setConfirmOpen(true)}
									disabled={!canSendAll}
									className='mt-3 inline-flex items-center gap-2 rounded-full bg-ink-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-black disabled:opacity-40'
								>
									<HiOutlinePaperAirplane />{' '}
									{elegidos.length > 0 ? `Enviar a ${elegidos.length} elegido${elegidos.length === 1 ? '' : 's'}` : `Enviar a todos (${recipientCount ?? 0})`}
								</button>
								{!current && <p className='mt-2 text-xs text-ink-500'>Guardá el borrador para poder enviarlo.</p>}
								{current && dirty && <p className='mt-2 text-xs text-amber-700'>Tenés cambios sin guardar.</p>}
								{eligiendoSinNadie && <p className='mt-2 text-xs text-amber-700'>Marcá al menos un cliente.</p>}
							</div>
						)}

						{current && current.status !== 'draft' && (
							<Progress c={current} running={running === current.id} />
						)}
					</div>
				</div>

				{/* --------------------------- Vista previa -------------------------- */}
				<div className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft lg:sticky lg:top-4 lg:self-start'>
					<h2 className='mb-1 font-bold text-ink-900'>Vista previa</h2>
					<p className='mb-3 text-xs text-ink-500'>
						Así le llega a un cliente llamado Juan. {preview.isFetching && 'Actualizando…'}
					</p>
					<div className='mb-2 rounded-lg border border-ink-100 bg-ink-50 px-3 py-2 text-sm'>
						<span className='font-semibold text-ink-900'>{form.subject || '(sin asunto)'}</span>
						{form.preheader && <span className='text-ink-500'> — {form.preheader}</span>}
					</div>
					{preview.isError ? (
						<p className='rounded-lg bg-rose-50 p-3 text-sm text-rose-700'>
							No se pudo generar la vista previa: {(preview.error as Error).message}
						</p>
					) : preview.data ? (
						<iframe
							title='Vista previa del mail'
							srcDoc={preview.data.html}
							sandbox=''
							className='h-[640px] w-full rounded-lg border border-ink-100'
						/>
					) : (
						<Loader />
					)}
				</div>
			</div>

			{/* ------------------------------ Historial ----------------------------- */}
			<div className='rounded-2xl border border-ink-200/70 bg-white p-5 shadow-soft'>
				<h2 className='mb-3 font-bold text-ink-900'>Historial ({campaigns.length})</h2>
				{isLoading ? (
					<Loader />
				) : campaigns.length === 0 ? (
					<p className='text-sm text-ink-500'>Todavía no armaste ningún mail.</p>
				) : (
					<div className='overflow-auto'>
						<table className='min-w-full text-sm'>
							<thead className='border-b text-left text-xs uppercase text-ink-500'>
								<tr>
									<th className='p-2'>Asunto</th>
									<th className='p-2'>Estado</th>
									<th className='p-2'>Enviados</th>
									<th className='p-2'>Fecha</th>
									<th className='p-2'></th>
								</tr>
							</thead>
							<tbody>
								{campaigns.map(c => (
									<tr key={c.id} className={`border-b border-ink-100 ${c.id === editingId ? 'bg-brand-50/40' : ''}`}>
										<td className='max-w-[280px] truncate p-2 font-medium text-ink-900'>{c.subject || '(sin asunto)'}</td>
										<td className='p-2'>
											<span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${statusLabel[c.status].cls}`}>
												{statusLabel[c.status].t}
											</span>
										</td>
										<td className='p-2 text-xs'>
											{c.status === 'draft' ? (
												c.recipient_emails?.length ? `${c.recipient_emails.length} elegidos` : '—'
											) : (
												<button
													onClick={() => setSendsOf(sendsOf === c.id ? null : c.id)}
													className='font-semibold text-brand-700 hover:underline'
													title='Ver a quién le llegó'
												>
													{c.sent_count} / {c.recipients_count}
												</button>
											)}
											{c.failed_count > 0 && (
												<button
													onClick={() => setProblemsOf(problemsOf === c.id ? null : c.id)}
													className='ml-1 font-semibold text-rose-600 hover:underline'
												>
													({c.failed_count} con error)
												</button>
											)}
										</td>
										<td className='p-2 text-xs'>{fmt(c.sent_at ?? c.started_at ?? c.created_at)}</td>
										<td className='whitespace-nowrap p-2 text-right text-xs font-semibold'>
											<button onClick={() => openCampaign(c)} className='mr-3 text-brand-700 hover:text-brand-900'>
												{c.status === 'draft' ? 'Editar' : 'Ver'}
											</button>
											<button onClick={() => duplicate(c)} className='mr-3 text-ink-600 hover:text-ink-900'>
												Duplicar
											</button>
											{c.status === 'sending' && running !== c.id && (
												<button
													onClick={() => runSend(c.id)}
													disabled={!!running}
													className='mr-3 text-amber-700 hover:text-amber-900 disabled:opacity-40'
												>
													Continuar
												</button>
											)}
											{(c.status === 'sent' || c.status === 'failed') && c.failed_count > 0 && !running && (
												<button
													onClick={() => {
														if (confirm(`¿Reintentar los ${c.failed_count} mails que fallaron?`))
															runSend(c.id, { retryFailed: true });
													}}
													className='mr-3 text-amber-700 hover:text-amber-900'
												>
													Reintentar fallidos
												</button>
											)}
											{c.status === 'draft' && (
												<button
													onClick={() => {
														if (confirm('¿Eliminar este borrador?')) remove(c.id);
													}}
													className='text-rose-600 hover:text-rose-800'
												>
													Eliminar
												</button>
											)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
						{problemsOf && <Problems campaignId={problemsOf} />}
						{sendsOf && <Sends campaignId={sendsOf} onClose={() => setSendsOf(null)} />}
					</div>
				)}
			</div>

			{/* ------------------------- Confirmación de envío ------------------------ */}
			{confirmOpen && current && (
				<div className='fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-950/50 p-4 backdrop-blur-sm'>
					<div className='mt-24 w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl'>
						<h3 className='flex items-center gap-2 text-lg font-bold text-ink-900'>
							<HiOutlineExclamationTriangle className='text-amber-500' /> Confirmar envío
						</h3>
						<p className='text-sm text-ink-700'>
							Vas a mandar <b>“{current.subject}”</b> a <b>{sendCount} personas</b>
							{elegidos.length > 0 ? ' (las que elegiste)' : ''}. Una
							vez enviado no se puede deshacer ni editar.
						</p>
						{!current.last_test_at && (
							<p className='rounded-lg bg-amber-50 p-3 text-xs text-amber-800'>
								Todavía no te mandaste una prueba. Te recomendamos revisarla en tu casilla
								antes de mandarla a todos.
							</p>
						)}
						<div className='flex justify-end gap-2'>
							<button
								onClick={() => setConfirmOpen(false)}
								className='rounded-full border border-ink-300 px-5 py-2 text-sm font-semibold text-ink-700 hover:bg-ink-50'
							>
								Cancelar
							</button>
							<button
								onClick={confirmSendAll}
								className='rounded-full bg-ink-900 px-5 py-2 text-sm font-semibold text-white hover:bg-black'
							>
								Sí, enviar a {sendCount}
							</button>
						</div>
					</div>
				</div>
			)}

			<style>{`.inp{width:100%;border:1px solid #d6d3d1;border-radius:0.5rem;padding:0.5rem 0.75rem;font-size:0.875rem;outline:none;background:#fff}.inp:focus{box-shadow:0 0 0 2px rgba(99,102,241,.3)}.inp:disabled{background:#f5f5f4;color:#57534e}`}</style>
		</div>
	);
};

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
	<div>
		<label className='mb-1 block text-xs font-medium text-ink-600'>{label}</label>
		{children}
		{hint && <p className='mt-1 text-[11px] text-ink-400'>{hint}</p>}
	</div>
);

const Progress = ({ c, running }: { c: EmailCampaign; running: boolean }) => {
	const total = Math.max(1, c.recipients_count);
	const pct = Math.round(((c.sent_count + c.failed_count) / total) * 100);
	return (
		<div className='space-y-2 rounded-xl bg-ink-50 p-3 text-sm'>
			<div className='flex items-center justify-between'>
				<span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${statusLabel[c.status].cls}`}>
					{statusLabel[c.status].t}
				</span>
				<span className='text-xs text-ink-500'>
					{c.sent_count} enviados{c.failed_count > 0 ? ` · ${c.failed_count} con error` : ''} de {c.recipients_count}
				</span>
			</div>
			<div className='h-2 overflow-hidden rounded-full bg-ink-200'>
				<div className='h-full bg-emerald-500 transition-all' style={{ width: `${pct}%` }} />
			</div>
			{running && <p className='text-xs text-ink-500'>Enviando… no cierres esta página.</p>}
			{!running && c.status === 'sending' && (
				<p className='text-xs text-amber-700'>
					El envío quedó a mitad de camino. Tocá “Continuar” en el historial: retoma sin repetir a nadie.
				</p>
			)}
			{c.last_error && <p className='text-xs text-rose-600'>Último error: {c.last_error}</p>}
			{c.sent_at && <p className='text-xs text-ink-500'>Terminó: {fmt(c.sent_at)}</p>}
		</div>
	);
};

const Problems = ({ campaignId }: { campaignId: string }) => {
	const { data = [], isLoading } = useQuery({
		queryKey: ['email-campaign-problems', campaignId],
		queryFn: () => getCampaignProblems(campaignId),
	});
	if (isLoading) return <Loader />;
	return (
		<div className='mt-3 rounded-xl border border-rose-100 bg-rose-50/40 p-3 text-xs'>
			<p className='mb-2 font-semibold text-rose-700'>Envíos con problema</p>
			<ul className='space-y-1'>
				{data.map(r => (
					<li key={r.id}>
						<span className='font-mono'>{r.email}</span> —{' '}
						<span className='text-ink-500'>{r.status === 'skipped' ? 'omitido' : 'error'}: {r.error ?? '—'}</span>
					</li>
				))}
			</ul>
		</div>
	);
};

/** Destinatarios de una campaña: todos o una selección de clientes. */
const RecipientPicker = ({
	value,
	onChange,
	total,
}: {
	value: string[] | null;
	onChange: (v: string[] | null) => void;
	total: number | null;
}) => {
	const elegir = value !== null;
	const [q, setQ] = useState('');
	const { data: lista = [], isLoading } = useQuery({
		queryKey: ['email-campaign-audience'],
		queryFn: getAudienceList,
		enabled: elegir,
		staleTime: 60_000,
	});
	const sel = new Set(value ?? []);
	const t = q.trim().toLowerCase();
	const visibles = t
		? lista.filter(m => m.email.includes(t) || (m.full_name ?? '').toLowerCase().includes(t))
		: lista;
	const toggle = (email: string) => {
		const next = new Set(sel);
		if (next.has(email)) next.delete(email);
		else next.add(email);
		onChange([...next]);
	};

	return (
		<div className='space-y-2 text-sm text-ink-700'>
			<p className='font-semibold'>Destinatarios</p>
			<label className='flex items-center gap-2'>
				<input type='radio' checked={!elegir} onChange={() => onChange(null)} className='accent-brand-600' />
				Todos los registrados ({total ?? '…'})
			</label>
			<label className='flex items-center gap-2'>
				<input type='radio' checked={elegir} onChange={() => onChange([])} className='accent-brand-600' />
				Elegir clientes {elegir && <b>({sel.size} elegidos)</b>}
			</label>
			<p className='text-xs text-ink-500'>Sin cuentas internas, sin duplicados y sin quienes se dieron de baja.</p>
			{elegir && (
				<div className='rounded-lg border border-ink-200 bg-white'>
					<div className='flex gap-2 border-b border-ink-100 p-2'>
						<input
							className='inp'
							value={q}
							onChange={e => setQ(e.target.value)}
							placeholder='Buscar por nombre o mail'
						/>
						{visibles.length > 0 && (
							<button
								type='button'
								onClick={() => onChange([...new Set([...sel, ...visibles.map(m => m.email)])])}
								className='shrink-0 rounded-lg border border-ink-200 px-2 text-xs font-semibold hover:bg-ink-50'
							>
								Marcar {t ? 'estos' : 'todos'}
							</button>
						)}
						{sel.size > 0 && (
							<button
								type='button'
								onClick={() => onChange([])}
								className='shrink-0 rounded-lg border border-ink-200 px-2 text-xs font-semibold hover:bg-ink-50'
							>
								Limpiar
							</button>
						)}
					</div>
					<ul className='max-h-64 overflow-auto p-1'>
						{isLoading ? (
							<li className='p-2 text-xs text-ink-400'>Cargando…</li>
						) : visibles.length === 0 ? (
							<li className='p-2 text-xs text-ink-400'>Nadie coincide con la búsqueda.</li>
						) : (
							visibles.map(m => (
								<li key={m.email}>
									<label className='flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-ink-50'>
										<input
											type='checkbox'
											checked={sel.has(m.email)}
											onChange={() => toggle(m.email)}
											className='accent-brand-600'
										/>
										<span className='truncate'>
											{m.full_name && <span className='font-medium text-ink-900'>{m.full_name} · </span>}
											<span className='text-ink-500'>{m.email}</span>
										</span>
									</label>
								</li>
							))
						)}
					</ul>
				</div>
			)}
		</div>
	);
};

/** A quién le llegó una campaña. */
const Sends = ({ campaignId, onClose }: { campaignId: string; onClose: () => void }) => {
	const { data = [], isLoading } = useQuery({
		queryKey: ['email-campaign-sends', campaignId],
		queryFn: () => getCampaignSends(campaignId),
	});
	const label: Record<string, string> = {
		sent: 'Enviado',
		failed: 'Error',
		skipped: 'Omitido',
		pending: 'En cola',
		sending: 'Enviando',
	};
	return (
		<div className='mt-3 rounded-xl border border-ink-200 bg-ink-50/50 p-3 text-xs'>
			<div className='mb-2 flex items-center justify-between'>
				<p className='font-semibold text-ink-800'>Destinatarios ({data.length})</p>
				<button onClick={onClose} className='font-semibold text-ink-500 hover:text-ink-800'>
					Cerrar
				</button>
			</div>
			{isLoading ? (
				<Loader />
			) : (
				<div className='max-h-80 overflow-auto'>
					<table className='w-full'>
						<tbody>
							{data.map(r => (
								<tr key={r.id} className='border-t border-ink-100'>
									<td className='py-1 pr-3 font-mono'>{r.email}</td>
									<td className={`py-1 pr-3 ${r.status === 'sent' ? 'text-emerald-700' : r.status === 'failed' ? 'text-rose-700' : 'text-ink-500'}`}>
										{label[r.status] ?? r.status}
										{r.error ? ` · ${r.error}` : ''}
									</td>
									<td className='py-1 text-ink-500'>{fmt(r.sent_at)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
};
