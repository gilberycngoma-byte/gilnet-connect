BEGIN;

CREATE OR REPLACE FUNCTION public.gpm_validate_payment_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role text := public.gpm_role();
  v_property_code text := public.gpm_property();
  v_amount_text text;
  v_amount numeric;
  v_correction_type text;
  v_correction_of text;
  v_correction_id text;
  v_reason text;
  v_source_amount_text text;
  v_source_payload jsonb;
  v_source_amount numeric;
  v_sale_total_text text;
  v_reservation_payload jsonb;
  v_reservation_deleted boolean;
  v_reservation_id text;
  v_billing_party text;
  v_available numeric;
BEGIN
  IF NEW.kind <> 'payments' OR auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL OR v_property_code IS NULL
    OR NEW.property_code IS DISTINCT FROM v_property_code
    OR NEW.deleted
    OR NEW.payload->>'id' IS DISTINCT FROM NEW.id
    OR v_role IS NULL
    OR v_role NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk'
    ) THEN
    RAISE EXCEPTION 'Permission denied for payment changes.';
  END IF;

  IF TG_OP = 'UPDATE' AND (
    OLD.deleted IS DISTINCT FROM NEW.deleted
    OR (OLD.payload - ARRAY[
      'audit_verified_at', 'audit_verified_by', 'entered_at', 'entered_by',
      'late_entry_note'
    ]) IS DISTINCT FROM (NEW.payload - ARRAY[
      'audit_verified_at', 'audit_verified_by', 'entered_at', 'entered_by',
      'late_entry_note'
    ])
  ) THEN
    RAISE EXCEPTION 'Payment records are immutable; record a correction instead.';
  END IF;

  v_amount_text := NEW.payload->>'amount';
  IF v_amount_text IS NULL OR v_amount_text !~ '^-?[0-9]+([.][0-9]{1,2})?$' THEN
    RAISE EXCEPTION 'Payment amount must be a valid amount with at most two decimals.';
  END IF;
  v_amount := v_amount_text::numeric;
  v_correction_type := NULLIF(btrim(NEW.payload->>'correction_type'), '');
  v_correction_of := NULLIF(btrim(NEW.payload->>'correction_of'), '');
  v_correction_id := NULLIF(btrim(NEW.payload->>'correction_id'), '');
  v_reason := btrim(COALESCE(NEW.payload->>'correction_reason', ''));

  IF COALESCE(NULLIF(btrim(NEW.payload->>'method'), ''), '') = '' THEN
    RAISE EXCEPTION 'Payment tender method is required.';
  END IF;

  IF v_correction_type IS NULL THEN
    IF v_amount < 0 OR v_correction_of IS NOT NULL
      OR v_correction_id IS NOT NULL
      OR NULLIF(btrim(NEW.payload->>'correction_reason'), '') IS NOT NULL THEN
      RAISE EXCEPTION 'Negative payments must be recorded as validated corrections.';
    END IF;
    RETURN NEW;
  END IF;

  IF v_correction_id IS NULL OR char_length(v_reason) < 5
    OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A correction ID and a reason of 5 to 500 characters are required.';
  END IF;

  IF v_correction_type IN ('refund', 'void')
    AND (v_role IS NULL OR v_role NOT IN (
      'Admin', 'Manager', 'Supervisor', 'super_admin',
      'property_admin', 'property_manager', 'Front Desk', 'Front Desk Supervisor'
    )) THEN
    RAISE EXCEPTION 'Night Audit access is required for refunds and voids.';
  END IF;

  IF v_correction_type = 'refund' THEN
    IF v_amount >= 0 THEN
      RAISE EXCEPTION 'Refund amounts must be negative.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.operation_rows AS prior_refund
      WHERE prior_refund.property_code = v_property_code
        AND prior_refund.kind = 'payments'
        AND prior_refund.id <> NEW.id
        AND NOT prior_refund.deleted
        AND prior_refund.payload->>'correction_type' = 'refund'
        AND prior_refund.payload->>'correction_id' = v_correction_id
    ) THEN
      RAISE EXCEPTION 'This refund correction has already been recorded.';
    END IF;

    IF v_correction_of IS NOT NULL THEN
      SELECT sale.payload
        INTO v_source_payload
        FROM public.operation_rows AS sale
       WHERE sale.property_code = v_property_code
         AND sale.kind = 'sales'
         AND sale.id = v_correction_of
       FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Sale refunds must match an existing paid sale.';
      END IF;
      v_sale_total_text := v_source_payload->>'total';
      IF NULLIF(btrim(v_source_payload->>'method'), '') IS NULL
        OR v_source_payload->>'method' IN ('Room Charge', 'Pending', 'Complimentary')
        OR v_sale_total_text IS NULL
        OR v_sale_total_text !~ '^[0-9]+([.][0-9]{1,2})?$' THEN
        RAISE EXCEPTION 'Sale refunds must match an existing paid sale.';
      END IF;
      IF round(abs(v_amount), 2) <> round(v_sale_total_text::numeric, 2) THEN
        RAISE EXCEPTION 'Sale refunds must match the full sale amount.';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM public.operation_rows AS prior_refund
        WHERE prior_refund.property_code = v_property_code
          AND prior_refund.kind = 'payments'
          AND prior_refund.id <> NEW.id
          AND NOT prior_refund.deleted
          AND prior_refund.payload->>'correction_type' = 'refund'
          AND prior_refund.payload->>'correction_of' = v_correction_of
      ) THEN
        RAISE EXCEPTION 'This sale has already been refunded.';
      END IF;
      RETURN NEW;
    END IF;

    v_reservation_id := NULLIF(btrim(NEW.payload->>'reservation_id'), '');
    IF v_reservation_id IS NULL THEN
      RAISE EXCEPTION 'A stay refund must reference its cancelled reservation.';
    END IF;

    SELECT reservation.payload, reservation.deleted
      INTO v_reservation_payload, v_reservation_deleted
      FROM public.operation_rows AS reservation
     WHERE reservation.property_code = v_property_code
       AND reservation.kind = 'reservations'
       AND reservation.id = v_reservation_id
     FOR UPDATE;

    IF NOT FOUND OR v_reservation_deleted
      OR v_reservation_payload->>'status' IS DISTINCT FROM 'Cancelled' THEN
      RAISE EXCEPTION 'Stay refunds are only allowed for existing cancelled reservations.';
    END IF;

    IF NULLIF(btrim(v_reservation_payload->>'group_id'), '') IS NOT NULL
      OR EXISTS (
        SELECT 1
        FROM public.operation_rows AS group_payment
        WHERE group_payment.property_code = v_property_code
          AND group_payment.kind = 'payments'
          AND NOT group_payment.deleted
          AND (
            NULLIF(btrim(group_payment.payload->>'group_id'), '') IS NOT NULL
            OR group_payment.payload ? 'reservation_ids'
          )
          AND (
            group_payment.payload->>'reservation_id' = v_reservation_id
            OR group_payment.payload->'reservation_ids' ? v_reservation_id
          )
      ) THEN
      RAISE EXCEPTION 'Group booking refunds require individual payment allocations.';
    END IF;

    v_billing_party := COALESCE(
      NULLIF(btrim(NEW.payload->>'billing_party'), ''),
      'Guest'
    );
    IF v_billing_party NOT IN ('Guest', 'Company') THEN
      RAISE EXCEPTION 'Refund billing party is invalid.';
    END IF;

    SELECT round(COALESCE(sum(
      CASE
        WHEN payment.payload->>'amount' ~ '^-?[0-9]+([.][0-9]{1,2})?$'
          THEN (payment.payload->>'amount')::numeric
        ELSE 0
      END
    ), 0), 2)
      INTO v_available
      FROM public.operation_rows AS payment
     WHERE payment.property_code = v_property_code
       AND payment.kind = 'payments'
       AND payment.id <> NEW.id
       AND NOT payment.deleted
       AND (
         payment.payload->>'reservation_id' = v_reservation_id
         OR payment.payload->>'guest_id' = v_reservation_id
       )
       AND COALESCE(NULLIF(btrim(payment.payload->>'billing_party'), ''), 'Guest') = v_billing_party
       AND COALESCE(payment.payload->>'correction_type', '') <> 'void'
       AND (
         payment.payload->>'correction_type' IS DISTINCT FROM 'refund'
         OR NULLIF(btrim(payment.payload->>'correction_of'), '') IS NULL
       )
       AND NOT EXISTS (
         SELECT 1
         FROM public.operation_rows AS voided
         WHERE voided.property_code = v_property_code
           AND voided.kind = 'payments'
           AND NOT voided.deleted
           AND voided.payload->>'correction_type' = 'void'
           AND voided.payload->>'correction_of' = payment.id
       );

    IF abs(v_amount) > v_available + 0.005 THEN
      RAISE EXCEPTION 'Refund exceeds the recorded payment balance of %.', v_available;
    END IF;
    RETURN NEW;
  END IF;

  IF v_correction_type = 'void' THEN
    IF v_amount <> 0 OR v_correction_of IS NULL THEN
      RAISE EXCEPTION 'A void must reference a payment and have a zero amount.';
    END IF;

    SELECT payment.payload
      INTO v_source_payload
      FROM public.operation_rows AS payment
     WHERE payment.property_code = v_property_code
       AND payment.kind = 'payments'
       AND payment.id = v_correction_of
       AND NOT payment.deleted
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Only an existing positive payment can be voided.';
    END IF;
    v_source_amount_text := v_source_payload->>'amount';
    IF NULLIF(btrim(v_source_payload->>'correction_type'), '') IS NOT NULL
      OR v_source_amount_text IS NULL
      OR v_source_amount_text !~ '^[0-9]+([.][0-9]{1,2})?$' THEN
      RAISE EXCEPTION 'Only an existing positive payment can be voided.';
    END IF;
    IF v_source_amount_text::numeric <= 0 THEN
      RAISE EXCEPTION 'Only an existing positive payment can be voided.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.operation_rows AS prior_void
      WHERE prior_void.property_code = v_property_code
        AND prior_void.kind = 'payments'
        AND prior_void.id <> NEW.id
        AND NOT prior_void.deleted
        AND prior_void.payload->>'correction_type' = 'void'
        AND prior_void.payload->>'correction_of' = v_correction_of
    ) THEN
      RAISE EXCEPTION 'This payment has already been voided.';
    END IF;
    RETURN NEW;
  END IF;

  IF v_correction_type IN ('reversal', 'reallocation') THEN
    IF v_correction_of IS NULL
      OR (v_correction_type = 'reversal' AND v_amount >= 0)
      OR (v_correction_type = 'reallocation' AND v_amount <= 0) THEN
      RAISE EXCEPTION 'Payment corrections must reference a source and have the correct sign.';
    END IF;

    SELECT payment.payload
      INTO v_source_payload
      FROM public.operation_rows AS payment
     WHERE payment.property_code = v_property_code
       AND payment.kind = 'payments'
       AND payment.id = v_correction_of
       AND NOT payment.deleted
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'A payment correction must reference an existing positive payment.';
    END IF;

    v_source_amount_text := v_source_payload->>'amount';
    IF NULLIF(btrim(v_source_payload->>'correction_type'), '') IS NOT NULL
      OR v_source_amount_text IS NULL
      OR v_source_amount_text !~ '^[0-9]+([.][0-9]{1,2})?$' THEN
      RAISE EXCEPTION 'A payment correction must reference an existing positive payment.';
    END IF;
    v_source_amount := v_source_amount_text::numeric;
    IF v_source_amount <= 0 THEN
      RAISE EXCEPTION 'A payment correction must reference an existing positive payment.';
    END IF;

    IF v_correction_type = 'reversal' THEN
      SELECT COALESCE(sum(
        CASE
          WHEN prior.payload->>'amount' ~ '^-?[0-9]+([.][0-9]{1,2})?$'
            THEN abs((prior.payload->>'amount')::numeric)
          ELSE 0
        END
      ), 0)
        INTO v_available
        FROM public.operation_rows AS prior
       WHERE prior.property_code = v_property_code
         AND prior.kind = 'payments'
         AND prior.id <> NEW.id
         AND NOT prior.deleted
         AND prior.payload->>'correction_type' = 'reversal'
         AND prior.payload->>'correction_of' = v_correction_of;

      IF abs(v_amount) + v_available > v_source_amount + 0.005 THEN
        RAISE EXCEPTION 'Payment reversals cannot exceed the source payment amount.';
      END IF;
    ELSIF round(v_amount, 2) <> round(v_source_amount, 2)
      OR EXISTS (
        SELECT 1
        FROM public.operation_rows AS prior
        WHERE prior.property_code = v_property_code
          AND prior.kind = 'payments'
          AND prior.id <> NEW.id
          AND NOT prior.deleted
          AND prior.payload->>'correction_type' = 'reallocation'
          AND prior.payload->>'correction_of' = v_correction_of
      ) THEN
      RAISE EXCEPTION 'A payment can only be reallocated once, for its full amount.';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unsupported payment correction type.';
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_validate_payment_mutation() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_validate_payment_mutation() TO authenticated, service_role;

DROP TRIGGER IF EXISTS gpm_validate_payment_mutation ON public.operation_rows;
CREATE TRIGGER gpm_validate_payment_mutation
  BEFORE INSERT OR UPDATE ON public.operation_rows
  FOR EACH ROW
  WHEN (NEW.kind = 'payments')
  EXECUTE FUNCTION public.gpm_validate_payment_mutation();

COMMIT;
