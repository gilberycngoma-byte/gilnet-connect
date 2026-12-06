CREATE OR REPLACE FUNCTION public.gpm_record_activity(
  p_id text,
  p_action text,
  p_room_number text DEFAULT NULL,
  p_amount numeric DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_property_code text := public.gpm_property();
  v_activity_role text := public.gpm_role();
  v_activity_user text;
BEGIN
  IF auth.uid() IS NULL OR v_property_code IS NULL OR v_activity_role IS NULL THEN
    RAISE EXCEPTION 'Sign in with an assigned property account to record activity';
  END IF;
  IF p_id IS NULL OR length(p_id) > 100
     OR p_action IS NULL OR length(trim(p_action)) = 0 OR length(p_action) > 500 THEN
    RAISE EXCEPTION 'A valid activity ID and action are required';
  END IF;
  IF p_amount IS NOT NULL AND p_amount < 0 THEN
    RAISE EXCEPTION 'Activity amount cannot be negative';
  END IF;

  SELECT coalesce(nullif(profile.name, ''), auth.jwt()->>'email', 'Staff')
    INTO v_activity_user
    FROM public.profiles AS profile
   WHERE profile.id = auth.uid();
  v_activity_user := coalesce(v_activity_user, auth.jwt()->>'email', 'Staff');

  INSERT INTO public.activity_logs (
    property_code, id, user_id, user_name, role, action, room_number, amount
  )
  VALUES (
    v_property_code, p_id, auth.uid(), v_activity_user, v_activity_role,
    trim(p_action), p_room_number, p_amount
  )
  ON CONFLICT (property_code, id) DO NOTHING;

  RETURN p_id;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_record_activity(text, text, text, numeric)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_record_activity(text, text, text, numeric)
  TO authenticated;
