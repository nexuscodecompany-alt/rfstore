import { useQuery } from '@tanstack/react-query';
import { supabase } from '../../supabase/client';

/**
 * "Modo Navidad": decoración navideña de la tienda pública. Vive en
 * app_settings.key = 'christmas_mode' y lo prende/apaga el admin desde /dashboard/home.
 */
export interface ChristmasMode {
	enabled: boolean;
	/** Copos de nieve cayendo (se apagan solos si el usuario pidió menos animación). */
	snow: boolean;
	/** Guirnalda de luces bajo el menú + gorro de Papá Noel en el logo. */
	lights: boolean;
}

export const CHRISTMAS_MODE_KEY = 'christmas_mode';
export const CHRISTMAS_MODE_QUERY_KEY = ['app_setting', CHRISTMAS_MODE_KEY] as const;

export const DEFAULT_CHRISTMAS_MODE: ChristmasMode = {
	enabled: false,
	snow: true,
	lights: true,
};

export const getChristmasMode = async (): Promise<ChristmasMode> => {
	// Sólo en desarrollo: ?xmas en la URL lo muestra prendido sin tocar la base.
	if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('xmas')) {
		return { enabled: true, snow: true, lights: true };
	}
	const { data, error } = await supabase
		.from('app_settings')
		.select('value')
		.eq('key', CHRISTMAS_MODE_KEY)
		.maybeSingle();
	if (error) {
		console.warn('getChristmasMode:', error.message);
		return DEFAULT_CHRISTMAS_MODE;
	}
	const v = (data?.value ?? {}) as Partial<ChristmasMode>;
	return {
		enabled: v.enabled === true,
		snow: v.snow !== false,
		lights: v.lights !== false,
	};
};

export const useChristmasMode = () =>
	useQuery({
		queryKey: CHRISTMAS_MODE_QUERY_KEY,
		queryFn: getChristmasMode,
		staleTime: 5 * 60_000,
		refetchOnWindowFocus: false,
	});
