BEGIN;

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS owner text,
  ADD COLUMN IF NOT EXISTS business_date date,
  ADD COLUMN IF NOT EXISTS checkout_time time;

NOTIFY pgrst, 'reload schema';
COMMIT;
