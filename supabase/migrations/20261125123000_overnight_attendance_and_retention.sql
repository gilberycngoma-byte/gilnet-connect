BEGIN;

ALTER TABLE public.staff_attendance
  ADD COLUMN IF NOT EXISTS check_in_method text NOT NULL DEFAULT 'Manual',
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE public.staff_attendance
  DROP CONSTRAINT IF EXISTS staff_attendance_user_id_fkey,
  DROP CONSTRAINT IF EXISTS staff_attendance_check_in_method_check;

ALTER TABLE public.staff_attendance
  ADD CONSTRAINT staff_attendance_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT staff_attendance_check_in_method_check
    CHECK (check_in_method IN ('Wi-Fi', 'Manual'));

CREATE OR REPLACE FUNCTION public.gpm_check_in()
RETURNS public.staff_attendance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text;
  v_role text;
  v_name text;
  v_department text;
  v_shift_pattern text := 'Morning';
  v_assignment_pattern text;
  v_assignment_start time;
  v_has_assignment boolean := false;
  v_date date := (now() AT TIME ZONE 'Africa/Lusaka')::date;
  v_now time := (now() AT TIME ZONE 'Africa/Lusaka')::time;
  v_reporting time := time '07:00';
  v_grace integer := 10;
  v_shift public.work_shifts%ROWTYPE;
  v_row public.staff_attendance%ROWTYPE;
  v_minutes integer;
  v_reporting_minutes integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Sign in first.'; END IF;

  SELECT property_code, role INTO v_code, v_role
  FROM public.user_roles WHERE user_id = v_uid;
  IF v_code IS NULL THEN RAISE EXCEPTION 'Your account is not assigned to a property.'; END IF;

  SELECT name INTO v_name FROM public.profiles
  WHERE id = v_uid AND property_code = v_code;
  IF v_name IS NULL THEN RAISE EXCEPTION 'Your staff profile is missing.'; END IF;

  SELECT department, shift_pattern
    INTO v_department, v_shift_pattern
  FROM public.staff_members
  WHERE auth_user_id = v_uid AND property_code = v_code AND active;

  SELECT * INTO v_row
  FROM public.staff_attendance
  WHERE property_code = v_code AND user_id = v_uid AND check_out IS NULL
  ORDER BY shift_date DESC, check_in DESC
  LIMIT 1;
  IF FOUND THEN RETURN v_row; END IF;

  v_department := coalesce(
    nullif(v_department, ''),
    CASE v_role
      WHEN 'Admin' THEN 'Admin'
      WHEN 'Manager' THEN 'Admin'
      WHEN 'Supervisor' THEN 'Admin'
      WHEN 'Housekeeping' THEN 'Housekeeping'
      WHEN 'Maintenance' THEN 'Maintenance'
      WHEN 'Restaurant' THEN 'Food and Beverage'
      ELSE 'Front Office'
    END
  );
  v_shift_pattern := coalesce(nullif(v_shift_pattern, ''), 'Morning');

  SELECT shift_pattern, start_time
    INTO v_assignment_pattern, v_assignment_start
  FROM public.staff_shift_assignments
  WHERE property_code = v_code
    AND staff_user_id = v_uid
    AND week_start = date_trunc('week', v_date::timestamp)::date
    AND day_index = extract(isodow FROM v_date)::integer - 1;

  IF FOUND THEN
    IF v_assignment_pattern = 'Off' THEN
      RAISE EXCEPTION 'You are scheduled off today.';
    END IF;
    v_has_assignment := true;
    v_shift_pattern := v_assignment_pattern;
  END IF;

  SELECT * INTO v_row
  FROM public.staff_attendance
  WHERE property_code = v_code AND user_id = v_uid AND shift_date = v_date;
  IF FOUND THEN RETURN v_row; END IF;

  SELECT * INTO v_shift
  FROM public.work_shifts
  WHERE property_code = v_code
    AND shift_date = v_date
    AND department = v_department
    AND shift_pattern = v_shift_pattern;

  IF FOUND THEN
    v_reporting := v_shift.reporting_time;
    v_grace := v_shift.grace_minutes;
  END IF;
  IF v_has_assignment THEN
    v_reporting := v_assignment_start;
  END IF;

  v_minutes := extract(hour FROM v_now)::integer * 60 + extract(minute FROM v_now)::integer;
  v_reporting_minutes := extract(hour FROM v_reporting)::integer * 60
    + extract(minute FROM v_reporting)::integer;

  INSERT INTO public.staff_attendance (
    property_code, user_id, staff_name, department, shift_pattern, shift_date,
    check_in, reporting_time, grace_minutes, is_late, late_minutes
  )
  VALUES (
    v_code, v_uid, v_name, v_department, v_shift_pattern, v_date, now(),
    v_reporting, v_grace,
    v_minutes > v_reporting_minutes + v_grace,
    greatest(0, v_minutes - v_reporting_minutes)
  )
  ON CONFLICT (property_code, user_id, shift_date) DO NOTHING
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    SELECT * INTO v_row
    FROM public.staff_attendance
    WHERE property_code = v_code AND user_id = v_uid AND shift_date = v_date;
  END IF;
  RETURN v_row;
END;
$$;

COMMIT;
