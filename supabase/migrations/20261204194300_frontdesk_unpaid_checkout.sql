BEGIN;

DO $migration$
DECLARE
  function_definition text;
  old_checkout_rule text := $old_rule$
    IF folio_total > amount_paid OR NEW.payload->>'payment_status' = 'Unpaid' THEN
      IF r NOT IN (
        'Admin', 'Manager', 'super_admin',
        'property_admin', 'property_manager'
      ) THEN
        RAISE EXCEPTION 'A Manager or Admin must approve checkout with an unpaid balance.';
      END IF;
      due_date := NEW.payload->>'payment_due_date';
$old_rule$;
  new_checkout_rule text := $new_rule$
    IF folio_total > amount_paid OR NEW.payload->>'payment_status' = 'Unpaid' THEN
      IF r NOT IN (
        'Admin', 'Manager', 'Front Desk', 'super_admin',
        'property_admin', 'property_manager'
      ) THEN
        RAISE EXCEPTION 'Front Desk, a Manager, or an Admin must approve checkout with an unpaid balance.';
      END IF;
      due_date := NEW.payload->>'payment_due_date';
$new_rule$;
  match_count integer;
BEGIN
  SELECT pg_get_functiondef('public.gpm_enforce_operational_controls()'::regprocedure)
  INTO function_definition;

  function_definition := replace(function_definition, chr(13), '');
  old_checkout_rule := replace(old_checkout_rule, chr(13), '');
  new_checkout_rule := replace(new_checkout_rule, chr(13), '');
  match_count :=
    (length(function_definition) - length(replace(function_definition, old_checkout_rule, '')))
    / length(old_checkout_rule);

  IF match_count <> 1 THEN
    RAISE EXCEPTION
      'Expected one unpaid-checkout role rule in gpm_enforce_operational_controls; found %.',
      match_count;
  END IF;

  EXECUTE replace(function_definition, old_checkout_rule, new_checkout_rule);
END
$migration$;

COMMIT;
