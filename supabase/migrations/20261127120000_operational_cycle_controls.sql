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
      'service_bookings',
      'guest_profiles',
      'housekeeping_tasks',
      'housekeeping_reports',
      'maintenance_requests',
      'preventive_maintenance',
      'lost_found',
      'night_audit_reports',
      'cash_handovers'
    )
  );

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
        'property_admin', 'property_manager', 'Front Desk'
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
        'property_admin', 'property_manager', 'Front Desk', 'Restaurant'
      )
    )
  );

CREATE OR REPLACE FUNCTION public.gpm_enforce_operational_controls()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r text := public.gpm_role();
  old_status text;
  new_status text;
  reservation_room text;
  reservation_id text;
  reservation_payload jsonb;
  reservation_check_in date;
  reservation_check_out date;
  room_total numeric;
  folio_total numeric;
  amount_paid numeric;
  due_date text;
  transaction_date text;
BEGIN
  IF NEW.kind = 'rooms' THEN
    IF NEW.payload->>'number' IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION 'Room number does not match the record ID.';
    END IF;

    IF NEW.deleted THEN
      IF TG_OP = 'INSERT' OR r NOT IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager'
      ) OR OLD.payload->>'status' = 'Occupied' THEN
        RAISE EXCEPTION 'Only management can delete a vacant room.';
      END IF;
      RETURN NEW;
    END IF;

    new_status := NEW.payload->>'status';
    IF new_status IS NULL OR new_status NOT IN (
      'Available', 'Occupied', 'Dirty', 'Cleaning', 'Inspected', 'Out of Order'
    ) THEN
      RAISE EXCEPTION 'Room status is invalid.';
    END IF;

    IF TG_OP = 'INSERT' THEN
      IF r <> 'Admin' OR new_status <> 'Available' THEN
        RAISE EXCEPTION 'Only Admin can add a vacant room.';
      END IF;
      RETURN NEW;
    END IF;

    old_status := OLD.payload->>'status';
    IF old_status IS DISTINCT FROM new_status THEN
      IF NOT (
        (old_status = 'Available' AND new_status = 'Occupied')
        OR (old_status = 'Occupied' AND new_status = 'Dirty')
        OR (old_status = 'Dirty' AND new_status = 'Cleaning')
        OR (old_status = 'Cleaning' AND new_status = 'Inspected')
        OR (old_status = 'Inspected' AND new_status = 'Available')
        OR (old_status = 'Out of Order' AND new_status = 'Dirty')
        OR (old_status <> 'Occupied' AND new_status = 'Out of Order')
      ) THEN
        RAISE EXCEPTION 'Room status transition is not allowed.';
      END IF;

      IF r = 'Front Desk' AND NOT (
        (old_status = 'Available' AND new_status = 'Occupied')
        OR (old_status = 'Occupied' AND new_status = 'Dirty')
      ) THEN
        RAISE EXCEPTION 'Front Desk can only check rooms in or out.';
      ELSIF r = 'Housekeeping' AND NOT (
        (old_status = 'Dirty' AND new_status = 'Cleaning')
        OR (old_status = 'Cleaning' AND new_status = 'Inspected')
        OR (old_status = 'Inspected' AND new_status = 'Available')
      ) THEN
        RAISE EXCEPTION 'Housekeeping can only perform room turnover steps.';
      ELSIF r = 'Maintenance' AND NOT (
        (old_status <> 'Occupied' AND new_status = 'Out of Order')
        OR (old_status = 'Out of Order' AND new_status = 'Dirty')
      ) THEN
        RAISE EXCEPTION 'Maintenance can only block or release vacant rooms.';
      ELSIF r NOT IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager', 'Front Desk',
        'Housekeeping', 'Maintenance'
      ) THEN
        RAISE EXCEPTION 'Permission denied.';
      END IF;
    ELSIF r IN ('Housekeeping', 'Maintenance') AND NEW.payload <> OLD.payload THEN
      RAISE EXCEPTION 'Only management or Front Desk can edit room details.';
    ELSIF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk',
      'Housekeeping', 'Maintenance'
    ) THEN
      RAISE EXCEPTION 'Permission denied.';
    END IF;

    IF new_status = 'Occupied'
      AND (
        old_status IS DISTINCT FROM 'Occupied'
        OR NEW.payload->>'reservationId' IS DISTINCT FROM OLD.payload->>'reservationId'
      )
    THEN
      reservation_id := NEW.payload->>'reservationId';
      IF coalesce(reservation_id, '') = '' THEN
        RAISE EXCEPTION 'Check-in requires a linked reservation.';
      END IF;

      SELECT payload INTO reservation_payload
      FROM public.operation_rows
      WHERE property_code = NEW.property_code
        AND kind = 'reservations'
        AND id = reservation_id
        AND NOT deleted
      FOR SHARE;

      IF reservation_payload IS NULL
        OR reservation_payload->>'room_number' IS DISTINCT FROM NEW.id
        OR reservation_payload->>'status' NOT IN ('Reserved', 'Confirmed Check-In')
      THEN
        RAISE EXCEPTION 'Check-in requires an active reservation assigned to this room.';
      END IF;

      IF coalesce(reservation_payload->>'check_in_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR coalesce(reservation_payload->>'check_out_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR reservation_payload->>'check_out_date' < reservation_payload->>'check_in_date'
        OR (
          reservation_payload->>'check_out_date' = reservation_payload->>'check_in_date'
          AND reservation_payload->>'rate_plan' IS DISTINCT FROM 'Day Rest'
        )
      THEN
        RAISE EXCEPTION 'The reservation dates are invalid.';
      END IF;
      IF (reservation_payload->>'check_in_date')::date::text
          IS DISTINCT FROM reservation_payload->>'check_in_date'
        OR (reservation_payload->>'check_out_date')::date::text
          IS DISTINCT FROM reservation_payload->>'check_out_date'
      THEN
        RAISE EXCEPTION 'The reservation dates are invalid.';
      END IF;

      PERFORM pg_advisory_xact_lock(hashtext(NEW.property_code || ':' || NEW.id)::bigint);
      IF EXISTS (
        SELECT 1
        FROM public.operation_rows AS other_reservation
        WHERE other_reservation.property_code = NEW.property_code
          AND other_reservation.kind = 'reservations'
          AND other_reservation.id <> reservation_id
          AND NOT other_reservation.deleted
          AND other_reservation.payload->>'room_number' = NEW.id
          AND other_reservation.payload->>'status' IN ('Reserved', 'Confirmed Check-In')
          AND other_reservation.payload->>'check_in_date' < reservation_payload->>'check_out_date'
          AND other_reservation.payload->>'check_out_date' > reservation_payload->>'check_in_date'
      ) THEN
        RAISE EXCEPTION 'Another active reservation overlaps this room stay.';
      END IF;
    END IF;

    IF r = 'Maintenance' AND old_status = 'Out of Order' AND new_status = 'Dirty'
      AND NOT EXISTS (
        SELECT 1
        FROM public.operation_rows AS request
        WHERE request.property_code = NEW.property_code
          AND request.kind = 'maintenance_requests'
          AND NOT request.deleted
          AND request.payload->>'room_number' = NEW.id
          AND request.payload->>'status' = 'Fixed'
      )
    THEN
      RAISE EXCEPTION 'Complete a maintenance request before releasing this room.';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW.kind IN ('sales', 'payments') THEN
    transaction_date := coalesce(
      nullif(NEW.payload->>'date', ''),
      nullif(NEW.payload->>'created_at', '')
    );
    IF coalesce(transaction_date, '') = '' THEN
      RAISE EXCEPTION 'A financial record must include its transaction date.';
    ELSIF transaction_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      IF transaction_date::date::text IS DISTINCT FROM transaction_date THEN
        RAISE EXCEPTION 'A financial record must include a valid transaction date.';
      END IF;
    ELSE
      transaction_date := (
        transaction_date::timestamptz AT TIME ZONE 'Africa/Lusaka'
      )::date::text;
    END IF;

    PERFORM pg_advisory_xact_lock(
      hashtext(NEW.property_code || ':night-audit:' || transaction_date)::bigint
    );
    IF EXISTS (
      SELECT 1
      FROM public.operation_rows AS audit
      WHERE audit.property_code = NEW.property_code
        AND audit.kind = 'night_audit_reports'
        AND NOT audit.deleted
        AND audit.payload->>'status' = 'Closed'
        AND audit.payload->>'date' = transaction_date
    ) THEN
      IF TG_OP = 'UPDATE' AND NEW.kind = 'sales' AND NOT NEW.deleted
        AND (NEW.payload - ARRAY['settled_amount', 'settled_at', 'settlement_receipt_no'])
          = (OLD.payload - ARRAY['settled_amount', 'settled_at', 'settlement_receipt_no'])
        AND coalesce(nullif(NEW.payload->>'settled_amount', '')::numeric, 0)
          >= coalesce(nullif(OLD.payload->>'settled_amount', '')::numeric, 0)
        AND coalesce(nullif(NEW.payload->>'settled_amount', '')::numeric, 0)
          <= coalesce(nullif(NEW.payload->>'total', '')::numeric, 0)
      THEN
        NULL;
      ELSE
        RAISE EXCEPTION 'Financial records for this date are locked by night audit.';
      END IF;
    END IF;
  END IF;

  IF NEW.kind = 'reservations' AND NOT NEW.deleted
    AND NEW.payload->>'status' IN ('Reserved', 'Confirmed Check-In')
  THEN
    reservation_room := coalesce(
      nullif(NEW.payload->>'room_number', ''),
      nullif(NEW.payload->>'preferred_room', '')
    );
    IF reservation_room IS NOT NULL THEN
      IF coalesce(NEW.payload->>'check_in_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR coalesce(NEW.payload->>'check_out_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      THEN
        RAISE EXCEPTION 'Reservation dates must be valid calendar dates.';
      END IF;
      reservation_check_in := (NEW.payload->>'check_in_date')::date;
      reservation_check_out := (NEW.payload->>'check_out_date')::date;
      IF reservation_check_out < reservation_check_in
        OR (
          reservation_check_out = reservation_check_in
          AND NEW.payload->>'rate_plan' IS DISTINCT FROM 'Day Rest'
        )
      THEN
        RAISE EXCEPTION 'Day Rest bookings must be same-day; other stays need a later check-out.';
      END IF;

      PERFORM pg_advisory_xact_lock(
        hashtext(NEW.property_code || ':reservation:' || reservation_room)::bigint
      );
      IF EXISTS (
        SELECT 1
        FROM public.operation_rows AS other_reservation
        WHERE other_reservation.property_code = NEW.property_code
          AND other_reservation.kind = 'reservations'
          AND other_reservation.id <> NEW.id
          AND NOT other_reservation.deleted
          AND other_reservation.payload->>'status' IN ('Reserved', 'Confirmed Check-In')
          AND coalesce(
            nullif(other_reservation.payload->>'room_number', ''),
            nullif(other_reservation.payload->>'preferred_room', '')
          ) = reservation_room
          AND daterange(
            (other_reservation.payload->>'check_in_date')::date,
            CASE
              WHEN other_reservation.payload->>'check_out_date'
                = other_reservation.payload->>'check_in_date'
                AND other_reservation.payload->>'rate_plan' = 'Day Rest'
              THEN (other_reservation.payload->>'check_out_date')::date + 1
              ELSE (other_reservation.payload->>'check_out_date')::date
            END,
            '[)'
          ) && daterange(
            reservation_check_in,
            CASE
              WHEN reservation_check_out = reservation_check_in THEN reservation_check_out + 1
              ELSE reservation_check_out
            END,
            '[)'
          )
      ) THEN
        RAISE EXCEPTION 'Another active reservation overlaps this room stay.';
      END IF;
    END IF;
  END IF;

  IF NEW.kind = 'reservations' AND TG_OP = 'UPDATE' AND NOT NEW.deleted
    AND OLD.payload->>'status' IS DISTINCT FROM 'Checked-Out'
    AND NEW.payload->>'status' = 'Checked-Out'
  THEN
    room_total := 0;
    IF NEW.payload->>'payment_method' IS DISTINCT FROM 'Complimentary' THEN
      IF coalesce(NEW.payload->>'rate', '') ~ '^[0-9]+([.][0-9]+)?$'
        AND coalesce(NEW.payload->>'check_in_date', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        AND coalesce(NEW.payload->>'check_out_date', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      THEN
        room_total := greatest(
          0,
          round((
            (NEW.payload->>'rate')::numeric
            * greatest(
              1,
              (NEW.payload->>'check_out_date')::date - (NEW.payload->>'check_in_date')::date
            )
            - coalesce(nullif(NEW.payload->>'discount', '')::numeric, 0)
          ) * 100
        ) / 100);
      ELSE
        room_total := coalesce(nullif(NEW.payload->>'total_amount', '')::numeric, 0);
      END IF;
    END IF;

    SELECT room_total + coalesce(sum(nullif(sale.payload->>'total', '')::numeric), 0)
    INTO folio_total
    FROM public.operation_rows AS sale
    WHERE sale.property_code = NEW.property_code
      AND sale.kind = 'sales'
      AND NOT sale.deleted
      AND sale.payload->>'method' = 'Room Charge'
      AND sale.payload->>'reservation_id' = NEW.id;

    amount_paid := CASE
      WHEN coalesce(NEW.payload->>'amount_paid', '') ~ '^[0-9]+([.][0-9]+)?$'
        THEN (NEW.payload->>'amount_paid')::numeric
      WHEN OLD.payload->>'payment_status' = 'Paid' THEN room_total
      ELSE 0
    END + CASE
      WHEN coalesce(NEW.payload->>'company_amount_paid', '') ~ '^[0-9]+([.][0-9]+)?$'
        THEN (NEW.payload->>'company_amount_paid')::numeric
      ELSE 0
    END;

    IF folio_total > amount_paid OR NEW.payload->>'payment_status' = 'Unpaid' THEN
      IF r NOT IN (
        'Admin', 'Manager', 'super_admin',
        'property_admin', 'property_manager'
      ) THEN
        RAISE EXCEPTION 'A Manager or Admin must approve checkout with an unpaid balance.';
      END IF;
      due_date := NEW.payload->>'payment_due_date';
      IF coalesce(due_date, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR due_date::date < current_date
        OR length(btrim(coalesce(NEW.payload->>'payment_reason', ''))) = 0
      THEN
        RAISE EXCEPTION 'An unpaid checkout override requires a valid due date and reason.';
      END IF;
    END IF;
  END IF;

  IF NEW.kind IN (
    'guest_profiles', 'housekeeping_tasks', 'housekeeping_reports',
    'maintenance_requests', 'preventive_maintenance', 'lost_found',
    'night_audit_reports', 'cash_handovers'
  ) AND NEW.payload->>'property_code' IS DISTINCT FROM NEW.property_code THEN
    RAISE EXCEPTION 'Operational record property does not match the signed-in property.';
  END IF;

  IF NEW.kind = 'guest_profiles' THEN
    IF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk'
    ) OR (NEW.deleted AND r = 'Front Desk') THEN
      RAISE EXCEPTION 'Permission denied for guest profile changes.';
    END IF;
  ELSIF NEW.kind IN ('housekeeping_tasks', 'housekeeping_reports', 'lost_found') THEN
    IF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk', 'Housekeeping'
    ) THEN
      RAISE EXCEPTION 'Permission denied for housekeeping records.';
    END IF;
  ELSIF NEW.kind IN ('maintenance_requests', 'preventive_maintenance') THEN
    IF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk', 'Housekeeping', 'Maintenance'
    ) THEN
      RAISE EXCEPTION 'Permission denied for maintenance records.';
    END IF;
    IF NEW.kind = 'maintenance_requests' AND TG_OP = 'UPDATE'
      AND OLD.payload->>'status' IS DISTINCT FROM NEW.payload->>'status'
      AND NEW.payload->>'status' = 'Fixed'
      AND r NOT IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager', 'Maintenance'
      )
    THEN
      RAISE EXCEPTION 'Only Maintenance or management can close a maintenance request.';
    END IF;
  ELSIF NEW.kind = 'night_audit_reports' THEN
    IF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager'
    ) OR NEW.deleted OR TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'Night audit records are management-only and immutable.';
    END IF;
    IF coalesce(NEW.payload->>'date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      OR NEW.payload->>'status' IS DISTINCT FROM 'Closed'
    THEN
      RAISE EXCEPTION 'A night audit must be closed for a valid business date.';
    END IF;
    IF (NEW.payload->>'date')::date::text IS DISTINCT FROM NEW.payload->>'date' THEN
      RAISE EXCEPTION 'A night audit must use a valid business date.';
    END IF;
    PERFORM pg_advisory_xact_lock(
      hashtext(NEW.property_code || ':night-audit:' || (NEW.payload->>'date'))::bigint
    );
    IF EXISTS (
      SELECT 1
      FROM public.operation_rows AS prior_audit
      WHERE prior_audit.property_code = NEW.property_code
        AND prior_audit.kind = 'night_audit_reports'
        AND prior_audit.id <> NEW.id
        AND NOT prior_audit.deleted
        AND prior_audit.payload->>'date' = NEW.payload->>'date'
    ) THEN
      RAISE EXCEPTION 'Night audit has already been closed for this date.';
    END IF;
  ELSIF NEW.kind = 'cash_handovers' THEN
    IF r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk', 'Restaurant'
    ) OR (TG_OP = 'UPDATE' AND r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager'
    )) THEN
      RAISE EXCEPTION 'Permission denied for cash handovers.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS gpm_operational_controls ON public.operation_rows;
CREATE TRIGGER gpm_operational_controls
  BEFORE INSERT OR UPDATE ON public.operation_rows
  FOR EACH ROW EXECUTE FUNCTION public.gpm_enforce_operational_controls();

CREATE OR REPLACE FUNCTION public.gpm_mutate_room(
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
  c text := public.gpm_property();
  old public.operation_rows;
  result integer;
BEGIN
  IF auth.uid() IS NULL OR c IS NULL THEN
    RAISE EXCEPTION 'Sign in with an assigned property account to update rooms.';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 THEN
    RAISE EXCEPTION 'Room revision is invalid.';
  END IF;
  IF coalesce(p_id, '') = '' OR p_payload->>'number' IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Room number does not match the record ID.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(c || ':room:' || p_id)::bigint);
  SELECT * INTO old
  FROM public.operation_rows
  WHERE property_code = c AND kind = 'rooms' AND id = p_id
  FOR UPDATE;

  IF coalesce(old.revision, 0) <> p_revision THEN
    RAISE EXCEPTION 'Conflict: another device changed this record. Refresh and retry.';
  END IF;

  INSERT INTO public.operation_rows(property_code, kind, id, payload, revision, deleted)
  VALUES (c, 'rooms', p_id, p_payload, p_revision + 1, p_deleted)
  ON CONFLICT (property_code, kind, id)
  DO UPDATE SET
    payload = excluded.payload,
    revision = excluded.revision,
    deleted = excluded.deleted
  RETURNING revision INTO result;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_mutate_room(text, jsonb, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_mutate_room(text, jsonb, integer, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
