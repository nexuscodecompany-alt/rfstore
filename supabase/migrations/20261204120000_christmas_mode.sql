-- 04/12/2026 — "Modo Navidad": decoración navideña de la tienda pública.
-- El admin lo prende/apaga desde /dashboard/home. app_settings ya tiene RLS
-- (lectura pública + escritura sólo is_admin()), así que el upsert del panel
-- funciona igual sin esta fila; la insertamos para dejar el default explícito.
insert into public.app_settings(key, value, updated_at)
values ('christmas_mode', '{"enabled": false, "snow": true, "lights": true}'::jsonb, now())
on conflict (key) do nothing;
