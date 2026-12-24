BEGIN;

CREATE TABLE IF NOT EXISTS public.gpm_user_presence (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS gpm_user_presence_last_seen_idx
  ON public.gpm_user_presence (last_seen_at DESC);

ALTER TABLE public.gpm_user_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gpm_user_presence FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.gpm_user_presence FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.gpm_user_presence TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_touch_presence()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  current_property_code text;
BEGIN
  IF current_user_id IS NULL THEN
    RAISE EXCEPTION 'Sign in to update online status.';
  END IF;

  SELECT ur.property_code
  INTO current_property_code
  FROM public.user_roles AS ur
  WHERE ur.user_id = current_user_id;

  IF current_property_code IS NULL THEN
    RAISE EXCEPTION 'This account is not assigned to a property.';
  END IF;

  INSERT INTO public.gpm_user_presence (user_id, property_code, last_seen_at)
  VALUES (current_user_id, current_property_code, now())
  ON CONFLICT (user_id) DO UPDATE
    SET property_code = EXCLUDED.property_code,
        last_seen_at = EXCLUDED.last_seen_at;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_touch_presence() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_touch_presence() TO authenticated;

COMMIT;
