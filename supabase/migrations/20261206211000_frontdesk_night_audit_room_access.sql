BEGIN;

DROP POLICY IF EXISTS operations_read_frontdesk_night_audit ON public.operation_rows;
CREATE POLICY operations_read_frontdesk_night_audit ON public.operation_rows
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND kind = 'night_audit_reports'
    AND public.gpm_role() = 'Front Desk'
  );

DO $migration$
DECLARE
  function_definition text;
  room_insert_guard text := $room_guard$
      IF r <> 'Admin' OR new_status <> 'Available' THEN
        RAISE EXCEPTION 'Only Admin can add a vacant room.';
      END IF;
$room_guard$;
  new_room_insert_guard text := $new_room_guard$
      IF r IS NULL OR r NOT IN ('Admin', 'Front Desk') OR new_status <> 'Available' THEN
        RAISE EXCEPTION 'Only Admin or Front Desk can add a vacant room.';
      END IF;
$new_room_guard$;
  old_audit_guard text := $audit_guard$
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
$audit_guard$;
  new_audit_guard text := $new_audit_guard$
  ELSIF NEW.kind = 'night_audit_reports' THEN
    IF r IS NULL OR (
      r NOT IN (
        'Admin', 'Manager', 'Supervisor', 'Front Desk', 'super_admin',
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
$new_audit_guard$;
  old_room_rpc_guard text := $room_rpc_guard$
  IF p_kind = 'rooms' AND old.id IS NULL AND r <> 'Admin' THEN
    RAISE EXCEPTION 'Only admins add rooms';
  END IF;
$room_rpc_guard$;
  new_room_rpc_guard text := $new_room_rpc_guard$
  IF p_kind = 'rooms' AND old.id IS NULL
    AND (r IS NULL OR r NOT IN ('Admin', 'Front Desk')) THEN
    RAISE EXCEPTION 'Only Admin or Front Desk can add rooms.';
  END IF;
$new_room_rpc_guard$;
  match_count integer;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  room_insert_guard := replace(room_insert_guard, E'\r', '');
  new_room_insert_guard := replace(new_room_insert_guard, E'\r', '');
  old_audit_guard := replace(old_audit_guard, E'\r', '');
  new_audit_guard := replace(new_audit_guard, E'\r', '');

  match_count := (length(function_definition) - length(replace(function_definition, room_insert_guard, '')))
    / length(room_insert_guard);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one room creation guard in gpm_enforce_operational_controls; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, room_insert_guard, new_room_insert_guard);

  match_count := (length(function_definition) - length(replace(function_definition, old_audit_guard, '')))
    / length(old_audit_guard);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one Night Audit role guard in gpm_enforce_operational_controls; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, old_audit_guard, new_audit_guard);
  EXECUTE rtrim(function_definition, ';');

  SELECT pg_get_functiondef('public.gpm_mutate(text, text, jsonb, integer, boolean)'::regprocedure)
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  old_room_rpc_guard := replace(old_room_rpc_guard, E'\r', '');
  new_room_rpc_guard := replace(new_room_rpc_guard, E'\r', '');
  match_count := (length(function_definition) - length(replace(function_definition, old_room_rpc_guard, '')))
    / length(old_room_rpc_guard);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one room creation guard in gpm_mutate; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, old_room_rpc_guard, new_room_rpc_guard);
  EXECUTE rtrim(function_definition, ';');
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
