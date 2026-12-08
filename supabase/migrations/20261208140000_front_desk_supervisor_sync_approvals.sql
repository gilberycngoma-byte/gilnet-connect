BEGIN;

ALTER TABLE public.user_roles
  DROP CONSTRAINT IF EXISTS user_roles_role_check;

ALTER TABLE public.user_roles
  ADD CONSTRAINT user_roles_role_check
  CHECK (role IN (
    'super_admin', 'property_admin', 'property_manager', 'staff',
    'Admin', 'Manager', 'Supervisor', 'Front Desk', 'Front Desk Supervisor',
    'Housekeeping', 'Maintenance', 'Restaurant'
  ));

ALTER TABLE public.staff_members
  DROP CONSTRAINT IF EXISTS staff_members_role_check;

ALTER TABLE public.staff_members
  ADD CONSTRAINT staff_members_role_check
  CHECK (role IN (
    'super_admin', 'property_admin', 'property_manager', 'staff',
    'Admin', 'Manager', 'Supervisor', 'Front Desk', 'Front Desk Supervisor',
    'Housekeeping', 'Maintenance', 'Restaurant'
  ));

CREATE UNIQUE INDEX IF NOT EXISTS user_roles_one_front_desk_supervisor_per_property
  ON public.user_roles(property_code)
  WHERE role = 'Front Desk Supervisor';

CREATE TABLE public.operation_sync_override_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'rooms', 'reservations', 'notices', 'messages', 'payments', 'stock_movements',
    'service_bookings', 'guest_profiles', 'housekeeping_tasks', 'housekeeping_reports',
    'maintenance_requests', 'preventive_maintenance', 'lost_found',
    'night_audit_reports', 'cash_handovers'
  )),
  record_id text NOT NULL,
  payload jsonb NOT NULL,
  expected_revision integer NOT NULL CHECK (expected_revision >= 0),
  deleted boolean NOT NULL,
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);

CREATE TABLE public.operation_sync_override_approvals (
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'rooms', 'reservations', 'notices', 'messages', 'payments', 'stock_movements',
    'service_bookings', 'guest_profiles', 'housekeeping_tasks', 'housekeeping_reports',
    'maintenance_requests', 'preventive_maintenance', 'lost_found',
    'night_audit_reports', 'cash_handovers'
  )),
  record_id text NOT NULL,
  payload jsonb NOT NULL,
  expected_revision integer NOT NULL CHECK (expected_revision >= 0),
  deleted boolean NOT NULL,
  approved_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  approval_id uuid NOT NULL REFERENCES public.operation_sync_override_audit(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (property_code, kind, record_id)
);

ALTER TABLE public.operation_sync_override_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operation_sync_override_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operation_sync_override_audit FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.operation_sync_override_approvals FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.gpm_sync_override_approval_id(
  p_kind text,
  p_id text,
  p_payload jsonb,
  p_revision integer,
  p_deleted boolean
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT approval.approval_id
  FROM public.operation_sync_override_approvals AS approval
  WHERE approval.property_code = public.gpm_property()
    AND approval.kind = p_kind
    AND approval.record_id = p_id
    AND approval.payload = p_payload
    AND approval.expected_revision = p_revision
    AND approval.deleted = p_deleted
    AND approval.approved_by = auth.uid()
    AND approval.expires_at > now()
    AND public.gpm_role() = 'Front Desk Supervisor'
    AND EXISTS (
      SELECT 1
      FROM public.staff_members AS member
      WHERE member.auth_user_id = auth.uid()
        AND member.property_code = approval.property_code
        AND member.active
    )
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.gpm_sync_override_approval_id(text, text, jsonb, integer, boolean)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.gpm_approve_sync_override(
  p_kind text,
  p_id text,
  p_payload jsonb,
  p_revision integer,
  p_deleted boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c text := public.gpm_property();
  current_revision integer;
  approval_id uuid;
BEGIN
  IF auth.uid() IS NULL OR c IS NULL OR public.gpm_role() <> 'Front Desk Supervisor' THEN
    RAISE EXCEPTION 'Only the assigned Front Desk Supervisor can approve queued changes.';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.staff_members AS member
    WHERE member.auth_user_id = auth.uid()
      AND member.property_code = c
      AND member.active
  ) THEN
    RAISE EXCEPTION 'Only the active Front Desk Supervisor can approve queued changes.';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN (
    'rooms', 'reservations', 'notices', 'messages', 'payments',
    'stock_movements', 'service_bookings', 'guest_profiles', 'housekeeping_tasks',
    'housekeeping_reports', 'maintenance_requests', 'preventive_maintenance',
    'lost_found', 'night_audit_reports', 'cash_handovers'
  ) OR coalesce(p_id, '') = ''
    OR p_payload IS NULL
    OR jsonb_typeof(p_payload) <> 'object'
    OR p_revision IS NULL
    OR p_revision < 0
    OR p_deleted IS NULL
  THEN
    RAISE EXCEPTION 'The queued change is invalid or outside the approval scope.';
  END IF;
  IF p_kind = 'rooms' AND (p_deleted OR p_revision = 0) THEN
    RAISE EXCEPTION 'Room creation and deletion require an administrator.';
  END IF;
  IF p_kind = 'messages' AND (
    p_deleted
    OR coalesce(p_payload->>'receiver_type', p_payload->>'recipient_type', '') IN (
      'specific', 'individual'
    )
    OR nullif(p_payload->>'receiver_staff_id', '') IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Private messages and message deletions cannot be approved.';
  END IF;
  IF p_kind = 'rooms' AND p_payload->>'number' IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Room number does not match the queued record.';
  END IF;
  IF p_payload->>'id' IS NOT NULL AND p_payload->>'id' IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Record ID does not match the queued change.';
  END IF;
  IF p_kind = 'night_audit_reports' AND NOT EXISTS (
    SELECT 1
    FROM public.night_audit_assignees AS assignee
    JOIN public.staff_members AS member
      ON member.auth_user_id = assignee.user_id
      AND member.property_code = assignee.property_code
      AND member.active
    WHERE assignee.property_code = c
      AND assignee.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Only the assigned Front Desk Supervisor can approve Night Audit changes.';
  END IF;

  SELECT operation_row.revision
  INTO current_revision
  FROM public.operation_rows AS operation_row
  WHERE operation_row.property_code = c
    AND operation_row.kind = p_kind
    AND operation_row.id = p_id
  FOR UPDATE;

  IF coalesce(current_revision, 0) <> p_revision THEN
    RAISE EXCEPTION 'Conflict: another device changed this record. Refresh and retry.';
  END IF;

  INSERT INTO public.operation_sync_override_audit (
    property_code, kind, record_id, payload, expected_revision, deleted, approved_by
  )
  VALUES (c, p_kind, p_id, p_payload, p_revision, p_deleted, auth.uid())
  RETURNING id INTO approval_id;

  INSERT INTO public.operation_sync_override_approvals (
    property_code, kind, record_id, payload, expected_revision,
    deleted, approved_by, approval_id, expires_at
  )
  VALUES (
    c, p_kind, p_id, p_payload, p_revision, p_deleted, auth.uid(),
    approval_id, now() + interval '1 day'
  )
  ON CONFLICT (property_code, kind, record_id)
  DO UPDATE SET
    payload = excluded.payload,
    expected_revision = excluded.expected_revision,
    deleted = excluded.deleted,
    approved_by = excluded.approved_by,
    approval_id = excluded.approval_id,
    expires_at = excluded.expires_at;

  RETURN approval_id;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_approve_sync_override(text, text, jsonb, integer, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_approve_sync_override(text, text, jsonb, integer, boolean)
  TO authenticated;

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
    )
    AND (
      kind <> 'cash_handovers'
      OR public.gpm_role() IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager', 'Front Desk', 'Front Desk Supervisor', 'Restaurant'
      )
    )
  );

DO $migration$
DECLARE
  function_definition text;
  match_count integer;
  returning_marker text := 'RETURNING revision INTO result;';
  revision_guard_marker text :=
    'IF coalesce(old.revision, 0) <> p_revision THEN';
  revision_guard_start integer;
  revision_guard_end integer;
  returning_start integer;
  returning_end integer;
  body_start integer;
BEGIN
  SELECT pg_get_functiondef(
    'public.gpm_mutate(text, text, jsonb, integer, boolean)'::regprocedure
  )
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  IF strpos(function_definition, '  approval_id uuid;') > 0
    OR strpos(function_definition, '  has_sync_override boolean;') > 0
  THEN
    RAISE EXCEPTION 'gpm_mutate already contains sync override state; review this migration.';
  END IF;
  function_definition := replace(
    function_definition,
    '  result integer;',
    '  result integer;' || E'\n  approval_id uuid;' || E'\n  has_sync_override boolean;'
  );
  IF strpos(function_definition, '  has_sync_override boolean;') = 0 THEN
    RAISE EXCEPTION 'Could not add approval state to gpm_mutate.';
  END IF;
  match_count := (length(function_definition) - length(replace(
    function_definition, revision_guard_marker, ''
  ))) / length(revision_guard_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one revision guard in gpm_mutate; found %.', match_count;
  END IF;
  revision_guard_start := strpos(function_definition, revision_guard_marker);
  revision_guard_end := strpos(
    substring(function_definition FROM revision_guard_start),
    'END IF;'
  );
  IF revision_guard_start = 0 OR revision_guard_end = 0 THEN
    RAISE EXCEPTION 'Could not locate the end of the gpm_mutate revision guard.';
  END IF;
  revision_guard_end := revision_guard_start + revision_guard_end + length('END IF;') - 2;
  function_definition :=
    substring(function_definition FROM 1 FOR revision_guard_end) ||
    E'\n  approval_id := public.gpm_sync_override_approval_id(' ||
    E'\n    p_kind, p_id, p_payload, p_revision, p_deleted' ||
    E'\n  );' ||
    E'\n  has_sync_override := approval_id IS NOT NULL;' ||
    substring(function_definition FROM revision_guard_end + 1);
  IF strpos(function_definition, 'approval_id := public.gpm_sync_override_approval_id(') = 0 THEN
    RAISE EXCEPTION 'Could not bind approval state to gpm_mutate revisions.';
  END IF;
  match_count := (length(function_definition) - length(replace(
    function_definition, '  has_sync_override := approval_id IS NOT NULL;', ''
  ))) / length('  has_sync_override := approval_id IS NOT NULL;');
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one approval check in gpm_mutate; found %.', match_count;
  END IF;
  function_definition := replace(
    function_definition,
    '  has_sync_override := approval_id IS NOT NULL;',
    '  has_sync_override := approval_id IS NOT NULL;' || E'\n' ||
    '  IF p_kind = ''messages'' AND old.id IS NOT NULL AND old.is_private AND (' || E'\n' ||
    '    (old.receiver_staff_id IS DISTINCT FROM auth.uid()' || E'\n' ||
    '      AND old.payload->>''sender_staff_id'' IS DISTINCT FROM auth.uid()::text)' || E'\n' ||
    '    OR coalesce(p_payload->>''receiver_type'', p_payload->>''recipient_type'', '''')' || E'\n' ||
    '      NOT IN (''specific'', ''individual'')' || E'\n' ||
    '    OR p_payload->>''receiver_staff_id'' IS DISTINCT FROM old.receiver_staff_id::text' || E'\n' ||
    '  ) THEN' || E'\n' ||
    '    RAISE EXCEPTION ''Only message participants can update this message'';' || E'\n' ||
    '  END IF;' || E'\n' ||
    '  IF p_kind = ''messages''' || E'\n' ||
    '    AND NOT coalesce(old.is_private, false)' || E'\n' ||
    '    AND coalesce(p_payload->>''receiver_type'', p_payload->>''recipient_type'', '''')' || E'\n' ||
    '      IN (''specific'', ''individual'')' || E'\n' ||
    '    AND p_payload->>''sender_staff_id'' IS DISTINCT FROM auth.uid()::text' || E'\n' ||
    '  THEN' || E'\n' ||
    '    RAISE EXCEPTION ''Only message participants can update this message'';' || E'\n' ||
    '  END IF;' || E'\n' ||
    '  IF r = ''Front Desk Supervisor''' || E'\n' ||
    '    AND NOT has_sync_override' || E'\n' ||
    '    AND p_kind IN (''menu'', ''stock_movements'')' || E'\n' ||
    '  THEN' || E'\n' ||
    '    RAISE EXCEPTION ''Permission denied'';' || E'\n' ||
    '  END IF;'
  );
  function_definition := replace(function_definition, '''property_manager'', ''Front Desk''',
    '''property_manager'', ''Front Desk'', ''Front Desk Supervisor''');
  function_definition := replace(function_definition, '''Front Desk'', ''staff''',
    '''Front Desk'', ''Front Desk Supervisor'', ''staff''');
  match_count := (length(function_definition) - length(replace(function_definition, 'r NOT IN (', '')))
    / length('r NOT IN (');
  IF match_count = 0 THEN
    RAISE EXCEPTION 'Could not find role guards in gpm_mutate.';
  END IF;
  function_definition := replace(
    function_definition, 'r NOT IN (', 'NOT has_sync_override AND r NOT IN ('
  );
  match_count := (length(function_definition) - length(replace(
    function_definition, returning_marker, ''
  ))) / length(returning_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one return point in gpm_mutate; found %.', match_count;
  END IF;
  returning_start := strpos(function_definition, returning_marker);
  returning_end := returning_start + length(returning_marker) - 1;
  function_definition :=
    substring(function_definition FROM 1 FOR returning_end) ||
    E'\n  IF approval_id IS NOT NULL THEN' ||
    E'\n    UPDATE public.operation_sync_override_audit' ||
    E'\n    SET applied_at = now()' ||
    E'\n    WHERE id = approval_id AND applied_at IS NULL;' ||
    E'\n    DELETE FROM public.operation_sync_override_approvals AS approval' ||
    E'\n    WHERE approval.approval_id = approval_id;' ||
    E'\n  END IF;' ||
    substring(function_definition FROM returning_end + 1);
  EXECUTE rtrim(function_definition, ';');

  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  IF strpos(function_definition, '  has_sync_override boolean;') > 0 THEN
    RAISE EXCEPTION 'gpm_enforce_operational_controls already contains sync override state.';
  END IF;
  function_definition := replace(
    function_definition,
    '  r text := public.gpm_role();',
    '  r text := public.gpm_role();' || E'\n  has_sync_override boolean;'
  );
  body_start := strpos(function_definition, 'IF NEW.kind = ''rooms'' THEN');
  IF body_start = 0 THEN
    RAISE EXCEPTION 'Could not locate the room validation branch.';
  END IF;
  function_definition :=
    substring(function_definition FROM 1 FOR body_start - 1) ||
    'has_sync_override := public.gpm_sync_override_approval_id(' ||
    E'\n    NEW.kind, NEW.id, NEW.payload, greatest(NEW.revision - 1, 0), NEW.deleted' ||
    E'\n  ) IS NOT NULL;' ||
    E'\n  ' ||
    substring(function_definition FROM body_start);
IF strpos(
  function_definition, 'has_sync_override := public.gpm_sync_override_approval_id('
) = 0 THEN
  RAISE EXCEPTION 'Could not bind approval state to operational validations.';
END IF;
  function_definition := replace(function_definition, '''property_manager'', ''Front Desk''',
    '''property_manager'', ''Front Desk'', ''Front Desk Supervisor''');
  match_count := (length(function_definition) - length(replace(function_definition, 'r NOT IN (', '')))
    / length('r NOT IN (');
  IF match_count = 0 THEN
    RAISE EXCEPTION 'Could not find role guards in gpm_enforce_operational_controls.';
  END IF;
  function_definition := replace(
    function_definition, 'r NOT IN (', 'NOT has_sync_override AND r NOT IN ('
  );
  EXECUTE rtrim(function_definition, ';');

  SELECT pg_get_functiondef(
    'public.gpm_mutate_room(text, jsonb, integer, boolean)'::regprocedure
  )
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  function_definition := replace(
    function_definition,
    '  result integer;',
    '  result integer;' || E'\n  approval_id uuid;'
  );
  IF strpos(function_definition, '  approval_id uuid;') = 0 THEN
    RAISE EXCEPTION 'Could not add approval state to gpm_mutate_room.';
  END IF;
  match_count := (length(function_definition) - length(replace(
    function_definition, revision_guard_marker, ''
  ))) / length(revision_guard_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one revision guard in gpm_mutate_room; found %.', match_count;
  END IF;
  revision_guard_start := strpos(function_definition, revision_guard_marker);
  revision_guard_end := strpos(
    substring(function_definition FROM revision_guard_start),
    'END IF;'
  );
  IF revision_guard_start = 0 OR revision_guard_end = 0 THEN
    RAISE EXCEPTION 'Could not locate the end of the gpm_mutate_room revision guard.';
  END IF;
  revision_guard_end := revision_guard_start + revision_guard_end + length('END IF;') - 2;
  function_definition :=
    substring(function_definition FROM 1 FOR revision_guard_end) ||
    E'\n  approval_id := public.gpm_sync_override_approval_id(' ||
    E'\n    ''rooms'', p_id, p_payload, p_revision, p_deleted' ||
    E'\n  );' ||
    substring(function_definition FROM revision_guard_end + 1);
  match_count := (length(function_definition) - length(replace(
    function_definition, returning_marker, ''
  ))) / length(returning_marker);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one return point in gpm_mutate_room; found %.', match_count;
  END IF;
  returning_start := strpos(function_definition, returning_marker);
  returning_end := returning_start + length(returning_marker) - 1;
  function_definition :=
    substring(function_definition FROM 1 FOR returning_end) ||
    E'\n  IF approval_id IS NOT NULL THEN' ||
    E'\n    UPDATE public.operation_sync_override_audit' ||
    E'\n    SET applied_at = now()' ||
    E'\n    WHERE id = approval_id AND applied_at IS NULL;' ||
    E'\n    DELETE FROM public.operation_sync_override_approvals AS approval' ||
    E'\n    WHERE approval.approval_id = approval_id;' ||
    E'\n  END IF;' ||
    substring(function_definition FROM returning_end + 1);
  IF strpos(function_definition, 'approval_id := public.gpm_sync_override_approval_id(') = 0
    OR strpos(function_definition, 'SET applied_at = now()') = 0
  THEN
    RAISE EXCEPTION 'Could not bind room approvals to successful mutations.';
  END IF;
  EXECUTE rtrim(function_definition, ';');
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
