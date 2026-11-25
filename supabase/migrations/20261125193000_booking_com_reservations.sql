BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE IF NOT EXISTS public.booking_com_connections (
  property_code text PRIMARY KEY REFERENCES public.properties(code) ON DELETE CASCADE,
  external_property_id text NOT NULL
    CHECK (external_property_id ~ '^[0-9]{1,20}$'),
  enabled boolean NOT NULL DEFAULT false,
  last_sync_at timestamptz,
  last_success_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.booking_com_token_cache (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  token_encrypted text,
  expires_at timestamptz,
  refresh_lease_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.booking_com_worker_lease (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  lease_until timestamptz
);

ALTER TABLE public.booking_com_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_com_token_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_com_worker_lease ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.booking_com_connections FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.booking_com_token_cache FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.booking_com_worker_lease FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.booking_com_connections TO service_role;
GRANT ALL ON public.booking_com_token_cache TO service_role;
GRANT ALL ON public.booking_com_worker_lease TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_claim_booking_com_token_refresh(
  p_lease_seconds integer DEFAULT 30
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  token_cache public.booking_com_token_cache;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required';
  END IF;
  IF p_lease_seconds < 10 OR p_lease_seconds > 120 THEN
    RAISE EXCEPTION 'Invalid token refresh lease';
  END IF;

  INSERT INTO public.booking_com_token_cache(id)
  VALUES (true)
  ON CONFLICT (id) DO NOTHING;

  SELECT * INTO token_cache
  FROM public.booking_com_token_cache
  WHERE id = true
  FOR UPDATE;

  IF token_cache.expires_at > now() + interval '5 minutes' THEN
    RETURN false;
  END IF;
  IF token_cache.refresh_lease_until > now() THEN
    RETURN false;
  END IF;

  UPDATE public.booking_com_token_cache
  SET refresh_lease_until = now() + make_interval(secs => p_lease_seconds)
  WHERE id = true;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_claim_booking_com_token_refresh(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_claim_booking_com_token_refresh(integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_claim_booking_com_worker(
  p_lease_seconds integer DEFAULT 90
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_lease timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required';
  END IF;
  IF p_lease_seconds < 60 OR p_lease_seconds > 180 THEN
    RAISE EXCEPTION 'Invalid worker lease';
  END IF;

  INSERT INTO public.booking_com_worker_lease(id)
  VALUES (true)
  ON CONFLICT (id) DO NOTHING;

  SELECT lease_until INTO current_lease
  FROM public.booking_com_worker_lease
  WHERE id = true
  FOR UPDATE;

  IF current_lease > now() THEN
    RETURN false;
  END IF;

  UPDATE public.booking_com_worker_lease
  SET lease_until = now() + make_interval(secs => p_lease_seconds)
  WHERE id = true;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_claim_booking_com_worker(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_claim_booking_com_worker(integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_dispatch_booking_com_worker()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  function_url text;
  cron_secret text;
BEGIN
  SELECT decrypted_secret INTO function_url
  FROM vault.decrypted_secrets
  WHERE name = 'gpm_booking_com_function_url';

  SELECT decrypted_secret INTO cron_secret
  FROM vault.decrypted_secrets
  WHERE name = 'gpm_booking_com_cron_secret';

  IF function_url IS NULL OR cron_secret IS NULL
    OR function_url !~ '^https://[^/]+/functions/v1/gpm-booking-com$'
    OR cron_secret = '' THEN
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := function_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-gpm-booking-com-secret', cron_secret
    ),
    body := jsonb_build_object('action', 'scheduled_sync')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_dispatch_booking_com_worker()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_dispatch_booking_com_worker()
  TO postgres, service_role;

DO $setup$
DECLARE
  existing_job bigint;
BEGIN
  SELECT jobid INTO existing_job
  FROM cron.job
  WHERE jobname = 'gpm-booking-com-dispatch';

  IF existing_job IS NOT NULL THEN
    PERFORM cron.unschedule(existing_job);
  END IF;

  PERFORM cron.schedule(
    'gpm-booking-com-dispatch',
    '* * * * *',
    'SELECT public.gpm_dispatch_booking_com_worker();'
  );
END;
$setup$;

NOTIFY pgrst, 'reload schema';
COMMIT;
