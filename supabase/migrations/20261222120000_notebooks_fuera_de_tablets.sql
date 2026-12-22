-- 22/12/2026 — Notebooks que aparecían en la categoría Tablets.
--
-- 25 productos "Notebook ..." de CDR (cdr_categoria "Notebook PC Tablet >>
-- Equipos Nuevos >> Notebooks") quedaron con categoría/subcategoría Tablets:
-- el mapeo de CDR (cdr_category_map) tenía esa ruta apuntando a Tablets
-- (origen manual). Y "Equipos Recertificados >> Notebooks" apuntaba a
-- Periféricos > HUB USB, con 6 notebooks/Chromebook recertificadas ahí.
--
-- 1) Se mueven a Notebooks > Notebooks y se corrige el mapeo.
-- 2) Guarda: trigger BEFORE INSERT/UPDATE que, si un producto cuyo nombre
--    empieza con "Notebook" queda en Tablets, lo pasa a Notebooks. Se llama
--    "zz_..." para correr DESPUÉS del trigger del mapeo (los BEFORE triggers
--    corren en orden alfabético). No toca tablets reales ("Tablet Lenovo Yoga"
--    tiene ruta de CDR de notebooks pero su nombre empieza con "Tablet").

do $$
declare
  v_tablets_cat  uuid := '5579bb72-2c66-43c1-98cd-64d5aea7aab5'; -- Tablets
  v_nb_cat       uuid := '53aed1dc-8fb4-400d-ac8e-631831961490'; -- Notebooks
  v_nb_sub       uuid := 'a55b55b6-aec6-4615-995c-26f49951648d'; -- Notebooks > Notebooks
  v_count        int;
begin
  update public.products
     set category_id = v_nb_cat,
         subcategory_id = v_nb_sub
   where category_id is distinct from v_nb_cat
     and name ~* '^\s*(notebook|chromebook)\M'
     and (category_id = v_tablets_cat or cdr_categoria ilike '%>> Notebooks');
  get diagnostics v_count = row_count;
  raise notice 'Notebooks movidas de Tablets a Notebooks: %', v_count;

  -- Causa: el mapeo tenía "Equipos Nuevos >> Notebooks" -> Tablets y
  -- "Equipos Recertificados >> Notebooks" -> Periféricos > HUB USB (ambos manual).
  update public.cdr_category_map
     set category_id = v_nb_cat,
         subcategory_id = v_nb_sub,
         updated_at = now()
   where cdr_categoria in (
           'Notebook PC Tablet >> Equipos Nuevos >> Notebooks',
           'Notebook PC Tablet >> Equipos Recertificados >> Notebooks');
end $$;

create or replace function public.trg_products_notebook_not_tablet()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.category_id = '5579bb72-2c66-43c1-98cd-64d5aea7aab5'::uuid
     and new.name ~* '^\s*(notebook|chromebook)\M' then
    new.category_id := '53aed1dc-8fb4-400d-ac8e-631831961490'::uuid;
    new.subcategory_id := 'a55b55b6-aec6-4615-995c-26f49951648d'::uuid;
  end if;
  return new;
end;
$$;

drop trigger if exists zz_products_notebook_not_tablet on public.products;
create trigger zz_products_notebook_not_tablet
  before insert or update of category_id, subcategory_id, name on public.products
  for each row execute function public.trg_products_notebook_not_tablet();
