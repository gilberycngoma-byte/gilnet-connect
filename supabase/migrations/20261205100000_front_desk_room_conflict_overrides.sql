BEGIN;

DO $migration$
DECLARE
  function_definition text;
  old_checkin_overlap text := $old_checkin$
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
$old_checkin$;
  new_checkin_overlap text := $new_checkin$
      PERFORM pg_advisory_xact_lock(hashtext(NEW.property_code || ':' || NEW.id)::bigint);
      IF coalesce(reservation_payload->>'room_conflict_override', 'false') <> 'true'
        AND EXISTS (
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
$new_checkin$;
  old_reservation_overlap text := $old_reservation$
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
$old_reservation$;
  new_reservation_overlap text := $new_reservation$
      PERFORM pg_advisory_xact_lock(
        hashtext(NEW.property_code || ':reservation:' || reservation_room)::bigint
      );
      IF coalesce(NEW.payload->>'room_conflict_override', 'false') <> 'true'
        AND EXISTS (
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
$new_reservation$;
  match_count integer;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;

  function_definition := replace(function_definition, chr(13), '');
  old_checkin_overlap := replace(old_checkin_overlap, chr(13), '');
  new_checkin_overlap := replace(new_checkin_overlap, chr(13), '');
  match_count :=
    (length(function_definition) - length(replace(function_definition, old_checkin_overlap, '')))
    / length(old_checkin_overlap);
  IF match_count <> 1 THEN
    RAISE EXCEPTION
      'Expected one checked-in room overlap rule in gpm_enforce_operational_controls; found %.',
      match_count;
  END IF;
  function_definition := replace(function_definition, old_checkin_overlap, new_checkin_overlap);

  old_reservation_overlap := replace(old_reservation_overlap, chr(13), '');
  new_reservation_overlap := replace(new_reservation_overlap, chr(13), '');
  match_count :=
    (length(function_definition) - length(replace(function_definition, old_reservation_overlap, '')))
    / length(old_reservation_overlap);
  IF match_count <> 1 THEN
    RAISE EXCEPTION
      'Expected one reservation overlap rule in gpm_enforce_operational_controls; found %.',
      match_count;
  END IF;
  EXECUTE replace(function_definition, old_reservation_overlap, new_reservation_overlap);
END
$migration$;

COMMIT;
