BEGIN;

CREATE TABLE IF NOT EXISTS public.guest_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  full_name text NOT NULL,
  phone text NOT NULL,
  id_number text,
  email text,
  address text,
  total_stays integer NOT NULL DEFAULT 0,
  total_spent numeric(12,2) NOT NULL DEFAULT 0,
  last_stay_date date,
  preferences jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  blacklist boolean NOT NULL DEFAULT false,
  vip boolean NOT NULL DEFAULT false,
  document_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(property_code, phone)
);

CREATE TABLE IF NOT EXISTS public.housekeeping_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  room_number text NOT NULL,
  task text NOT NULL,
  assigned_to text,
  status text NOT NULL DEFAULT 'Reported',
  priority text NOT NULL DEFAULT 'Medium',
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  photo_url text
);

CREATE TABLE IF NOT EXISTS public.maintenance_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  room_number text NOT NULL,
  area text NOT NULL,
  issue text NOT NULL,
  reported_by text,
  priority text NOT NULL DEFAULT 'Medium',
  status text NOT NULL DEFAULT 'Reported',
  photo_url text,
  cost numeric(12,2),
  cost_approved boolean NOT NULL DEFAULT false,
  fixed_date date,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.preventive_maintenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  room_number text NOT NULL,
  area text NOT NULL,
  task text NOT NULL,
  due_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lost_found (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  item text NOT NULL,
  room_number text,
  found_by text,
  date timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'Kept'
);

CREATE TABLE IF NOT EXISTS public.patrol_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  officer text NOT NULL,
  area text NOT NULL,
  time timestamptz NOT NULL DEFAULT now(),
  note text,
  photo_url text
);

CREATE TABLE IF NOT EXISTS public.incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  date timestamptz NOT NULL DEFAULT now(),
  room text,
  type text NOT NULL,
  reported_by text,
  description text NOT NULL,
  action_taken text
);

CREATE TABLE IF NOT EXISTS public.key_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  room_number text NOT NULL,
  key_number text NOT NULL,
  status text NOT NULL DEFAULT 'At Reception',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);

CREATE TABLE IF NOT EXISTS public.night_audit_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  date date NOT NULL,
  rooms_sold integer NOT NULL DEFAULT 0,
  occupancy numeric(5,2) NOT NULL DEFAULT 0,
  revenue numeric(12,2) NOT NULL DEFAULT 0,
  check_ins integer NOT NULL DEFAULT 0,
  check_outs integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(property_code, date)
);

CREATE TABLE IF NOT EXISTS public.channel_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  channel text NOT NULL,
  external_property_id text,
  api_key_encrypted text,
  sync_availability boolean NOT NULL DEFAULT true,
  sync_prices boolean NOT NULL DEFAULT true,
  sync_reservations boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT false,
  last_sync timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(property_code, channel)
);

CREATE TABLE IF NOT EXISTS public.room_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  channel text NOT NULL,
  gpm_room_number text NOT NULL,
  external_room_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(property_code, channel, gpm_room_number)
);

CREATE TABLE IF NOT EXISTS public.channel_sync_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  channel text NOT NULL,
  action text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.guest_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.housekeeping_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maintenance_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preventive_maintenance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lost_found ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patrol_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.key_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.night_audit_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_sync_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'guest_profiles','housekeeping_tasks','maintenance_requests','preventive_maintenance',
    'lost_found','patrol_logs','key_records','night_audit_reports',
    'channel_connections','room_mappings','channel_sync_logs'
  ] LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I_property_read ON public.%I',
      table_name || '_property_read',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY %I_property_read ON public.%I FOR ALL TO authenticated
       USING (property_code = public.gpm_property())
       WITH CHECK (property_code = public.gpm_property())',
      table_name || '_property_read',
      table_name
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', table_name);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', table_name);
  END LOOP;
END $$;

DROP POLICY IF EXISTS incidents_property_read ON public.incidents;
DROP POLICY IF EXISTS incidents_management_read ON public.incidents;
CREATE POLICY incidents_property_insert ON public.incidents
  FOR INSERT TO authenticated
  WITH CHECK (property_code = public.gpm_property());
CREATE POLICY incidents_management_all ON public.incidents
  FOR ALL TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_role() IN ('Admin', 'Manager', 'Supervisor')
  )
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_role() IN ('Admin', 'Manager', 'Supervisor')
  );
GRANT SELECT, INSERT, UPDATE, DELETE ON public.incidents TO authenticated;
GRANT ALL ON public.incidents TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
