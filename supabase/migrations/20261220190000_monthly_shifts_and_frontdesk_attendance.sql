BEGIN;

CREATE OR REPLACE FUNCTION public.gpm_frontdesk_operator_staff_id(p_operator_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_property_code text;
  v_role text;
  v_operator_name text;
  v_staff_ids uuid[];
BEGIN
  SELECT property_code, role
    INTO v_property_code, v_role
    FROM public.user_roles
   WHERE user_id = auth.uid();
  IF v_property_code IS NULL OR v_role <> 'Front Desk' THEN
    RAISE EXCEPTION 'Only the shared Front Desk account can access operator attendance.';
  END IF;

  SELECT operator_name
    INTO v_operator_name
    FROM public.frontdesk_operator_profiles
   WHERE id = p_operator_id
     AND property_code = v_property_code
     AND is_on_duty;
  IF v_operator_name IS NULL THEN
    RAISE EXCEPTION 'Verify the Front Desk operator PIN before accessing attendance.';
  END IF;

  SELECT array_agg(profile.id)
    INTO v_staff_ids
    FROM public.staff_members AS member
    JOIN public.profiles AS profile
      ON profile.id = member.auth_user_id
     AND profile.property_code = member.property_code
   WHERE member.property_code = v_property_code
     AND member.active
     AND lower(btrim(profile.name)) = lower(btrim(v_operator_name));

  IF coalesce(cardinality(v_staff_ids), 0) <> 1 THEN
    RAISE EXCEPTION 'The operator name must match exactly one active staff profile.';
  END IF;
  RETURN v_staff_ids[1];
END
$$;

CREATE OR REPLACE FUNCTION public.gpm_start_frontdesk_operator_shift(
  p_operator_id uuid,
  p_pin text
)
RETURNS public.staff_attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_shared_user_id uuid := auth.uid();
  v_previous_operator_id uuid;
  v_previous_operator_name text;
  v_previous_staff_user_id uuid;
  v_previous_staff_ids uuid[];
  v_property_code text;
  v_role text;
  v_staff_user_id uuid;
  v_name text;
  v_department text;
  v_staff_shift_pattern text := 'Morning';
  v_shift_pattern text;
  v_assignment_pattern text;
  v_assignment_start time;
  v_week_start date;
  v_day_index integer;
  v_date date := (now() AT TIME ZONE 'Africa/Lusaka')::date;
  v_now time := (now() AT TIME ZONE 'Africa/Lusaka')::time;
  v_reporting time;
  v_grace integer := 10;
  v_minutes integer;
  v_reporting_minutes integer;
  v_row public.staff_attendance%ROWTYPE;
BEGIN
  SELECT property_code, role
    INTO v_property_code, v_role
    FROM public.user_roles
   WHERE user_id = v_shared_user_id;
  IF v_property_code IS NULL OR v_role <> 'Front Desk' THEN
    RAISE EXCEPTION 'Only the shared Front Desk account can start an operator shift.';
  END IF;
  SELECT id, operator_name
    INTO v_previous_operator_id, v_previous_operator_name
    FROM public.frontdesk_operator_profiles
   WHERE property_code = v_property_code
     AND is_on_duty;
  IF v_previous_operator_id IS NOT NULL THEN
    SELECT array_agg(profile.id)
      INTO v_previous_staff_ids
      FROM public.staff_members AS member
      JOIN public.profiles AS profile
        ON profile.id = member.auth_user_id
       AND profile.property_code = member.property_code
     WHERE member.property_code = v_property_code
       AND member.active
       AND lower(btrim(profile.name)) = lower(btrim(v_previous_operator_name));
    IF cardinality(v_previous_staff_ids) = 1 THEN
      v_previous_staff_user_id := v_previous_staff_ids[1];
    END IF;
  END IF;
  IF NOT public.gpm_authenticate_frontdesk_operator(p_operator_id, p_pin) THEN
    RAISE EXCEPTION 'The PIN was incorrect or the operator is unavailable.';
  END IF;

  v_staff_user_id := public.gpm_frontdesk_operator_staff_id(p_operator_id);
  SELECT profile.name, member.department, member.shift_pattern
    INTO v_name, v_department, v_staff_shift_pattern
    FROM public.staff_members AS member
    JOIN public.profiles AS profile
      ON profile.id = member.auth_user_id
     AND profile.property_code = member.property_code
   WHERE member.auth_user_id = v_staff_user_id
     AND member.property_code = v_property_code
     AND member.active;
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'The Front Desk operator has no active matching staff profile.';
  END IF;
  IF v_previous_staff_user_id IS NOT NULL
     AND v_previous_staff_user_id <> v_staff_user_id
  THEN
    UPDATE public.staff_attendance
       SET check_out = now()
     WHERE property_code = v_property_code
       AND user_id = v_previous_staff_user_id
       AND check_out IS NULL;
  END IF;

  SELECT *
    INTO v_row
    FROM public.staff_attendance
   WHERE property_code = v_property_code
     AND user_id = v_staff_user_id
     AND shift_date = v_date;
  IF FOUND THEN RETURN v_row; END IF;

  SELECT *
    INTO v_row
    FROM public.staff_attendance
   WHERE property_code = v_property_code
     AND user_id = v_staff_user_id
     AND check_out IS NULL
     AND shift_date = v_date - 1
     AND shift_pattern = 'Night'
     AND v_now < time '07:00'
   ORDER BY check_in DESC
   LIMIT 1;
  IF FOUND THEN RETURN v_row; END IF;

  v_department := coalesce(nullif(v_department, ''), 'Front Office');
  v_shift_pattern := coalesce(nullif(v_staff_shift_pattern, ''), 'Morning');
  v_day_index := extract(isodow FROM v_date)::integer - 1;
  v_week_start := date_trunc('week', v_date::timestamp)::date;

  SELECT shift_pattern, start_time
    INTO v_assignment_pattern, v_assignment_start
    FROM public.staff_shift_assignments
   WHERE property_code = v_property_code
     AND staff_user_id = v_staff_user_id
     AND week_start = v_week_start
     AND day_index = v_day_index;
  IF FOUND THEN
    IF v_assignment_pattern = 'Off' THEN
      RAISE EXCEPTION 'You are scheduled off today.';
    END IF;
    v_shift_pattern := v_assignment_pattern;
  END IF;

  v_reporting := CASE v_shift_pattern
    WHEN 'Afternoon' THEN time '14:00'
    WHEN 'Night' THEN time '17:00'
    ELSE time '07:00'
  END;
  SELECT reporting_time, grace_minutes
    INTO v_reporting, v_grace
    FROM public.work_shifts
   WHERE property_code = v_property_code
     AND shift_date = v_date
     AND department = v_department
     AND shift_pattern = v_shift_pattern;
  IF FOUND AND v_assignment_start IS NOT NULL THEN
    v_reporting := v_assignment_start;
  ELSIF NOT FOUND THEN
    v_reporting := CASE v_shift_pattern
      WHEN 'Afternoon' THEN time '14:00'
      WHEN 'Night' THEN time '17:00'
      ELSE time '07:00'
    END;
    IF v_assignment_start IS NOT NULL THEN
      v_reporting := v_assignment_start;
    END IF;
    v_grace := 10;
  END IF;

  v_minutes := extract(hour FROM v_now)::integer * 60 + extract(minute FROM v_now)::integer;
  v_reporting_minutes :=
    extract(hour FROM v_reporting)::integer * 60 + extract(minute FROM v_reporting)::integer;

  INSERT INTO public.staff_attendance (
    property_code, user_id, staff_name, department, shift_pattern, shift_date,
    check_in, check_in_method, reporting_time, grace_minutes, is_late, late_minutes
  )
  VALUES (
    v_property_code, v_staff_user_id, v_name, v_department, v_shift_pattern, v_date,
    now(), 'Manual', v_reporting, v_grace,
    v_minutes > v_reporting_minutes + v_grace,
    greatest(0, v_minutes - v_reporting_minutes)
  )
  ON CONFLICT (property_code, user_id, shift_date) DO NOTHING
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    SELECT *
      INTO v_row
      FROM public.staff_attendance
     WHERE property_code = v_property_code
       AND user_id = v_staff_user_id
       AND shift_date = v_date;
  END IF;
  RETURN v_row;
END
$$;

CREATE OR REPLACE FUNCTION public.gpm_frontdesk_operator_attendance(p_date date)
RETURNS SETOF public.staff_attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff_user_id uuid;
  v_property_code text;
  v_now time := (now() AT TIME ZONE 'Africa/Lusaka')::time;
BEGIN
  SELECT property_code
    INTO v_property_code
    FROM public.user_roles
   WHERE user_id = auth.uid()
     AND role = 'Front Desk';
  IF v_property_code IS NULL THEN
    RAISE EXCEPTION 'Only the shared Front Desk account can view operator attendance.';
  END IF;
  SELECT public.gpm_frontdesk_operator_staff_id(operator.id)
    INTO v_staff_user_id
    FROM public.frontdesk_operator_profiles AS operator
   WHERE operator.property_code = v_property_code
     AND operator.is_on_duty;
  IF v_staff_user_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT attendance.*
    FROM public.staff_attendance AS attendance
   WHERE attendance.property_code = v_property_code
     AND attendance.user_id = v_staff_user_id
     AND (
       attendance.shift_date = p_date
       OR (
         p_date = (now() AT TIME ZONE 'Africa/Lusaka')::date
         AND attendance.shift_date = p_date - 1
         AND attendance.shift_pattern = 'Night'
         AND attendance.check_out IS NULL
         AND v_now < time '07:00'
       )
     )
   ORDER BY attendance.shift_date DESC, attendance.check_in DESC
   LIMIT 1;
END
$$;

CREATE OR REPLACE FUNCTION public.gpm_frontdesk_operator_check_out()
RETURNS public.staff_attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_property_code text;
  v_staff_user_id uuid;
  v_row public.staff_attendance%ROWTYPE;
BEGIN
  SELECT property_code
    INTO v_property_code
    FROM public.user_roles
   WHERE user_id = auth.uid()
     AND role = 'Front Desk';
  IF v_property_code IS NULL THEN
    RAISE EXCEPTION 'Only the shared Front Desk account can check out its operator.';
  END IF;

  SELECT public.gpm_frontdesk_operator_staff_id(operator.id)
    INTO v_staff_user_id
    FROM public.frontdesk_operator_profiles AS operator
   WHERE operator.property_code = v_property_code
     AND operator.is_on_duty;
  IF v_staff_user_id IS NULL THEN
    RAISE EXCEPTION 'Verify an operator before checking out.';
  END IF;

  UPDATE public.staff_attendance
     SET check_out = now()
   WHERE id = (
     SELECT attendance.id
       FROM public.staff_attendance AS attendance
      WHERE attendance.property_code = v_property_code
        AND attendance.user_id = v_staff_user_id
        AND attendance.check_out IS NULL
      ORDER BY attendance.shift_date DESC, attendance.check_in DESC
      LIMIT 1
   )
  RETURNING * INTO v_row;
  IF NOT FOUND THEN RAISE EXCEPTION 'The operator is not checked in.'; END IF;
  RETURN v_row;
END
$$;

REVOKE ALL ON FUNCTION public.gpm_frontdesk_operator_staff_id(uuid),
  public.gpm_start_frontdesk_operator_shift(uuid, text),
  public.gpm_frontdesk_operator_attendance(date),
  public.gpm_frontdesk_operator_check_out()
  FROM PUBLIC, anon;
CREATE POLICY staff_shift_assignments_frontdesk_operator_read
  ON public.staff_shift_assignments
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_role() = 'Front Desk'
    AND staff_user_id = (
      SELECT public.gpm_frontdesk_operator_staff_id(operator.id)
        FROM public.frontdesk_operator_profiles AS operator
       WHERE operator.property_code = public.gpm_property()
         AND operator.is_on_duty
    )
  );
CREATE POLICY staff_shift_assignments_frontdesk_operator_insert
  ON public.staff_shift_assignments
  FOR INSERT TO authenticated
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_role() = 'Front Desk'
    AND staff_user_id = (
      SELECT public.gpm_frontdesk_operator_staff_id(operator.id)
        FROM public.frontdesk_operator_profiles AS operator
       WHERE operator.property_code = public.gpm_property()
         AND operator.is_on_duty
    )
  );
CREATE POLICY staff_shift_assignments_frontdesk_operator_update
  ON public.staff_shift_assignments
  FOR UPDATE TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_role() = 'Front Desk'
    AND staff_user_id = (
      SELECT public.gpm_frontdesk_operator_staff_id(operator.id)
        FROM public.frontdesk_operator_profiles AS operator
       WHERE operator.property_code = public.gpm_property()
         AND operator.is_on_duty
    )
  )
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_role() = 'Front Desk'
    AND staff_user_id = (
      SELECT public.gpm_frontdesk_operator_staff_id(operator.id)
        FROM public.frontdesk_operator_profiles AS operator
       WHERE operator.property_code = public.gpm_property()
         AND operator.is_on_duty
    )
  );
GRANT EXECUTE ON FUNCTION public.gpm_frontdesk_operator_staff_id(uuid),
  public.gpm_start_frontdesk_operator_shift(uuid, text),
  public.gpm_frontdesk_operator_attendance(date),
  public.gpm_frontdesk_operator_check_out()
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
