BEGIN;

ALTER TABLE public.whatsapp_guest_preferences
  DROP CONSTRAINT IF EXISTS whatsapp_guest_preferences_status_check;

ALTER TABLE public.whatsapp_guest_preferences
  ADD CONSTRAINT whatsapp_guest_preferences_status_check
  CHECK (status IN ('pending', 'opted_in', 'opted_out'));

NOTIFY pgrst, 'reload schema';
COMMIT;
