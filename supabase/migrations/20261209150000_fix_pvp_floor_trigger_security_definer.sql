-- Editar nombre/marca de un producto desde el panel daba 403: el trigger del piso PVP
-- llamaba a rf_pvp_floor_rule, que no se puede ejecutar como 'authenticated'.
alter function public.trg_products_pvp_floor_auto() security definer;
revoke all on function public.trg_products_pvp_floor_auto() from public, anon, authenticated;
