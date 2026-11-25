BEGIN;

ALTER TABLE public.whatsapp_business_connections
  ADD COLUMN IF NOT EXISTS safe_mode boolean NOT NULL DEFAULT true;

NOTIFY pgrst, 'reload schema';
COMMIT;
