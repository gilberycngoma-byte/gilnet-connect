BEGIN;

ALTER TABLE public.work_shifts
  DROP CONSTRAINT IF EXISTS work_shifts_shift_pattern_check,
  DROP CONSTRAINT IF EXISTS work_shifts_unique;

ALTER TABLE public.work_shifts
  ALTER COLUMN shift_pattern SET DEFAULT 'Morning',
  ADD CONSTRAINT work_shifts_shift_pattern_check
    CHECK (shift_pattern IN ('Morning', 'Afternoon', 'Night')),
  ADD CONSTRAINT work_shifts_unique
    UNIQUE (property_code, shift_date, department, shift_pattern);

ALTER TABLE public.staff_members
  ADD COLUMN IF NOT EXISTS shift_pattern text NOT NULL DEFAULT 'Morning';

ALTER TABLE public.staff_members
  DROP CONSTRAINT IF EXISTS staff_members_department_check;
ALTER TABLE public.staff_members
  ADD CONSTRAINT staff_members_department_check
  CHECK (department IN (
    'Maintenance', 'Security', 'Housekeeping', 'Cleaning', 'Human Resource',
    'Front Office', 'Food and Beverage', 'Admin'
  ));

ALTER TABLE public.staff_members
  DROP CONSTRAINT IF EXISTS staff_members_shift_pattern_check,
  ADD CONSTRAINT staff_members_shift_pattern_check
    CHECK (shift_pattern IN ('Morning', 'Afternoon', 'Night'));

ALTER TABLE public.staff_attendance
  ADD COLUMN IF NOT EXISTS shift_pattern text NOT NULL DEFAULT 'Morning';

ALTER TABLE public.staff_attendance
  DROP CONSTRAINT IF EXISTS staff_attendance_shift_pattern_check,
  ADD CONSTRAINT staff_attendance_shift_pattern_check
    CHECK (shift_pattern IN ('Morning', 'Afternoon', 'Night'));

ALTER TABLE public.work_shifts
  ADD COLUMN IF NOT EXISTS shift_start time NOT NULL DEFAULT time '07:00',
  ADD COLUMN IF NOT EXISTS shift_end time NOT NULL DEFAULT time '17:00';

UPDATE public.work_shifts
SET
  shift_start = CASE shift_pattern
    WHEN 'Afternoon' THEN time '14:00'
    WHEN 'Night' THEN time '17:00'
    ELSE time '07:00'
  END,
  shift_end = CASE shift_pattern
    WHEN 'Afternoon' THEN time '22:00'
    WHEN 'Night' THEN time '07:00'
    ELSE time '17:00'
  END,
  reporting_time = CASE shift_pattern
    WHEN 'Afternoon' THEN time '14:00'
    WHEN 'Night' THEN time '17:00'
    ELSE time '07:00'
  END;

ALTER TABLE public.staff_attendance
  ADD COLUMN IF NOT EXISTS shift_start time,
  ADD COLUMN IF NOT EXISTS shift_end time;

CREATE TABLE IF NOT EXISTS public.staff_shift_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  staff_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  day_index integer NOT NULL CHECK (day_index BETWEEN 0 AND 6),
  shift_pattern text NOT NULL CHECK (shift_pattern IN ('Morning', 'Afternoon', 'Night', 'Off')),
  start_time time NOT NULL,
  end_time time NOT NULL,
  confirmed_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_shift_assignments_unique UNIQUE (property_code, staff_user_id, week_start, day_index)
);

ALTER TABLE public.staff_shift_assignments ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_shift_assignments TO authenticated;
GRANT ALL ON public.staff_shift_assignments TO service_role;

CREATE POLICY staff_shift_assignments_read ON public.staff_shift_assignments
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND (
      staff_user_id = auth.uid()
      OR public.gpm_role() IN ('Admin', 'Manager', 'Supervisor')
    )
  );

CREATE POLICY staff_shift_assignments_staff_write ON public.staff_shift_assignments
  FOR ALL TO authenticated
  USING (
    property_code = public.gpm_property()
    AND staff_user_id = auth.uid()
  )
  WITH CHECK (
    property_code = public.gpm_property()
    AND staff_user_id = auth.uid()
  );

CREATE POLICY staff_shift_assignments_management_write ON public.staff_shift_assignments
  FOR ALL TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_role() IN ('Admin', 'Manager', 'Supervisor')
  )
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_role() IN ('Admin', 'Manager', 'Supervisor')
  );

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

  SELECT * INTO v_row
  FROM public.staff_attendance
  WHERE property_code = v_code AND user_id = v_uid AND shift_date = v_date;
  IF FOUND THEN RETURN v_row; END IF;

  v_minutes := extract(hour FROM v_now)::integer * 60 + extract(minute FROM v_now)::integer;
  v_reporting_minutes := extract(hour FROM v_reporting)::integer * 60 + extract(minute FROM v_reporting)::integer;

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

NOTIFY pgrst, 'reload schema';
COMMIT;
