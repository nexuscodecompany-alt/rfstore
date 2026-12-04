// email-unsubscribe v1
//
// Baja de los mails de campañas. Es la URL de la cabecera List-Unsubscribe de
// cada mail que manda email-campaign-send.
//
//   POST ?token=<uuid>  -> baja en un clic (RFC 8058). Gmail/Yahoo/Apple Mail
//                          hacen este POST sin cookies ni JWT cuando el usuario
//                          toca "Desuscribirse" en el cliente de correo. Da de
//                          baja y contesta 200.
//   GET  ?token=<uuid>  -> redirige a la página del sitio /baja/:token, que
//                          muestra la dirección y pide confirmar (un GET no da
//                          de baja: los antivirus de correo abren los links).
//
// DEBE deployarse con verify_jwt = false: quien llama es el cliente de correo,
// sin Authorization. La única credencial es el token (uuid aleatorio por
// cliente), y lo único que se puede hacer con él es DARSE DE BAJA.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SITE_URL (opcional).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { corsHeaders } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SITE_URL = (Deno.env.get('SITE_URL') || 'https://www.rfstore.uy').replace(/\/$/, '');

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE, {
	auth: { persistSession: false, autoRefreshToken: false },
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async req => {
	if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

	const url = new URL(req.url);
	const token = (url.searchParams.get('token') ?? '').trim();

	if (req.method === 'GET') {
		return new Response(null, {
			status: 302,
			headers: { ...corsHeaders, Location: `${SITE_URL}/baja/${encodeURIComponent(token || 'invalido')}` },
		});
	}

	if (req.method !== 'POST') return new Response('method not allowed', { status: 405, headers: corsHeaders });

	// Token inválido o de prueba: 200 igual. El cliente de correo no tiene nada
	// que hacer con un error, y no conviene confirmar qué tokens existen.
	if (UUID_RE.test(token)) {
		const { error } = await supabaseAdmin.rpc('marketing_unsubscribe', { p_token: token });
		if (error) {
			console.error('marketing_unsubscribe', error.message);
			return new Response('error', { status: 500, headers: corsHeaders });
		}
	}
	return new Response('ok', { status: 200, headers: { ...corsHeaders, 'Content-Type': 'text/plain' } });
});
