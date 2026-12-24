BEGIN;

DO $migration$
DECLARE
  function_definition text;
  old_comparison text := $old_rule$due_date::date < current_date$old_rule$;
  new_comparison text := $new_rule$
due_date::date < coalesce(nullif(NEW.payload->>'check_out_date', '')::date, current_date)
$new_rule$;
  match_count integer;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
    INTO function_definition;

  function_definition := replace(function_definition, chr(13), '');
  match_count :=
    (length(function_definition) - length(replace(function_definition, old_comparison, '')))
    / length(old_comparison);

  IF match_count <> 1 THEN
    RAISE EXCEPTION
      'Expected one unpaid-checkout due-date comparison in gpm_enforce_operational_controls; found %.',
      match_count;
  END IF;

  EXECUTE replace(function_definition, old_comparison, new_comparison);
END;
$migration$;

COMMIT;
