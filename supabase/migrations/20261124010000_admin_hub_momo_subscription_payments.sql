CREATE TABLE IF NOT EXISTS public.admin_hub_subscription_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL DEFAULT 'mtn_momo' CHECK (provider = 'mtn_momo'),
  external_id uuid NOT NULL UNIQUE,
  momo_reference_id uuid NOT NULL UNIQUE,
  provider_transaction_id text,
  property_code text NOT NULL,
  plan_id uuid NOT NULL,
  plan_name text NOT NULL,
  billing_interval text NOT NULL CHECK (billing_interval IN ('monthly', 'quarterly', 'yearly')),
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL CHECK (currency = 'ZMW'),
  payer_last_four text NOT NULL CHECK (payer_last_four ~ '^[0-9]{4}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'successful', 'failed')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS admin_hub_subscription_payments_created_at
  ON public.admin_hub_subscription_payments (created_at DESC);
CREATE INDEX IF NOT EXISTS admin_hub_subscription_payments_pending
  ON public.admin_hub_subscription_payments (created_at)
  WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS admin_hub_subscription_payments_one_pending_per_property
  ON public.admin_hub_subscription_payments (property_code)
  WHERE status = 'pending';
ALTER TABLE public.admin_hub_subscription_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_hub_subscription_payments FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_hub_subscription_payments TO service_role;
CREATE OR REPLACE FUNCTION public.admin_hub_finalize_momo_payment(
  target_external_id uuid,
  target_status text,
  target_amount numeric,
  target_currency text,
  target_provider_transaction_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  payment_row public.admin_hub_subscription_payments%ROWTYPE;
  current_expiry date;
  current_status text;
  extension_base date;
  new_expiry date;
  lusaka_today date := (now() AT TIME ZONE 'Africa/Lusaka')::date;
BEGIN
  IF target_status IS NULL OR target_status NOT IN ('successful', 'failed') THEN
    RAISE EXCEPTION 'Invalid MTN MoMo payment status.';
  END IF;

  SELECT *
  INTO payment_row
  FROM public.admin_hub_subscription_payments
  WHERE external_id = target_external_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF target_amount IS DISTINCT FROM payment_row.amount
    OR target_currency IS DISTINCT FROM payment_row.currency THEN
    RAISE EXCEPTION 'MTN MoMo payment amount or currency does not match the recorded payment.';
  END IF;

  IF payment_row.status = 'successful' THEN
    RETURN true;
  END IF;

  IF payment_row.status <> 'pending' THEN
    RETURN false;
  END IF;

  IF target_status = 'failed' THEN
    UPDATE public.admin_hub_subscription_payments
    SET status = 'failed',
        provider_transaction_id = target_provider_transaction_id,
        completed_at = now()
    WHERE id = payment_row.id;
    RETURN true;
  END IF;

  SELECT expires_on, status
  INTO current_expiry, current_status
  FROM public.property_subscriptions
  WHERE property_code = payment_row.property_code
  FOR UPDATE;

  extension_base := CASE
    WHEN current_status = 'active' AND current_expiry >= lusaka_today THEN current_expiry
    ELSE lusaka_today
  END;

  new_expiry := (
    extension_base + CASE payment_row.billing_interval
      WHEN 'monthly' THEN interval '1 month'
      WHEN 'quarterly' THEN interval '3 months'
      WHEN 'yearly' THEN interval '1 year'
    END
  )::date;

  INSERT INTO public.property_subscriptions (
    property_code,
    plan_id,
    status,
    selected_at,
    expires_on
  )
  VALUES (
    payment_row.property_code,
    payment_row.plan_id,
    'active',
    now(),
    new_expiry
  )
  ON CONFLICT (property_code) DO UPDATE
  SET plan_id = EXCLUDED.plan_id,
      status = 'active',
      selected_at = EXCLUDED.selected_at,
      expires_on = EXCLUDED.expires_on;

  UPDATE public.admin_hub_subscription_payments
  SET status = 'successful',
      provider_transaction_id = target_provider_transaction_id,
      completed_at = now()
  WHERE id = payment_row.id;

  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_hub_finalize_momo_payment(uuid, text, numeric, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_hub_finalize_momo_payment(uuid, text, numeric, text, text)
  TO service_role;
