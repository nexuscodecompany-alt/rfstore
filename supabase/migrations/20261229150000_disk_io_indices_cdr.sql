-- El sync de CDR (cada 5 min) recorría tablas enteras por falta de índice.

-- 1) Lista paginada de códigos: where source = ? order by external_code (6 páginas por corrida).
--    Reemplaza a products_source_idx, que queda cubierto por la primera columna.
create index if not exists products_source_external_code_idx
  on public.products (source, external_code);
drop index if exists public.products_source_idx;

-- 2) Retención de 30 días del historial: el trigger de app_settings borra por created_at.
create index if not exists cdr_sync_run_history_created_at_idx
  on public.cdr_sync_run_history (created_at);
