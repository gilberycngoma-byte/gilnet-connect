BEGIN;

CREATE OR REPLACE FUNCTION public.gpm_has_front_desk_supervisor_sync_authority(
  p_kind text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND public.gpm_role() = 'Front Desk Supervisor'
    AND p_kind IN (
      'rooms', 'reservations', 'notices', 'menu', 'sales', 'payments',
      'stock_movements', 'service_bookings', 'guest_profiles',
      'housekeeping_tasks', 'housekeeping_reports', 'maintenance_requests',
      'preventive_maintenance', 'lost_found', 'night_audit_reports',
      'cash_handovers'
    )
    AND EXISTS (
      SELECT 1
      FROM public.staff_members AS member
      WHERE member.auth_user_id = auth.uid()
        AND member.property_code = public.gpm_property()
        AND member.active
    )
$$;

REVOKE ALL ON FUNCTION public.gpm_has_front_desk_supervisor_sync_authority(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_has_front_desk_supervisor_sync_authority(text)
  TO authenticated;

DO $migration$
DECLARE
  function_definition text;
  old_audit_guard text := $old_guard$
  ELSIF NEW.kind = 'night_audit_reports' THEN
    IF r IS NULL OR (
      NOT has_sync_override AND r NOT IN (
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
$old_guard$;
  new_audit_guard text := $new_guard$
  ELSIF NEW.kind = 'night_audit_reports' THEN
    IF r IS NULL OR (
      NOT has_sync_override AND r NOT IN (
        'Admin', 'Manager', 'Supervisor', 'Front Desk', 'Front Desk Supervisor',
        'super_admin', 'property_admin', 'property_manager'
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
    ) THEN
      RAISE EXCEPTION 'Night audit records are restricted to management or assigned staff.';
    END IF;
    IF r = 'Front Desk Supervisor'
      AND NOT public.gpm_has_front_desk_supervisor_sync_authority('night_audit_reports')
    THEN
      RAISE EXCEPTION 'Only an active Front Desk Supervisor can change Night Audit records.';
    END IF;
    IF NEW.deleted THEN
      RAISE EXCEPTION 'Night Audit records cannot be deleted.';
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF r NOT IN (
        'Admin', 'Manager', 'Supervisor', 'Front Desk Supervisor',
        'super_admin', 'property_admin', 'property_manager'
      ) THEN
        RAISE EXCEPTION 'Only a Front Desk Supervisor or management can edit Night Audit.';
      END IF;
      IF (NEW.payload - ARRAY['expected', 'actual', 'variance', 'updated_at', 'updated_by'])
        IS DISTINCT FROM
        (OLD.payload - ARRAY['expected', 'actual', 'variance', 'updated_at', 'updated_by'])
      THEN
        RAISE EXCEPTION 'Only Night Audit tender totals and variance can be edited.';
      END IF;
      IF jsonb_typeof(NEW.payload->'actual') IS DISTINCT FROM 'object'
        OR coalesce(NEW.payload->'actual'->>'Cash', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
        OR coalesce(NEW.payload->'actual'->>'Mobile', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
        OR coalesce(NEW.payload->'actual'->>'Card', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
        OR coalesce(NEW.payload->'actual'->>'Bank', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
      THEN
        RAISE EXCEPTION 'Night Audit actual tender totals must be valid non-negative amounts.';
      END IF;
    END IF;
$new_guard$;
  financial_lock_marker text :=
    'AND audit.payload->>''date'' = transaction_date' || E'\n    ) THEN';
  financial_lock_replacement text :=
    'AND audit.payload->>''date'' = transaction_date' ||
    E'\n    ) AND NOT (' ||
    E'\n      NEW.kind = ''payments''' ||
    E'\n      AND coalesce(NEW.payload->>''correction_type'', '''') = ''''' ||
    E'\n      AND coalesce(NEW.payload->>''correction_of'', '''') = ''''' ||
    E'\n      AND EXISTS (' ||
    E'\n        SELECT 1' ||
    E'\n        FROM public.operation_rows AS active_room_reservation' ||
    E'\n        WHERE active_room_reservation.property_code = NEW.property_code' ||
    E'\n          AND active_room_reservation.kind = ''reservations''' ||
    E'\n          AND active_room_reservation.id = NEW.payload->>''reservation_id''' ||
    E'\n          AND NOT active_room_reservation.deleted' ||
    E'\n          AND coalesce(' ||
    E'\n            nullif(active_room_reservation.payload->>''room_number'', ''''),' ||
    E'\n            nullif(active_room_reservation.payload->>''preferred_room'', '''')' ||
    E'\n          ) IS NOT NULL' ||
    E'\n          AND active_room_reservation.payload->>''status'' IN (' ||
    E'\n            ''Reserved'', ''Confirmed Check-In''' ||
    E'\n          )' ||
    E'\n      )' ||
    E'\n    ) THEN';
  match_count integer;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  old_audit_guard := replace(old_audit_guard, E'\r', '');
  new_audit_guard := replace(new_audit_guard, E'\r', '');

  match_count := (
    length(function_definition) - length(replace(function_definition, old_audit_guard, ''))
  ) / length(old_audit_guard);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one Night Audit guard; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, old_audit_guard, new_audit_guard);

  match_count := (
    length(function_definition) -
    length(replace(function_definition, financial_lock_marker, ''))
  ) / length(financial_lock_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one financial close guard; found %.', match_count;
  END IF;
  function_definition := replace(
    function_definition,
    financial_lock_marker,
    financial_lock_replacement
  );
  EXECUTE rtrim(function_definition, ';');
END
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
