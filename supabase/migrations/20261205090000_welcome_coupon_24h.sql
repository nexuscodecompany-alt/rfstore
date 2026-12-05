-- Pedido del dueño 05/12/2026: el cupón de bienvenida vence a las 24 h de pedirlo
-- (cuenta regresiva en el popup y en el checkout). 0 = no vence.
update public.app_settings
   set value = value || '{"valid_hours": 24}'::jsonb,
       updated_at = now()
 where key = 'signup_promo';
