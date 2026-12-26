-- Idempotent role/property schema update for the existing GILNET project.
BEGIN;

ALTER TABLE public.user_roles
  DROP CONSTRAINT IF EXISTS user_roles_role_check;

ALTER TABLE public.user_roles
  ADD CONSTRAINT user_roles_role_check
  CHECK (role IN (
    'super_admin','property_admin','property_manager','staff',
    'Admin','Manager','Supervisor','Front Desk','Front Desk Supervisor','Housekeeping','Maintenance','Restaurant'
  ));

ALTER TABLE public.staff_members
  DROP CONSTRAINT IF EXISTS staff_members_role_check;

ALTER TABLE public.staff_members
  ADD CONSTRAINT staff_members_role_check
  CHECK (role IN (
    'super_admin','property_admin','property_manager','staff',
    'Admin','Manager','Supervisor','Front Desk','Front Desk Supervisor','Housekeeping','Maintenance','Restaurant'
  ));

ALTER TABLE public.user_roles
  ADD COLUMN IF NOT EXISTS owner_id uuid,
  ADD COLUMN IF NOT EXISTS managed_property_id uuid,
  ADD COLUMN IF NOT EXISTS max_properties integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS onboarding_completed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS onboarding_step integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS temp_password_changed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS first_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT
    '{"can_add_staff":true,"can_view_reports":true,"can_refund":false,"can_add_payment":true,"can_close_day":true}'::jsonb;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS owner_id uuid,
  ADD COLUMN IF NOT EXISTS managed_property_id uuid,
  ADD COLUMN IF NOT EXISTS max_properties integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS onboarding_completed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS onboarding_step integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS temp_password_changed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS first_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT
    '{"can_add_staff":true,"can_view_reports":true,"can_refund":false,"can_add_payment":true,"can_close_day":true}'::jsonb;

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS owner_id uuid,
  ADD COLUMN IF NOT EXISTS created_by_role text,
  ADD COLUMN IF NOT EXISTS created_by_email text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending_approval',
  ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'bronze',
  ADD COLUMN IF NOT EXISTS subscription_expiry date,
  ADD COLUMN IF NOT EXISTS is_approved boolean NOT NULL DEFAULT false;

UPDATE public.properties
  SET id = gen_random_uuid()
  WHERE id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS properties_id_unique ON public.properties(id);

ALTER TABLE public.properties
  DROP CONSTRAINT IF EXISTS properties_status_check,
  DROP CONSTRAINT IF EXISTS properties_plan_check,
  ADD CONSTRAINT properties_status_check
    CHECK (status IN ('active','pending_approval','suspended','trial','rejected')),
  ADD CONSTRAINT properties_plan_check
    CHECK (plan IN ('bronze','silver','gold'));

CREATE TABLE IF NOT EXISTS public.property_admin_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  invited_by uuid,
  max_properties integer NOT NULL DEFAULT 3,
  plan_allowed text NOT NULL DEFAULT 'bronze',
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days')
);

CREATE TABLE IF NOT EXISTS public.property_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid,
  requested_max integer NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cash_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  manager_id uuid,
  date date NOT NULL,
  cash_total numeric(12,2) NOT NULL DEFAULT 0,
  airtel_total numeric(12,2) NOT NULL DEFAULT 0,
  mtn_total numeric(12,2) NOT NULL DEFAULT 0,
  card_total numeric(12,2) NOT NULL DEFAULT 0,
  bank_total numeric(12,2) NOT NULL DEFAULT 0,
  notes text,
  status text NOT NULL DEFAULT 'pending_admin_confirmation',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.onboarding_progress (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  step_1_property_done boolean NOT NULL DEFAULT false,
  step_2_manager_done boolean NOT NULL DEFAULT false,
  step_3_rooms_done boolean NOT NULL DEFAULT false,
  demo_data_created boolean NOT NULL DEFAULT false,
  approved_by_super_admin boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.owner_subscriptions (
  owner_id uuid PRIMARY KEY,
  plan text NOT NULL DEFAULT 'bronze',
  price numeric(12,2) NOT NULL DEFAULT 0,
  expiry date,
  status text NOT NULL DEFAULT 'trial'
);

CREATE TABLE IF NOT EXISTS public.property_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(property_id, name)
);

CREATE TABLE IF NOT EXISTS public.property_payment_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  method text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(property_id, method)
);

CREATE TABLE IF NOT EXISTS public.property_room_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL,
  name text NOT NULL,
  default_price numeric(12,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(property_id, name)
);

CREATE TABLE IF NOT EXISTS public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid,
  department text NOT NULL DEFAULT 'rooms',
  payment_method text NOT NULL DEFAULT 'cash',
  amount numeric(12,2) NOT NULL DEFAULT 0,
  guest_name text,
  room_number text,
  received_by text,
  status text NOT NULL DEFAULT 'paid',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_department_check,
  DROP CONSTRAINT IF EXISTS payments_method_check,
  ADD CONSTRAINT payments_department_check
    CHECK (department IN ('rooms','restaurant','bar','laundry','other')),
  ADD CONSTRAINT payments_method_check
    CHECK (payment_method IN ('cash','airtel_money','mtn_momo','zamtel_kwacha','card_pos','bank_transfer','credit'));

CREATE OR REPLACE FUNCTION public.create_property_with_defaults(property_data jsonb)
RETURNS public.properties
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_max integer;
  v_owned integer;
  v_property public.properties%ROWTYPE;
  v_code text;
  v_name text;
  v_address text;
  v_phone text;
  v_count integer;
  v_i integer;
  v_property_type text;
  v_is_super boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first';
  END IF;

  SELECT role, coalesce(max_properties,3)
    INTO v_role, v_max
  FROM public.user_roles
  WHERE user_id = v_uid;

  v_role := coalesce(v_role, '');
  v_is_super := v_role = 'super_admin';
  IF v_role <> 'super_admin' AND v_role <> 'property_admin' THEN
    RAISE EXCEPTION 'Only a Super Admin or Property Admin can create properties';
  END IF;

  IF NOT v_is_super THEN
    SELECT count(*) INTO v_owned
    FROM public.properties
    WHERE owner_id = v_uid;
    IF v_owned >= v_max THEN
      RAISE EXCEPTION 'Property limit reached';
    END IF;
  END IF;

  v_code := upper(trim(coalesce(property_data->>'code','')));
  v_name := trim(coalesce(property_data->>'name',''));
  v_address := trim(coalesce(property_data->>'address',''));
  v_phone := trim(coalesce(property_data->>'phone',''));
  v_count := greatest(1, least(500, coalesce((property_data->>'room_count')::integer,10)));
  v_property_type := trim(coalesce(property_data->>'property_type','Lodge'));

  IF v_code = '' OR v_name = '' OR v_address = '' OR v_phone = '' THEN
    RAISE EXCEPTION 'Property code, name, address and phone are required';
  END IF;

  INSERT INTO public.properties(
    code,name,address,phone,property_type,owner_id,created_by_role,created_by_email,
    status,plan,subscription_expiry,is_approved
  )
  VALUES(
    v_code,v_name,v_address,v_phone,v_property_type,
    CASE WHEN v_is_super THEN null else v_uid end,
    v_role,
    (SELECT email FROM auth.users WHERE id=v_uid),
    CASE WHEN v_is_super THEN 'active' ELSE 'pending_approval' END,
    coalesce(property_data->>'plan','bronze'),
    null,
    v_is_super
  )
  RETURNING * INTO v_property;

  FOR v_i IN 1..v_count LOOP
    INSERT INTO public.operation_rows(property_code,kind,id,payload)
    VALUES(
      v_code,'rooms',lpad((100+v_i)::text,3,'0'),
      jsonb_build_object(
        'number',lpad((100+v_i)::text,3,'0'),
        'type','Standard',
        'floor','1',
        'price',0,
        'status','Available'
      )
    )
    ON CONFLICT(property_code,kind,id) DO NOTHING;
  END LOOP;

  INSERT INTO public.property_departments(property_id,name)
  SELECT v_property.id, department
  FROM unnest(array['rooms','restaurant','bar','laundry','other']) department
  ON CONFLICT DO NOTHING;

  INSERT INTO public.property_payment_methods(property_id,method)
  SELECT v_property.id, method
  FROM unnest(array[
    'cash','airtel_money','mtn_momo','zamtel_kwacha','card_pos','bank_transfer'
  ]) method
  ON CONFLICT DO NOTHING;

  INSERT INTO public.property_room_types(property_id,name,default_price)
  SELECT v_property.id, room_type, 0
  FROM unnest(array['Standard','Deluxe','Executive','Suite']) room_type
  ON CONFLICT DO NOTHING;

  INSERT INTO public.onboarding_progress(user_id)
  VALUES(v_uid)
  ON CONFLICT(user_id) DO UPDATE SET step_1_property_done=true;

  RETURN v_property;
END;
$$;

REVOKE ALL ON FUNCTION public.create_property_with_defaults(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_property_with_defaults(jsonb) TO authenticated;

ALTER TABLE public.property_admin_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_handovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onboarding_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.property_room_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS property_admin_invites_super ON public.property_admin_invites;
CREATE POLICY property_admin_invites_super ON public.property_admin_invites
  FOR ALL TO authenticated
  USING (public.gpm_role()='super_admin')
  WITH CHECK (public.gpm_role()='super_admin');

DROP POLICY IF EXISTS property_requests_owner ON public.property_requests;
CREATE POLICY property_requests_owner ON public.property_requests
  FOR ALL TO authenticated
  USING (owner_id=auth.uid() OR public.gpm_role()='super_admin')
  WITH CHECK (owner_id=auth.uid() OR public.gpm_role()='super_admin');

DROP POLICY IF EXISTS onboarding_progress_owner ON public.onboarding_progress;
CREATE POLICY onboarding_progress_owner ON public.onboarding_progress
  FOR ALL TO authenticated
  USING (user_id=auth.uid() OR public.gpm_role()='super_admin')
  WITH CHECK (user_id=auth.uid() OR public.gpm_role()='super_admin');

DROP POLICY IF EXISTS properties_master_role_read ON public.properties;
CREATE POLICY properties_master_role_read ON public.properties
  FOR SELECT TO authenticated
  USING (
    public.gpm_role()='super_admin'
    OR owner_id=auth.uid()
    OR code=(SELECT managed_property_id::text FROM public.user_roles WHERE user_id=auth.uid())
  );

DROP POLICY IF EXISTS properties_property_admin_update ON public.properties;
CREATE POLICY properties_property_admin_update ON public.properties
  FOR UPDATE TO authenticated
  USING (
    public.gpm_role()='super_admin'
    OR (owner_id=auth.uid() AND public.gpm_role()='property_admin')
  )
  WITH CHECK (
    public.gpm_role()='super_admin'
    OR (owner_id=auth.uid() AND public.gpm_role()='property_admin')
  );

DROP POLICY IF EXISTS payments_master_role_read ON public.payments;
CREATE POLICY payments_master_role_read ON public.payments
  FOR SELECT TO authenticated
  USING (
    public.gpm_role()='super_admin'
    OR property_id IN (
      SELECT id FROM public.properties WHERE owner_id=auth.uid()
    )
    OR property_id::text=(
      SELECT managed_property_id::text FROM public.user_roles WHERE user_id=auth.uid()
    )
  );

DROP POLICY IF EXISTS payments_master_role_write ON public.payments;
CREATE POLICY payments_master_role_write ON public.payments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.gpm_role()='super_admin'
    OR property_id IN (SELECT id FROM public.properties WHERE owner_id=auth.uid())
    OR property_id::text=(SELECT managed_property_id::text FROM public.user_roles WHERE user_id=auth.uid())
  );

NOTIFY pgrst, 'reload schema';
COMMIT;
