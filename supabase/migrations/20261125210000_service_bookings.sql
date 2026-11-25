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
      'stock_movements',
      'service_bookings'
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
  booking_date text;
  booking_type text;
  start_time text;
  end_time text;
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
  IF p_kind = 'service_bookings' THEN
    IF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin', 'property_admin', 'property_manager',
      'Front Desk', 'staff'
    ) THEN
      RAISE EXCEPTION 'Permission denied';
    END IF;
    IF p_deleted THEN
      RAISE EXCEPTION 'Service booking history cannot be deleted.';
    END IF;
    IF p_payload->>'id' IS DISTINCT FROM p_id
      OR p_payload->>'property_code' IS DISTINCT FROM c
      OR p_payload->>'booking_type' NOT IN (
        'Conference hall', 'Garden', 'Catering', 'Meeting room'
      )
      OR p_payload->>'status' NOT IN ('Reserved', 'Completed', 'Cancelled')
      OR length(btrim(coalesce(p_payload->>'event_name', ''))) = 0
      OR length(btrim(coalesce(p_payload->>'customer_name', ''))) = 0
      OR coalesce(p_payload->>'booking_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR coalesce(p_payload->>'start_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR coalesce(p_payload->>'end_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR coalesce(p_payload->>'attendees', '') !~ '^[1-9][0-9]{0,4}$'
      OR coalesce(p_payload->>'quoted_price', '') !~ '^(0|[1-9][0-9]{0,8})(\.[0-9]{1,2})?$'
    THEN
      RAISE EXCEPTION 'Service booking details are invalid.';
    END IF;

    booking_date := p_payload->>'booking_date';
    booking_type := p_payload->>'booking_type';
    start_time := p_payload->>'start_time';
    end_time := p_payload->>'end_time';

    IF end_time <= start_time THEN
      RAISE EXCEPTION 'Booking end time must be after its start time.';
    END IF;
    IF booking_date::date::text <> booking_date THEN
      RAISE EXCEPTION 'Booking date is invalid.';
    END IF;
    IF old.id IS NOT NULL AND old.payload->>'status' IN ('Completed', 'Cancelled')
      AND old.payload->>'status' IS DISTINCT FROM p_payload->>'status'
    THEN
      RAISE EXCEPTION 'Completed or cancelled bookings cannot be reopened.';
    END IF;
    IF p_payload->>'status' = 'Reserved' THEN
      PERFORM pg_advisory_xact_lock(
        hashtext(c || ':' || booking_type || ':' || booking_date)::bigint
      );
      IF EXISTS (
        SELECT 1
        FROM public.operation_rows AS existing
        WHERE existing.property_code = c
          AND existing.kind = 'service_bookings'
          AND existing.id <> p_id
          AND NOT existing.deleted
          AND existing.payload->>'status' = 'Reserved'
          AND existing.payload->>'booking_type' = booking_type
          AND existing.payload->>'booking_date' = booking_date
          AND existing.payload->>'start_time' < end_time
          AND existing.payload->>'end_time' > start_time
      ) THEN
        RAISE EXCEPTION 'This service already has an overlapping booking.';
      END IF;
    END IF;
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

COMMIT;
