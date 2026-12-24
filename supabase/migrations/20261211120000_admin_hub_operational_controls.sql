BEGIN;

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS operational_reset_revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS operational_sync_revision bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.admin_hub_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email text,
  action text NOT NULL,
  summary text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_hub_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_hub_audit_logs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_hub_audit_logs TO service_role;

CREATE INDEX IF NOT EXISTS admin_hub_audit_logs_created_at_idx
  ON public.admin_hub_audit_logs (created_at DESC);

DROP POLICY IF EXISTS activity_logs_super_admin_read ON public.activity_logs;
CREATE POLICY activity_logs_super_admin_read
  ON public.activity_logs
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'super_admin') = 'true');

CREATE OR REPLACE FUNCTION public.admin_hub_request_property_sync(target_property_code text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  new_revision bigint;
BEGIN
  UPDATE public.properties
  SET operational_sync_revision = operational_sync_revision + 1
  WHERE code = upper(btrim(target_property_code))
  RETURNING operational_sync_revision INTO new_revision;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Property not found.';
  END IF;

  RETURN new_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_hub_request_property_sync(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_hub_request_property_sync(text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.admin_hub_request_all_property_sync()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  property_count integer;
BEGIN
  UPDATE public.properties
  SET operational_sync_revision = operational_sync_revision + 1;
  GET DIAGNOSTICS property_count = ROW_COUNT;
  RETURN property_count;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_hub_request_all_property_sync()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_hub_request_all_property_sync()
  TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_request_property_sync()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  property_code text := public.gpm_property();
  property_role text := public.gpm_role();
  new_revision bigint;
BEGIN
  IF auth.uid() IS NULL OR property_code IS NULL
    OR property_role NOT IN ('property_admin', 'Admin') THEN
    RAISE EXCEPTION 'Only the Property Admin can request a property sync.';
  END IF;

  UPDATE public.properties
  SET operational_sync_revision = operational_sync_revision + 1
  WHERE code = property_code
  RETURNING operational_sync_revision INTO new_revision;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The assigned property was not found.';
  END IF;

  INSERT INTO public.admin_hub_audit_logs (
    actor_user_id, actor_email, action, summary, target_type, target_id
  )
  VALUES (
    auth.uid(),
    auth.jwt() ->> 'email',
    'property_sync_signal_sent',
    'Requested a sync for property ' || property_code || '.',
    'property',
    property_code
  );

  RETURN new_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_request_property_sync()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_request_property_sync()
  TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_hub_reset_property_data(
  target_property_code text,
  audit_actor_id uuid DEFAULT NULL,
  audit_actor_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  normalized_code text := upper(btrim(target_property_code));
  v_property_id uuid;
  v_reset_revision bigint;
  v_sync_revision bigint;
  deleted_records integer := 0;
  affected_records integer := 0;
  rooms_vacated integer := 0;
BEGIN
  SELECT p.id, p.operational_reset_revision
    INTO v_property_id, v_reset_revision
    FROM public.properties AS p
   WHERE p.code = normalized_code
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Property not found.';
  END IF;

  EXECUTE 'ALTER TABLE public.operation_rows DISABLE TRIGGER gpm_operational_controls';

  UPDATE public.operation_rows
     SET payload = jsonb_set(
       payload - ARRAY['guestName', 'checkIn', 'checkOut', 'reservationId', 'dnd', 'pax'],
       '{status}',
       to_jsonb(CASE WHEN payload ->> 'status' = 'Occupied' THEN 'Dirty' ELSE payload ->> 'status' END),
       true
     ),
         revision = revision + 1
   WHERE property_code = normalized_code
     AND kind = 'rooms'
     AND NOT deleted
     AND (
       payload ->> 'status' = 'Occupied'
       OR payload ? 'guestName'
       OR payload ? 'reservationId'
     );
  GET DIAGNOSTICS rooms_vacated = ROW_COUNT;

  EXECUTE 'ALTER TABLE public.operation_rows ENABLE TRIGGER gpm_operational_controls';

  DELETE FROM public.operation_rows
   WHERE property_code = normalized_code
     AND kind IN (
       'reservations',
       'sales',
       'payments',
       'stock_movements',
       'service_bookings',
       'guest_profiles'
     );
  GET DIAGNOSTICS deleted_records = ROW_COUNT;

  DELETE FROM public.guest_profiles
   WHERE property_code = normalized_code;
  GET DIAGNOSTICS affected_records = ROW_COUNT;
  deleted_records := deleted_records + affected_records;

  DELETE FROM public.payments
   WHERE public.payments.property_id = v_property_id;
  GET DIAGNOSTICS affected_records = ROW_COUNT;
  deleted_records := deleted_records + affected_records;

  UPDATE public.properties
     SET operational_reset_revision = v_reset_revision + 1,
         operational_sync_revision = operational_sync_revision + 1
   WHERE code = normalized_code
   RETURNING operational_reset_revision, operational_sync_revision
    INTO v_reset_revision, v_sync_revision;

  IF audit_actor_id IS NOT NULL THEN
    INSERT INTO public.admin_hub_audit_logs (
      actor_user_id, actor_email, action, summary, target_type, target_id
    )
    VALUES (
      audit_actor_id,
      audit_actor_email,
      'property_data_reset',
      'Reset ' || deleted_records || ' operational records and cleared occupancy for property ' || normalized_code || '.',
      'property',
      normalized_code
    );
  END IF;

  RETURN jsonb_build_object(
    'deleted_records', deleted_records,
    'rooms_vacated', rooms_vacated,
    'reset_revision', v_reset_revision,
    'sync_revision', v_sync_revision
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_hub_reset_property_data(text, uuid, text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_hub_reset_property(target_property_code text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.admin_hub_reset_property_data(target_property_code);
$$;

REVOKE ALL ON FUNCTION public.admin_hub_reset_property(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_hub_reset_property(text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_reset_own_property_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  property_code text := public.gpm_property();
  property_role text := public.gpm_role();
BEGIN
  IF auth.uid() IS NULL OR property_code IS NULL
    OR property_role NOT IN ('property_admin', 'Admin') THEN
    RAISE EXCEPTION 'Only the Property Admin can reset this property.';
  END IF;

  RETURN public.admin_hub_reset_property_data(
    property_code,
    auth.uid(),
    auth.jwt() ->> 'email'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_reset_own_property_data()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_reset_own_property_data()
  TO authenticated;

ALTER FUNCTION public.gpm_mutate(text, text, jsonb, integer, boolean)
  RENAME TO gpm_mutate_before_reset_revision;
REVOKE ALL ON FUNCTION public.gpm_mutate_before_reset_revision(text, text, jsonb, integer, boolean)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.gpm_mutate(
  p_kind text,
  p_id text,
  p_payload jsonb,
  p_revision integer,
  p_reset_revision bigint,
  p_deleted boolean DEFAULT false
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  property_code text := public.gpm_property();
  current_reset_revision bigint;
BEGIN
  SELECT operational_reset_revision
    INTO current_reset_revision
    FROM public.properties
   WHERE code = property_code;

  IF property_code IS NULL OR current_reset_revision IS NULL
    OR p_reset_revision IS DISTINCT FROM current_reset_revision THEN
    RAISE EXCEPTION 'Property data was reset. Refresh this device before syncing.';
  END IF;

  RETURN public.gpm_mutate_before_reset_revision(
    p_kind, p_id, p_payload, p_revision, p_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_mutate(text, text, jsonb, integer, bigint, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_mutate(text, text, jsonb, integer, bigint, boolean)
  TO authenticated;

ALTER FUNCTION public.gpm_mutate_room(text, jsonb, integer, boolean)
  RENAME TO gpm_mutate_room_before_reset_revision;
REVOKE ALL ON FUNCTION public.gpm_mutate_room_before_reset_revision(text, jsonb, integer, boolean)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.gpm_mutate_room(
  p_id text,
  p_payload jsonb,
  p_revision integer,
  p_reset_revision bigint,
  p_deleted boolean DEFAULT false
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  property_code text := public.gpm_property();
  current_reset_revision bigint;
BEGIN
  SELECT operational_reset_revision
    INTO current_reset_revision
    FROM public.properties
   WHERE code = property_code;

  IF property_code IS NULL OR current_reset_revision IS NULL
    OR p_reset_revision IS DISTINCT FROM current_reset_revision THEN
    RAISE EXCEPTION 'Property data was reset. Refresh this device before syncing.';
  END IF;

  RETURN public.gpm_mutate_room_before_reset_revision(
    p_id, p_payload, p_revision, p_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_mutate_room(text, jsonb, integer, bigint, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_mutate_room(text, jsonb, integer, bigint, boolean)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
