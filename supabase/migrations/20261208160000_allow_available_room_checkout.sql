BEGIN;

DO $migration$
DECLARE
  function_definition text;
  transition_marker text := 'OR (old_status = ''Occupied'' AND new_status = ''Dirty'')';
  replacement text := transition_marker
    || E'\n        OR (old_status = ''Available'' AND new_status = ''Dirty'')';
  occupied_marker text := 'IF new_status = ''Occupied''';
  occupied_guard text := $guard$IF new_status = 'Dirty' AND EXISTS (
    SELECT 1
    FROM public.operation_rows AS active_reservation
    WHERE active_reservation.property_code = NEW.property_code
      AND active_reservation.kind = 'reservations'
      AND NOT active_reservation.deleted
      AND active_reservation.payload->>'status' = 'Confirmed Check-In'
      AND (
        CASE
          WHEN coalesce(
            active_reservation.payload->>'room_number',
            active_reservation.payload->>'preferred_room'
          ) ~ '^[0-9]+$'
          THEN coalesce(
            nullif(ltrim(coalesce(
              active_reservation.payload->>'room_number',
              active_reservation.payload->>'preferred_room'
            ), '0'), ''),
            '0'
          )
          ELSE upper(btrim(coalesce(
            active_reservation.payload->>'room_number',
            active_reservation.payload->>'preferred_room'
          )))
        END
      ) = (
        CASE
          WHEN NEW.id ~ '^[0-9]+$'
          THEN coalesce(nullif(ltrim(NEW.id, '0'), ''), '0')
          ELSE upper(btrim(NEW.id))
        END
      )
  ) THEN
    RAISE EXCEPTION 'Cannot mark a room dirty while an active stay remains.';
  END IF;

  IF new_status = 'Occupied'$guard$;
  match_count integer;
  occupied_match_count integer;
BEGIN
  SELECT pg_get_functiondef(
    'public.gpm_enforce_operational_controls()'::regprocedure
  )
  INTO function_definition;

  match_count := (
    length(function_definition) - length(replace(function_definition, transition_marker, ''))
  ) / length(transition_marker);

  IF match_count <> 2 THEN
    RAISE EXCEPTION
      'Expected two room checkout transition guards; found %.',
      match_count;
  END IF;
  occupied_match_count := (
    length(function_definition) - length(replace(function_definition, occupied_marker, ''))
  ) / length(occupied_marker);

  IF occupied_match_count <> 1 THEN
    RAISE EXCEPTION
      'Expected one room occupancy guard; found %.',
      occupied_match_count;
  END IF;

  function_definition := replace(function_definition, transition_marker, replacement);
  function_definition := replace(function_definition, occupied_marker, occupied_guard);
  EXECUTE function_definition;
END
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
