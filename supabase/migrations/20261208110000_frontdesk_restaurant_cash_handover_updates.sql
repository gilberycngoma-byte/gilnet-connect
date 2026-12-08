BEGIN;

DO $migration$
DECLARE
  function_definition text;
  old_cash_handover_guard text := $old_guard$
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
$old_guard$;
  new_cash_handover_guard text := $new_guard$
  ELSIF NEW.kind = 'cash_handovers' THEN
    IF r IS NULL OR r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk', 'Restaurant'
    ) OR (NEW.deleted AND r NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager'
    )) THEN
      RAISE EXCEPTION 'Permission denied for cash handovers.';
    END IF;
  END IF;
$new_guard$;
  match_count integer;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');
  old_cash_handover_guard := replace(old_cash_handover_guard, E'\r', '');
  new_cash_handover_guard := replace(new_cash_handover_guard, E'\r', '');

  match_count := (
    length(function_definition) - length(replace(function_definition, old_cash_handover_guard, ''))
  ) / length(old_cash_handover_guard);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one cash handover role guard in gpm_enforce_operational_controls; found %.', match_count;
  END IF;

  function_definition := replace(
    function_definition,
    old_cash_handover_guard,
    new_cash_handover_guard
  );
  EXECUTE rtrim(function_definition, ';');
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
