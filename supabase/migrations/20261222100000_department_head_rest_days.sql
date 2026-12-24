BEGIN;

ALTER TABLE public.user_roles
  DROP CONSTRAINT IF EXISTS user_roles_role_check;

ALTER TABLE public.user_roles
  ADD CONSTRAINT user_roles_role_check
  CHECK (role IN (
    'super_admin', 'property_admin', 'property_manager', 'staff',
    'Admin', 'Manager', 'Supervisor', 'Head of Department',
    'Front Desk', 'Front Desk Supervisor', 'Housekeeping', 'Maintenance', 'Restaurant'
  ));

ALTER TABLE public.staff_members
  DROP CONSTRAINT IF EXISTS staff_members_role_check;

ALTER TABLE public.staff_members
  ADD CONSTRAINT staff_members_role_check
  CHECK (role IN (
    'super_admin', 'property_admin', 'property_manager', 'staff',
    'Admin', 'Manager', 'Supervisor', 'Head of Department',
    'Front Desk', 'Front Desk Supervisor', 'Housekeeping', 'Maintenance', 'Restaurant'
  ));

CREATE OR REPLACE FUNCTION public.gpm_department_head_department()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT member.department
    FROM public.staff_members AS member
    JOIN public.user_roles AS role
      ON role.user_id = member.auth_user_id
     AND role.property_code = member.property_code
   WHERE role.user_id = auth.uid()
     AND role.role = 'Head of Department'
     AND member.property_code = public.gpm_property()
     AND member.active
   LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.gpm_is_department_head_staff(p_staff_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_staff_user_id IS NOT NULL
     AND public.gpm_department_head_department() IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.staff_members AS member
        WHERE member.auth_user_id = p_staff_user_id
          AND member.property_code = public.gpm_property()
          AND member.active
          AND member.department = public.gpm_department_head_department()
     )
$$;

CREATE OR REPLACE FUNCTION public.gpm_department_head_schedule_roster()
RETURNS TABLE(id uuid, name text, department text, role text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_property_code text := public.gpm_property();
  v_department text := public.gpm_department_head_department();
BEGIN
  IF v_department IS NULL THEN
    RAISE EXCEPTION 'Head of Department requires an active staff profile with a department.';
  END IF;

  RETURN QUERY
  SELECT profile.id, profile.name, member.department, coalesce(user_role.role, 'Front Desk')
    FROM public.staff_members AS member
    JOIN public.profiles AS profile
      ON profile.id = member.auth_user_id
     AND profile.property_code = member.property_code
    LEFT JOIN public.user_roles AS user_role
      ON user_role.user_id = member.auth_user_id
     AND user_role.property_code = member.property_code
   WHERE member.property_code = v_property_code
     AND member.department = v_department
     AND member.active
   ORDER BY profile.name;
END
$$;

REVOKE ALL ON FUNCTION public.gpm_department_head_department(),
  public.gpm_is_department_head_staff(uuid),
  public.gpm_department_head_schedule_roster()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_department_head_department(),
  public.gpm_is_department_head_staff(uuid),
  public.gpm_department_head_schedule_roster()
  TO authenticated;

DROP POLICY IF EXISTS staff_shift_assignments_staff_write
  ON public.staff_shift_assignments;

CREATE POLICY staff_shift_assignments_department_head_read
  ON public.staff_shift_assignments
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_is_department_head_staff(staff_user_id)
  );

CREATE POLICY staff_shift_assignments_department_head_insert
  ON public.staff_shift_assignments
  FOR INSERT TO authenticated
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_is_department_head_staff(staff_user_id)
  );

CREATE POLICY staff_shift_assignments_department_head_update
  ON public.staff_shift_assignments
  FOR UPDATE TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_is_department_head_staff(staff_user_id)
  )
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_is_department_head_staff(staff_user_id)
  );

NOTIFY pgrst, 'reload schema';
COMMIT;
