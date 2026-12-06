BEGIN;

CREATE TABLE public.night_audit_assignees (
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  assigned_by uuid NOT NULL REFERENCES auth.users(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_code, user_id)
);

ALTER TABLE public.night_audit_assignees ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.night_audit_assignees FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.night_audit_assignees TO authenticated;

CREATE POLICY night_audit_assignees_read ON public.night_audit_assignees
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND (
      (
        user_id = auth.uid()
        AND EXISTS (
          SELECT 1
          FROM public.staff_members AS member
          WHERE member.auth_user_id = auth.uid()
            AND member.property_code = night_audit_assignees.property_code
            AND member.active
        )
      )
      OR public.gpm_role() IN ('Admin', 'property_admin', 'super_admin')
    )
  );

CREATE POLICY night_audit_assignees_read_reports ON public.operation_rows
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND kind = 'night_audit_reports'
    AND EXISTS (
      SELECT 1
      FROM public.night_audit_assignees AS assignee
      JOIN public.staff_members AS member
        ON member.auth_user_id = assignee.user_id
        AND member.property_code = assignee.property_code
        AND member.active
      JOIN public.user_roles AS role_row
        ON role_row.user_id = assignee.user_id
        AND role_row.property_code = assignee.property_code
      WHERE assignee.property_code = operation_rows.property_code
        AND assignee.user_id = auth.uid()
        AND role_row.role NOT IN (
          'Admin', 'Manager', 'Supervisor',
          'super_admin', 'property_admin', 'property_manager'
        )
    )
  );

CREATE OR REPLACE FUNCTION public.gpm_set_night_audit_assignees(p_user_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c text := public.gpm_property();
  r text := public.gpm_role();
BEGIN
  IF auth.uid() IS NULL OR c IS NULL OR r NOT IN ('Admin', 'property_admin', 'super_admin') THEN
    RAISE EXCEPTION 'Only the property Admin can assign Night Audit staff.';
  END IF;
  IF p_user_ids IS NULL
    OR cardinality(p_user_ids) > 2
    OR array_position(p_user_ids, NULL) IS NOT NULL
    OR (
      SELECT count(*) <> count(DISTINCT user_id)
      FROM unnest(p_user_ids) AS selected(user_id)
    )
  THEN
    RAISE EXCEPTION 'Choose no more than two different Night Audit staff members.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM unnest(p_user_ids) AS selected(user_id)
    LEFT JOIN public.staff_members AS member
      ON member.auth_user_id = selected.user_id
      AND member.property_code = c
      AND member.active
    LEFT JOIN public.user_roles AS role_row
      ON role_row.user_id = selected.user_id
      AND role_row.property_code = c
    WHERE member.auth_user_id IS NULL
      OR role_row.user_id IS NULL
      OR role_row.role IN (
        'Admin', 'Manager', 'Supervisor',
        'super_admin', 'property_admin', 'property_manager'
      )
  ) THEN
    RAISE EXCEPTION 'Night Audit can only be assigned to active staff at this property.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(c || ':night-audit-assignees')::bigint);
  DELETE FROM public.night_audit_assignees
  WHERE property_code = c;
  INSERT INTO public.night_audit_assignees(property_code, user_id, assigned_by)
  SELECT c, selected.user_id, auth.uid()
  FROM unnest(p_user_ids) AS selected(user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_set_night_audit_assignees(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_set_night_audit_assignees(uuid[]) TO authenticated;

DO $migration$
DECLARE
  function_definition text;
  old_audit_guard text := $old_guard$
  ELSIF NEW.kind = 'night_audit_reports' THEN
    IF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager'
    ) OR NEW.deleted OR TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'Night audit records are management-only and immutable.';
    END IF;
$old_guard$;
  new_audit_guard text := $new_guard$
  ELSIF NEW.kind = 'night_audit_reports' THEN
    IF (
      r NOT IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.night_audit_assignees AS assignee
        JOIN public.staff_members AS member
          ON member.auth_user_id = assignee.user_id
          AND member.property_code = assignee.property_code
          AND member.active
        JOIN public.user_roles AS role_row
          ON role_row.user_id = assignee.user_id
          AND role_row.property_code = assignee.property_code
        WHERE assignee.property_code = NEW.property_code
          AND assignee.user_id = auth.uid()
          AND role_row.role NOT IN (
            'Admin', 'Manager', 'Supervisor',
            'super_admin', 'property_admin', 'property_manager'
          )
      )
    ) OR NEW.deleted OR TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'Night audit records are management-only or assigned and immutable.';
    END IF;
$new_guard$;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  old_audit_guard := replace(old_audit_guard, E'\r', '');
  new_audit_guard := replace(new_audit_guard, E'\r', '');
  IF strpos(function_definition, old_audit_guard) = 0 THEN
    RAISE EXCEPTION 'The Night Audit permission guard has changed; update this migration before applying it.';
  END IF;
  function_definition := replace(function_definition, old_audit_guard, new_audit_guard);
  EXECUTE rtrim(function_definition, ';');
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
