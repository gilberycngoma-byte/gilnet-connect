CREATE OR REPLACE FUNCTION public.admin_hub_save_property_subscription(
  target_property_code text,
  target_plan_id uuid,
  target_status text,
  target_expires_on date,
  target_updated_by uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  selected_plan public.subscription_plans%ROWTYPE;
BEGIN
  IF target_status IS NULL
    OR target_status NOT IN ('pending_payment', 'active', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid subscription status.';
  END IF;

  SELECT *
  INTO selected_plan
  FROM public.subscription_plans
  WHERE id = target_plan_id
    AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The selected subscription plan is not available.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.properties
    WHERE code = target_property_code
  ) THEN
    RAISE EXCEPTION 'The selected property was not found.';
  END IF;

  INSERT INTO public.property_subscriptions (
    property_code,
    plan_id,
    status,
    expires_on,
    selected_by,
    selected_at
  )
  VALUES (
    target_property_code,
    target_plan_id,
    target_status,
    target_expires_on,
    target_updated_by,
    now()
  )
  ON CONFLICT (property_code) DO UPDATE
  SET plan_id = EXCLUDED.plan_id,
      status = EXCLUDED.status,
      expires_on = EXCLUDED.expires_on,
      selected_by = EXCLUDED.selected_by,
      selected_at = EXCLUDED.selected_at;

  UPDATE public.properties
  SET subscription_expiry = target_expires_on,
      plan = CASE
        WHEN lower(selected_plan.name) IN ('bronze', 'silver', 'gold')
          THEN lower(selected_plan.name)
        ELSE plan
      END
  WHERE code = target_property_code;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_hub_save_property_subscription(text, uuid, text, date, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_hub_save_property_subscription(text, uuid, text, date, uuid)
  TO service_role;
