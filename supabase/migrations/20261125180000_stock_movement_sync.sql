BEGIN;

ALTER TABLE public.operation_rows
  DROP CONSTRAINT IF EXISTS operation_rows_kind_check;

ALTER TABLE public.operation_rows
  ADD CONSTRAINT operation_rows_kind_check
  CHECK (
    kind IN (
      'rooms',
      'reservations',
      'notices',
      'messages',
      'menu',
      'sales',
      'payments',
      'stock_movements'
    )
  );

CREATE OR REPLACE FUNCTION public.gpm_mutate(
  p_kind text,
  p_id text,
  p_payload jsonb,
  p_revision integer,
  p_deleted boolean DEFAULT false
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r text := public.gpm_role();
  c text := public.gpm_property();
  old public.operation_rows;
  result integer;
BEGIN
  IF c IS NULL THEN RAISE EXCEPTION 'No property access'; END IF;

  SELECT * INTO old
  FROM public.operation_rows
  WHERE property_code = c AND kind = p_kind AND id = p_id
  FOR UPDATE;

  IF coalesce(old.revision, 0) <> p_revision THEN
    RAISE EXCEPTION 'Conflict: another device changed this record. Refresh and retry.';
  END IF;
  IF p_kind = 'menu' AND r NOT IN (
    'Admin', 'Manager', 'Supervisor', 'super_admin', 'property_admin', 'property_manager', 'Restaurant'
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;
  IF p_kind = 'sales' AND r NOT IN (
    'Admin', 'Manager', 'Supervisor', 'super_admin', 'property_admin', 'property_manager',
    'Front Desk', 'staff', 'Restaurant'
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;
  IF p_kind = 'reservations' AND r NOT IN (
    'Admin', 'Manager', 'Supervisor', 'super_admin', 'property_admin', 'property_manager',
    'Front Desk', 'staff'
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;
  IF p_kind = 'stock_movements' AND r NOT IN (
    'Admin', 'Manager', 'Supervisor', 'super_admin', 'property_admin', 'property_manager', 'Restaurant'
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;
  IF p_kind = 'payments' AND r NOT IN (
    'Admin', 'Manager', 'Front Desk', 'property_admin', 'property_manager'
  ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;
  IF p_kind IN ('payments', 'reservations', 'stock_movements') AND p_deleted THEN
    RAISE EXCEPTION 'Payment, guest, and stock movement history cannot be deleted.';
  END IF;
  IF p_kind = 'rooms' AND r NOT IN ('Admin', 'Manager', 'Front Desk')
    AND NOT (
      NOT p_deleted
      AND old.id IS NOT NULL
      AND p_payload->>'status' = 'Available'
      AND (p_payload - ARRAY['status', 'guestName', 'checkIn', 'checkOut', 'reservationId', 'dnd'])
        = (old.payload - ARRAY['status', 'guestName', 'checkIn', 'checkOut', 'reservationId', 'dnd'])
    ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;
  IF p_kind = 'rooms' AND old.id IS NULL AND r <> 'Admin' THEN
    RAISE EXCEPTION 'Only admins add rooms';
  END IF;
  IF p_kind = 'notices' AND r NOT IN ('Admin', 'Manager', 'Front Desk')
    AND (
      old.id IS NULL
      OR p_deleted
      OR (p_payload - ARRAY['seen_by', 'is_completed', 'completed_by', 'completed_photo'])
        <> (old.payload - ARRAY['seen_by', 'is_completed', 'completed_by', 'completed_photo'])
    ) THEN
    RAISE EXCEPTION 'Permission denied';
  END IF;

  INSERT INTO public.operation_rows(property_code, kind, id, payload, revision, deleted)
  VALUES (c, p_kind, p_id, p_payload, p_revision + 1, p_deleted)
  ON CONFLICT (property_code, kind, id)
  DO UPDATE SET
    payload = excluded.payload,
    revision = excluded.revision,
    deleted = excluded.deleted
  RETURNING revision INTO result;
  RETURN result;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'operation_rows'
    ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.operation_rows;
  END IF;
END;
$$;

COMMIT;
