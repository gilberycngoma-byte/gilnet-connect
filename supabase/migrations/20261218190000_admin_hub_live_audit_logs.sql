BEGIN;

GRANT SELECT ON TABLE public.admin_hub_audit_logs TO authenticated;

DROP POLICY IF EXISTS admin_hub_audit_logs_super_admin_read
  ON public.admin_hub_audit_logs;
CREATE POLICY admin_hub_audit_logs_super_admin_read
  ON public.admin_hub_audit_logs
  FOR SELECT
  TO authenticated
  USING ((auth.jwt() -> 'app_metadata' ->> 'super_admin') = 'true');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'admin_hub_audit_logs'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.admin_hub_audit_logs;
  END IF;
END
$$;

COMMIT;
