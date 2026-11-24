CREATE TABLE public.activity_logs (
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  id text NOT NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  user_name text NOT NULL,
  role text NOT NULL,
  action text NOT NULL,
  room_number text,
  amount numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_code, id)
);

GRANT SELECT ON public.activity_logs TO authenticated;
ALTER TABLE public.activity_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY activity_logs_property_read
  ON public.activity_logs
  FOR SELECT TO authenticated
  USING (property_code = public.gpm_property());

CREATE FUNCTION public.gpm_record_activity(
  p_id text,
  p_action text,
  p_room_number text DEFAULT NULL,
  p_amount numeric DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  property_code text := public.gpm_property();
  activity_role text := public.gpm_role();
  activity_user text;
BEGIN
  IF auth.uid() IS NULL OR property_code IS NULL OR activity_role IS NULL THEN
    RAISE EXCEPTION 'Sign in with an assigned property account to record activity';
  END IF;
  IF p_id IS NULL OR length(p_id) > 100
     OR p_action IS NULL OR length(trim(p_action)) = 0 OR length(p_action) > 500 THEN
    RAISE EXCEPTION 'A valid activity ID and action are required';
  END IF;
  IF p_amount IS NOT NULL AND p_amount < 0 THEN
    RAISE EXCEPTION 'Activity amount cannot be negative';
  END IF;

  SELECT coalesce(nullif(name, ''), auth.jwt()->>'email', 'Staff')
    INTO activity_user
    FROM public.profiles
   WHERE id = auth.uid();
  activity_user := coalesce(activity_user, auth.jwt()->>'email', 'Staff');

  INSERT INTO public.activity_logs (
    property_code, id, user_id, user_name, role, action, room_number, amount
  )
  VALUES (
    property_code, p_id, auth.uid(), activity_user, activity_role,
    trim(p_action), p_room_number, p_amount
  )
  ON CONFLICT (property_code, id) DO NOTHING;

  RETURN p_id;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_record_activity(text, text, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_record_activity(text, text, text, numeric) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'activity_logs'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.activity_logs;
  END IF;
END
$$;
