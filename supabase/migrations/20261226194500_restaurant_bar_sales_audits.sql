BEGIN;

CREATE TABLE IF NOT EXISTS public.restaurant_sales_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  audit_date date NOT NULL,
  expected jsonb NOT NULL,
  actual jsonb NOT NULL,
  variance jsonb NOT NULL,
  status text NOT NULL DEFAULT 'Closed' CHECK (status = 'Closed'),
  closed_at timestamptz NOT NULL DEFAULT now(),
  closed_by text NOT NULL,
  updated_at timestamptz,
  updated_by text,
  UNIQUE (property_code, audit_date)
);

ALTER TABLE public.restaurant_sales_audits ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.gpm_can_access_restaurant_sales_audit(
  p_allow_edit boolean DEFAULT false
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND (
      public.gpm_role() IN (
        'Admin', 'Manager', 'Supervisor', 'super_admin',
        'property_admin', 'property_manager'
      )
      OR (
        NOT p_allow_edit
        AND public.gpm_role() = 'Front Desk'
      )
      OR (
        public.gpm_role() = 'Front Desk Supervisor'
        AND public.gpm_has_front_desk_supervisor_sync_authority('night_audit_reports')
      )
      OR (
        NOT p_allow_edit
        AND EXISTS (
          SELECT 1
          FROM public.night_audit_assignees AS assignee
          JOIN public.staff_members AS member
            ON member.auth_user_id = assignee.user_id
            AND member.property_code = assignee.property_code
            AND member.active
          WHERE assignee.property_code = public.gpm_property()
            AND assignee.user_id = auth.uid()
        )
      )
    )
$$;

REVOKE ALL ON FUNCTION public.gpm_can_access_restaurant_sales_audit(boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_can_access_restaurant_sales_audit(boolean)
  TO authenticated;

DROP POLICY IF EXISTS restaurant_sales_audits_read
  ON public.restaurant_sales_audits;
CREATE POLICY restaurant_sales_audits_read
  ON public.restaurant_sales_audits
  FOR SELECT TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_can_access_restaurant_sales_audit(false)
  );

DROP POLICY IF EXISTS restaurant_sales_audits_insert
  ON public.restaurant_sales_audits;
CREATE POLICY restaurant_sales_audits_insert
  ON public.restaurant_sales_audits
  FOR INSERT TO authenticated
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_can_access_restaurant_sales_audit(false)
    AND status = 'Closed'
  );

DROP POLICY IF EXISTS restaurant_sales_audits_update
  ON public.restaurant_sales_audits;
CREATE POLICY restaurant_sales_audits_update
  ON public.restaurant_sales_audits
  FOR UPDATE TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_can_access_restaurant_sales_audit(true)
  )
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_can_access_restaurant_sales_audit(true)
    AND status = 'Closed'
  );

CREATE OR REPLACE FUNCTION public.gpm_validate_restaurant_sales_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  channel text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Restaurant sales audits cannot be deleted.';
  END IF;
  IF NEW.property_code IS DISTINCT FROM public.gpm_property() THEN
    RAISE EXCEPTION 'Restaurant sales audit property does not match the signed-in property.';
  END IF;
  IF NEW.status IS DISTINCT FROM 'Closed' THEN
    RAISE EXCEPTION 'A restaurant sales audit must be closed.';
  END IF;
  IF jsonb_typeof(NEW.expected) IS DISTINCT FROM 'object'
    OR jsonb_typeof(NEW.actual) IS DISTINCT FROM 'object'
  THEN
    RAISE EXCEPTION 'Restaurant sales audit totals must be objects.';
  END IF;
  FOREACH channel IN ARRAY ARRAY['Cash', 'Mobile', 'Card', 'Bank'] LOOP
    IF coalesce(NEW.expected->>channel, '') !~ '^[0-9]+([.][0-9]{1,2})?$'
      OR coalesce(NEW.actual->>channel, '') !~ '^[0-9]+([.][0-9]{1,2})?$'
    THEN
      RAISE EXCEPTION 'Restaurant sales audit totals must be valid non-negative amounts.';
    END IF;
  END LOOP;

  NEW.variance := jsonb_build_object(
    'Cash', round((NEW.actual->>'Cash')::numeric - (NEW.expected->>'Cash')::numeric, 2),
    'Mobile', round((NEW.actual->>'Mobile')::numeric - (NEW.expected->>'Mobile')::numeric, 2),
    'Card', round((NEW.actual->>'Card')::numeric - (NEW.expected->>'Card')::numeric, 2),
    'Bank', round((NEW.actual->>'Bank')::numeric - (NEW.expected->>'Bank')::numeric, 2)
  );

  IF TG_OP = 'INSERT' THEN
    NEW.closed_at := now();
  ELSE
    IF NOT public.gpm_can_access_restaurant_sales_audit(true) THEN
      RAISE EXCEPTION 'Only a Front Desk Supervisor or management can edit a closed restaurant sales audit.';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['expected', 'actual', 'variance', 'updated_at', 'updated_by'])
      IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['expected', 'actual', 'variance', 'updated_at', 'updated_by'])
    THEN
      RAISE EXCEPTION 'Only restaurant audit tender totals can be edited.';
    END IF;
    NEW.updated_at := now();
    NEW.updated_by := auth.uid()::text;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS restaurant_sales_audit_validate
  ON public.restaurant_sales_audits;
CREATE TRIGGER restaurant_sales_audit_validate
  BEFORE INSERT OR UPDATE OR DELETE
  ON public.restaurant_sales_audits
  FOR EACH ROW
  EXECUTE FUNCTION public.gpm_validate_restaurant_sales_audit();

REVOKE ALL ON FUNCTION public.gpm_validate_restaurant_sales_audit()
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON public.restaurant_sales_audits TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
