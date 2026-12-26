BEGIN;

CREATE OR REPLACE FUNCTION public.gpm_authenticate_staff_pin_by_name(
  p_staff_name text,
  p_property_code text,
  p_pin text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id uuid;
  v_match_count bigint;
BEGIN
  IF p_staff_name IS NULL OR p_property_code IS NULL OR p_pin IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*), (array_agg(member.auth_user_id))[1]
    INTO v_match_count, v_user_id
    FROM public.staff_members AS member
    JOIN public.user_roles AS role
      ON role.user_id = member.auth_user_id
     AND role.property_code = member.property_code
    WHERE lower(btrim(member.staff_name)) = lower(btrim(p_staff_name))
      AND member.property_code = upper(btrim(p_property_code))
      AND member.active
      AND role.role NOT IN ('Admin', 'Manager', 'Supervisor');

  IF v_match_count <> 1 OR v_user_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT public.gpm_verify_staff_pin(v_user_id, p_pin) THEN
    RETURN NULL;
  END IF;

  RETURN v_user_id;
END
$$;

REVOKE ALL ON FUNCTION public.gpm_authenticate_staff_pin_by_name(text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_authenticate_staff_pin_by_name(text, text, text)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
