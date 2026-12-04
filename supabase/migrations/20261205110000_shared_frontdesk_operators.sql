BEGIN;

CREATE TABLE public.frontdesk_operator_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  operator_name text NOT NULL CHECK (char_length(btrim(operator_name)) BETWEEN 1 AND 80),
  pin_hash text NOT NULL,
  is_on_duty boolean NOT NULL DEFAULT false,
  last_shift_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX frontdesk_operator_profiles_name_unique
  ON public.frontdesk_operator_profiles (property_code, lower(operator_name));
CREATE UNIQUE INDEX frontdesk_operator_profiles_one_on_duty
  ON public.frontdesk_operator_profiles (property_code)
  WHERE is_on_duty;

ALTER TABLE public.frontdesk_operator_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.frontdesk_operator_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  property_code,
  operator_name,
  is_on_duty,
  last_shift_started_at,
  created_at,
  updated_at
) ON public.frontdesk_operator_profiles TO authenticated;

CREATE POLICY "Property staff can view front desk operators"
  ON public.frontdesk_operator_profiles
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.user_roles AS role
      WHERE role.user_id = auth.uid()
        AND role.property_code = frontdesk_operator_profiles.property_code
    )
  );

CREATE OR REPLACE FUNCTION public.gpm_save_frontdesk_operator(
  p_operator_id uuid,
  p_name text,
  p_pin text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_property_code text;
  v_role text;
  v_operator_id uuid;
  v_pin_hash text;
BEGIN
  SELECT property_code, role
    INTO v_property_code, v_role
    FROM public.user_roles
   WHERE user_id = auth.uid();

  IF v_property_code IS NULL OR v_role NOT IN (
    'Admin', 'Manager', 'Supervisor', 'property_admin', 'property_manager'
  ) THEN
    RAISE EXCEPTION 'Only property management can manage Front Desk operators.';
  END IF;
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Enter an operator name of 1 to 80 characters.';
  END IF;
  IF p_pin IS NOT NULL AND p_pin !~ '^[0-9]{6}$' THEN
    RAISE EXCEPTION 'Operator PINs must contain exactly six digits.';
  END IF;
  IF p_operator_id IS NULL AND p_pin IS NULL THEN
    RAISE EXCEPTION 'Enter a six-digit PIN for this operator.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_property_code || ':frontdesk-operators')::bigint);

  IF EXISTS (
    SELECT 1
    FROM public.frontdesk_operator_profiles
    WHERE property_code = v_property_code
      AND lower(operator_name) = lower(btrim(p_name))
      AND id IS DISTINCT FROM p_operator_id
  ) THEN
    RAISE EXCEPTION 'An operator with that name already exists.';
  END IF;

  IF p_operator_id IS NULL THEN
    IF (
      SELECT count(*)
      FROM public.frontdesk_operator_profiles
      WHERE property_code = v_property_code
    ) >= 4 THEN
      RAISE EXCEPTION 'A property can have up to four Front Desk operators.';
    END IF;

    v_pin_hash := extensions.crypt(p_pin, extensions.gen_salt('bf'));
    INSERT INTO public.frontdesk_operator_profiles (
      property_code,
      operator_name,
      pin_hash
    )
    VALUES (v_property_code, btrim(p_name), v_pin_hash)
    RETURNING id INTO v_operator_id;
  ELSE
    IF p_pin IS NOT NULL THEN
      v_pin_hash := extensions.crypt(p_pin, extensions.gen_salt('bf'));
    END IF;

    UPDATE public.frontdesk_operator_profiles
       SET operator_name = btrim(p_name),
           pin_hash = coalesce(v_pin_hash, pin_hash),
           updated_at = now()
     WHERE id = p_operator_id
       AND property_code = v_property_code
    RETURNING id INTO v_operator_id;

    IF v_operator_id IS NULL THEN
      RAISE EXCEPTION 'Front Desk operator not found.';
    END IF;
  END IF;

  RETURN v_operator_id;
END
$$;

CREATE OR REPLACE FUNCTION public.gpm_delete_frontdesk_operator(p_operator_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_property_code text;
  v_role text;
BEGIN
  SELECT property_code, role
    INTO v_property_code, v_role
    FROM public.user_roles
   WHERE user_id = auth.uid();

  IF v_property_code IS NULL OR v_role NOT IN (
    'Admin', 'Manager', 'Supervisor', 'property_admin', 'property_manager'
  ) THEN
    RAISE EXCEPTION 'Only property management can manage Front Desk operators.';
  END IF;

  DELETE FROM public.frontdesk_operator_profiles
   WHERE id = p_operator_id
     AND property_code = v_property_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Front Desk operator not found.';
  END IF;
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION public.gpm_authenticate_frontdesk_operator(
  p_operator_id uuid,
  p_pin text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_property_code text;
  v_role text;
  v_pin_hash text;
  v_attempts integer;
  v_attempt_key text := 'frontdesk-operator:' || p_operator_id::text;
BEGIN
  SELECT property_code, role
    INTO v_property_code, v_role
    FROM public.user_roles
   WHERE user_id = auth.uid();

  IF v_property_code IS NULL OR v_role <> 'Front Desk' OR p_operator_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT pin_hash
    INTO v_pin_hash
    FROM public.frontdesk_operator_profiles
   WHERE id = p_operator_id
     AND property_code = v_property_code;
  IF v_pin_hash IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.staff_login_attempts (property_code, email_key)
  VALUES (v_property_code, v_attempt_key)
  ON CONFLICT (property_code, email_key) DO UPDATE
    SET attempts = CASE
      WHEN public.staff_login_attempts.window_started_at < now() - interval '15 minutes' THEN 1
      ELSE public.staff_login_attempts.attempts + 1
    END,
    window_started_at = CASE
      WHEN public.staff_login_attempts.window_started_at < now() - interval '15 minutes' THEN now()
      ELSE public.staff_login_attempts.window_started_at
    END
  RETURNING attempts INTO v_attempts;

  IF v_attempts > 10 OR p_pin IS NULL OR p_pin !~ '^[0-9]{6}$' THEN
    RETURN false;
  END IF;
  IF extensions.crypt(p_pin, v_pin_hash) <> v_pin_hash THEN
    RETURN false;
  END IF;

  DELETE FROM public.staff_login_attempts
   WHERE property_code = v_property_code
     AND email_key = v_attempt_key;

  PERFORM pg_advisory_xact_lock(hashtext(v_property_code || ':frontdesk-operators')::bigint);
  UPDATE public.frontdesk_operator_profiles
     SET is_on_duty = false,
         updated_at = now()
   WHERE property_code = v_property_code
     AND is_on_duty;
  UPDATE public.frontdesk_operator_profiles
     SET is_on_duty = true,
         last_shift_started_at = now(),
         updated_at = now()
   WHERE id = p_operator_id
     AND property_code = v_property_code;
  RETURN FOUND;
END
$$;

CREATE OR REPLACE FUNCTION public.gpm_mark_frontdesk_operator_on_duty()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_property_code text;
  v_role text;
BEGIN
  SELECT property_code, role
    INTO v_property_code, v_role
    FROM public.user_roles
   WHERE user_id = auth.uid();

  IF v_property_code IS NULL OR v_role <> 'Front Desk' THEN
    RAISE EXCEPTION 'Only Front Desk can update its shift status.';
  END IF;

  UPDATE public.frontdesk_operator_profiles
     SET last_shift_started_at = now(),
         updated_at = now()
   WHERE property_code = v_property_code
     AND is_on_duty;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION public.gpm_save_frontdesk_operator(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gpm_delete_frontdesk_operator(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gpm_authenticate_frontdesk_operator(uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.gpm_mark_frontdesk_operator_on_duty()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_save_frontdesk_operator(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_delete_frontdesk_operator(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_authenticate_frontdesk_operator(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_mark_frontdesk_operator_on_duty() TO authenticated;

DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'frontdesk_operator_profiles'
    )
  THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.frontdesk_operator_profiles;
  END IF;
END
$publication$;

NOTIFY pgrst, 'reload schema';

COMMIT;
