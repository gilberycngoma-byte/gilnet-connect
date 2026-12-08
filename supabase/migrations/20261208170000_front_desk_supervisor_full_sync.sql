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
    AND (
      p_kind <> 'night_audit_reports'
      OR EXISTS (
        SELECT 1
        FROM public.night_audit_assignees AS assignee
        WHERE assignee.property_code = public.gpm_property()
          AND assignee.user_id = auth.uid()
      )
    )
$$;

REVOKE ALL ON FUNCTION public.gpm_has_front_desk_supervisor_sync_authority(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_has_front_desk_supervisor_sync_authority(text)
  TO authenticated;

ALTER TABLE public.operation_sync_override_audit
  DROP CONSTRAINT IF EXISTS operation_sync_override_audit_kind_check;
ALTER TABLE public.operation_sync_override_audit
  ADD CONSTRAINT operation_sync_override_audit_kind_check
  CHECK (kind IN (
    'rooms', 'reservations', 'notices', 'messages', 'menu', 'sales', 'payments',
    'stock_movements', 'service_bookings', 'guest_profiles', 'housekeeping_tasks',
    'housekeeping_reports', 'maintenance_requests', 'preventive_maintenance',
    'lost_found', 'night_audit_reports', 'cash_handovers'
  ));

DO $migration$
DECLARE
  function_definition text;
  override_marker text := '  has_sync_override := approval_id IS NOT NULL;';
  override_replacement text :=
    '  has_sync_override := approval_id IS NOT NULL OR ' ||
    'public.gpm_has_front_desk_supervisor_sync_authority(p_kind);';
  return_marker text := 'RETURN result;';
  return_replacement text :=
    'IF approval_id IS NULL AND ' ||
    'public.gpm_has_front_desk_supervisor_sync_authority(p_kind) THEN' ||
    E'\n    INSERT INTO public.operation_sync_override_audit (' ||
    E'\n      property_code, kind, record_id, payload, expected_revision,' ||
    E'\n      deleted, approved_by, applied_at' ||
    E'\n    ) VALUES (' ||
    E'\n      c, p_kind, p_id, p_payload, p_revision, p_deleted, auth.uid(), now()' ||
    E'\n    );' ||
    E'\n  END IF;' ||
    E'\n  RETURN result;';
  room_return_replacement text :=
    'IF approval_id IS NULL AND ' ||
    'public.gpm_has_front_desk_supervisor_sync_authority(''rooms'') THEN' ||
    E'\n    INSERT INTO public.operation_sync_override_audit (' ||
    E'\n      property_code, kind, record_id, payload, expected_revision,' ||
    E'\n      deleted, approved_by, applied_at' ||
    E'\n    ) VALUES (' ||
    E'\n      c, ''rooms'', p_id, p_payload, p_revision, p_deleted, auth.uid(), now()' ||
    E'\n    );' ||
    E'\n  END IF;' ||
    E'\n  RETURN result;';
  trigger_override_marker text :=
    'has_sync_override := public.gpm_sync_override_approval_id(' ||
    E'\n    NEW.kind, NEW.id, NEW.payload, greatest(NEW.revision - 1, 0), NEW.deleted' ||
    E'\n  ) IS NOT NULL;';
  trigger_override_replacement text :=
    'has_sync_override := public.gpm_sync_override_approval_id(' ||
    E'\n    NEW.kind, NEW.id, NEW.payload, greatest(NEW.revision - 1, 0), NEW.deleted' ||
    E'\n  ) IS NOT NULL OR ' ||
    'public.gpm_has_front_desk_supervisor_sync_authority(NEW.kind);';
  room_branch_marker text := 'IF NEW.kind = ''rooms'' THEN';
  room_branch_replacement text :=
    room_branch_marker ||
    E'\n    IF r = ''Front Desk Supervisor'' AND (TG_OP = ''INSERT'' OR NEW.deleted) THEN' ||
    E'\n      RAISE EXCEPTION ''Room creation and deletion require an administrator.'';' ||
    E'\n    END IF;';
  match_count integer;
BEGIN
  SELECT pg_get_functiondef(
    'public.gpm_mutate(text, text, jsonb, integer, boolean)'::regprocedure
  )
  INTO function_definition;

  match_count := (
    length(function_definition) - length(replace(function_definition, override_marker, ''))
  ) / length(override_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one sync override assignment in gpm_mutate; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, override_marker, override_replacement);

  match_count := (
    length(function_definition) - length(replace(function_definition, return_marker, ''))
  ) / length(return_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one return point in gpm_mutate; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, return_marker, return_replacement);
  EXECUTE rtrim(function_definition, ';');

  SELECT pg_get_functiondef(
    'public.gpm_mutate_room(text, jsonb, integer, boolean)'::regprocedure
  )
  INTO function_definition;

  match_count := (
    length(function_definition) - length(replace(function_definition, return_marker, ''))
  ) / length(return_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one return point in gpm_mutate_room; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, return_marker, room_return_replacement);
  EXECUTE rtrim(function_definition, ';');

  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;

  match_count := (
    length(function_definition) -
    length(replace(function_definition, trigger_override_marker, ''))
  ) / length(trigger_override_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION
      'Expected one trigger sync override assignment; found %.',
      match_count;
  END IF;
  function_definition := replace(
    function_definition,
    trigger_override_marker,
    trigger_override_replacement
  );

  match_count := (
    length(function_definition) -
    length(replace(function_definition, room_branch_marker, ''))
  ) / length(room_branch_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one room validation branch; found %.', match_count;
  END IF;
  function_definition := replace(
    function_definition,
    room_branch_marker,
    room_branch_replacement
  );
  EXECUTE rtrim(function_definition, ';');
END
$migration$;

DROP POLICY IF EXISTS operations_read ON public.operation_rows;
CREATE POLICY operations_read ON public.operation_rows
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND (
      kind <> 'messages'
      OR NOT is_private
      OR receiver_staff_id = auth.uid()
      OR payload->>'sender_staff_id' = auth.uid()::text
    )
    AND (
      kind <> 'guest_profiles'
      OR public.gpm_role() IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager', 'Front Desk', 'Front Desk Supervisor'
      )
    )
    AND (
      kind <> 'night_audit_reports'
      OR public.gpm_role() IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager'
      )
      OR public.gpm_has_front_desk_supervisor_sync_authority('night_audit_reports')
    )
    AND (
      kind <> 'cash_handovers'
      OR public.gpm_role() IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager', 'Front Desk', 'Front Desk Supervisor', 'Restaurant'
      )
    )
  );

NOTIFY pgrst, 'reload schema';
COMMIT;
