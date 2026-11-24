ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS billing_phone text;
