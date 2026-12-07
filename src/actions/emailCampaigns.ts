/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabase } from '../supabase/client';

/* ======================================================================= */
/*  Campañas de mail a los usuarios registrados (/dashboard/mails).          */
/*  Las tablas no están en los tipos generados: se accede con `as any`.     */
/*  El envío y la vista previa pasan por la edge function email-campaign-send */
/*  (sólo admins). La baja (/baja/:token) usa dos RPC públicas por token.    */
/* ======================================================================= */

const SUPABASE_URL = import.meta.env.VITE_PROJECT_URL_SUPABASE;
const SUPABASE_ANON = import.meta.env.VITE_SUPABASE_API_KEY;

export type CampaignStatus = 'draft' | 'sending' | 'sent' | 'failed';

export interface EmailCampaign {
	id: string;
	subject: string;
	preheader: string;
	body: string;
	cta_text: string | null;
	cta_url: string | null;
	image_url: string | null;
	status: CampaignStatus;
	created_at: string;
	updated_at: string;
	started_at: string | null;
	sent_at: string | null;
	last_test_to: string | null;
	last_test_at: string | null;
	recipients_count: number;
	sent_count: number;
	failed_count: number;
	last_error: string | null;
	/** null = todos los registrados; con mails = sólo esos. */
	recipient_emails: string[] | null;
}

export type CampaignInput = Pick<
	EmailCampaign,
	'subject' | 'preheader' | 'body' | 'cta_text' | 'cta_url' | 'image_url' | 'recipient_emails'
>;

export interface CampaignSendRow {
	id: string;
	email: string;
	status: 'pending' | 'sending' | 'sent' | 'failed' | 'skipped';
	error: string | null;
	sent_at: string | null;
}

export const getCampaigns = async (): Promise<EmailCampaign[]> => {
	const { data, error } = await (supabase as any)
		.from('email_campaigns')
		.select('*')
		.order('created_at', { ascending: false });
	if (error) throw new Error(error.message);
	return (data ?? []) as EmailCampaign[];
};

const clean = (c: CampaignInput): CampaignInput => ({
	subject: c.subject.trim(),
	preheader: (c.preheader ?? '').trim(),
	body: c.body,
	cta_text: c.cta_text?.trim() || null,
	cta_url: c.cta_url?.trim() || null,
	image_url: c.image_url?.trim() || null,
	recipient_emails: c.recipient_emails && c.recipient_emails.length > 0 ? c.recipient_emails : null,
});

export const createCampaign = async (c: CampaignInput): Promise<EmailCampaign> => {
	const { data: u } = await supabase.auth.getUser();
	const { data, error } = await (supabase as any)
		.from('email_campaigns')
		.insert({ ...clean(c), created_by: u.user?.id ?? null })
		.select('*')
		.single();
	if (error) throw new Error(error.message);
	return data as EmailCampaign;
};

export const updateCampaign = async (id: string, c: CampaignInput): Promise<EmailCampaign> => {
	const { data, error } = await (supabase as any)
		.from('email_campaigns')
		.update(clean(c))
		.eq('id', id)
		.select('*')
		.single();
	if (error) throw new Error(error.message);
	return data as EmailCampaign;
};

export const deleteCampaign = async (id: string) => {
	const { error } = await (supabase as any).from('email_campaigns').delete().eq('id', id);
	if (error) throw new Error(error.message);
};

/** Cuántos registrados recibirían una campaña hoy (sin bajas ni internos). */
export const getRecipientCount = async (): Promise<number> => {
	const { data, error } = await (supabase.rpc as any)('email_campaign_recipient_count');
	if (error) throw new Error(error.message);
	return Number(data ?? 0);
};

export interface AudienceMember {
	email: string;
	first_name: string | null;
	full_name: string | null;
}

/** Todos los que pueden recibir una campaña (registrados, sin bajas ni internos). */
export const getAudienceList = async (): Promise<AudienceMember[]> => {
	const { data, error } = await (supabase.rpc as any)('email_campaign_audience_list');
	if (error) throw new Error(error.message);
	return (data ?? []) as AudienceMember[];
};

/** A quién se le mandó una campaña (todos los envíos, con su estado). */
export const getCampaignSends = async (campaignId: string): Promise<CampaignSendRow[]> => {
	const { data, error } = await (supabase as any)
		.from('email_campaign_sends')
		.select('id, email, status, error, sent_at')
		.eq('campaign_id', campaignId)
		.order('email')
		.limit(5000);
	if (error) throw new Error(error.message);
	return (data ?? []) as CampaignSendRow[];
};

/** Fallidos y omitidos de una campaña (para mostrar el motivo). */
export const getCampaignProblems = async (campaignId: string): Promise<CampaignSendRow[]> => {
	const { data, error } = await (supabase as any)
		.from('email_campaign_sends')
		.select('id, email, status, error, sent_at')
		.eq('campaign_id', campaignId)
		.in('status', ['failed', 'skipped'])
		.order('email')
		.limit(200);
	if (error) throw new Error(error.message);
	return (data ?? []) as CampaignSendRow[];
};

async function callSend<T>(body: Record<string, unknown>): Promise<T> {
	const {
		data: { session },
	} = await supabase.auth.getSession();
	const res = await fetch(`${SUPABASE_URL}/functions/v1/email-campaign-send`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			apikey: SUPABASE_ANON,
			Authorization: `Bearer ${session?.access_token ?? SUPABASE_ANON}`,
		},
		body: JSON.stringify(body),
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json.ok === false) throw new Error(json.error || `Error ${res.status} en el envío`);
	return json as T;
}

export const previewCampaign = (campaign: CampaignInput, firstName?: string) =>
	callSend<{ subject: string; html: string; text: string }>({
		action: 'preview',
		campaign: clean(campaign),
		first_name: firstName,
	});

export const sendCampaignTest = (campaignId: string, to: string) =>
	callSend<{ to: string }>({ action: 'test', campaign_id: campaignId, to });

export interface SendResult {
	done: boolean;
	remaining: number;
	sent_now: number;
	failed_now: number;
	stopped_by: string | null;
	status: CampaignStatus;
	sent_count: number;
	failed_count: number;
	recipients_count: number;
	message?: string;
}

/**
 * Una "tanda" de envío (~45 s de trabajo en el servidor). Si no terminó,
 * se vuelve a llamar: el servidor retoma donde quedó sin duplicar.
 */
export const sendCampaignChunk = (
	campaignId: string,
	opts: { expectedCount?: number; retryFailed?: boolean } = {}
) =>
	callSend<SendResult>({
		action: 'send',
		campaign_id: campaignId,
		expected_count: opts.expectedCount,
		retry_failed: opts.retryFailed === true,
	});

/* ------------------------------ Baja pública ----------------------------- */

export interface UnsubscribeInfo {
	ok: boolean;
	email?: string;
	unsubscribed?: boolean;
}

export const getUnsubscribeInfo = async (token: string): Promise<UnsubscribeInfo> => {
	const { data, error } = await (supabase.rpc as any)('marketing_unsubscribe_info', { p_token: token });
	if (error) throw new Error(error.message);
	return (data ?? { ok: false }) as UnsubscribeInfo;
};

export const confirmUnsubscribe = async (token: string): Promise<UnsubscribeInfo> => {
	const { data, error } = await (supabase.rpc as any)('marketing_unsubscribe', { p_token: token });
	if (error) throw new Error(error.message);
	return (data ?? { ok: false }) as UnsubscribeInfo;
};
