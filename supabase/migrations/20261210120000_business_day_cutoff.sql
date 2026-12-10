BEGIN;

DO $migration$
DECLARE
  function_definition text;
  old_declaration text := '  transaction_date text;';
  new_declaration text := E'  transaction_date text;\n  local_transaction_time timestamp without time zone;';
  old_date_conversion text := E'      transaction_date := (\n        transaction_date::timestamptz AT TIME ZONE ''Africa/Lusaka''\n      )::date::text;';
  new_date_conversion text := E'      local_transaction_time := transaction_date::timestamptz AT TIME ZONE ''Africa/Lusaka'';\n      transaction_date := (\n        local_transaction_time::date - CASE\n          WHEN local_transaction_time::time < TIME ''10:00'' THEN 1\n          ELSE 0\n        END\n      )::text;';
  match_count integer;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;
  function_definition := replace(function_definition, E'\r', '');

  match_count := (
    length(function_definition) - length(replace(function_definition, old_declaration, ''))
  ) / length(old_declaration);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one financial transaction date declaration; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, old_declaration, new_declaration);

  match_count := (
    length(function_definition) - length(replace(function_definition, old_date_conversion, ''))
  ) / length(old_date_conversion);
  IF match_count <> 1 THEN
    RAISE EXCEPTION 'Expected one financial transaction date conversion; found %.', match_count;
  END IF;
  function_definition := replace(function_definition, old_date_conversion, new_date_conversion);

  EXECUTE rtrim(function_definition, ';');
END
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
