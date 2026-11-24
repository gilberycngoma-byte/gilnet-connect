BEGIN;

CREATE OR REPLACE FUNCTION public.gpm_security_dashboard_metrics()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tables jsonb := '[]'::jsonb;
  v_disabled_tables jsonb := '[]'::jsonb;
  v_total_tables integer := 0;
  v_rls_enabled_tables integer := 0;
  v_latest_backup jsonb := NULL;
  v_last_successful_backup_at timestamptz := NULL;
  v_backup_tracking_available boolean := false;
  v_password_failures bigint := 0;
  v_staff_failures bigint := 0;
  v_active_password_locks bigint := 0;
  v_login_tracking_available boolean := false;
  v_rate_limit_table_detected boolean := false;
BEGIN
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE c.relrowsecurity)::integer,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'name', c.relname,
          'enabled', c.relrowsecurity,
          'forced', c.relforcerowsecurity
        )
        ORDER BY c.relname
      ),
      '[]'::jsonb
    ),
    COALESCE(
      jsonb_agg(c.relname ORDER BY c.relname)
        FILTER (WHERE NOT c.relrowsecurity),
      '[]'::jsonb
    )
  INTO
    v_total_tables,
    v_rls_enabled_tables,
    v_tables,
    v_disabled_tables
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p');

  IF pg_catalog.to_regclass('public.property_backup_runs') IS NOT NULL THEN
    v_backup_tracking_available := true;
    EXECUTE $query$
      SELECT
        (
          SELECT jsonb_build_object(
            'property_code', property_code,
            'created_at', created_at,
            'status', status
          )
          FROM public.property_backup_runs
          ORDER BY created_at DESC
          LIMIT 1
        ),
        max(created_at) FILTER (WHERE status = 'success')
      FROM public.property_backup_runs
    $query$
    INTO v_latest_backup, v_last_successful_backup_at;
  END IF;

  IF pg_catalog.to_regclass('public.gpm_auth_login_attempts') IS NOT NULL THEN
    v_login_tracking_available := true;
    EXECUTE $query$
      SELECT
        COALESCE(
          sum(failed_attempts) FILTER (
            WHERE updated_at >= now() - interval '15 minutes'
          ),
          0
        )::bigint,
        count(*) FILTER (WHERE locked_until > now())::bigint
      FROM public.gpm_auth_login_attempts
    $query$
    INTO v_password_failures, v_active_password_locks;
  END IF;

  IF pg_catalog.to_regclass('public.staff_login_attempts') IS NOT NULL THEN
    v_login_tracking_available := true;
    EXECUTE $query$
      SELECT COALESCE(
        sum(attempts) FILTER (
          WHERE window_started_at >= now() - interval '15 minutes'
        ),
        0
      )::bigint
      FROM public.staff_login_attempts
    $query$
    INTO v_staff_failures;
  END IF;

  v_rate_limit_table_detected :=
    pg_catalog.to_regclass('public.rate_limits') IS NOT NULL
    OR pg_catalog.to_regclass('public.gpm_api_rate_limits') IS NOT NULL;

  RETURN jsonb_build_object(
    'checked_at', now(),
    'rls', jsonb_build_object(
      'total_tables', v_total_tables,
      'enabled_tables', v_rls_enabled_tables,
      'disabled_tables', v_disabled_tables,
      'tables', v_tables
    ),
    'backup', jsonb_build_object(
      'tracking_available', v_backup_tracking_available,
      'latest', v_latest_backup,
      'last_successful_at', v_last_successful_backup_at
    ),
    'failed_logins', jsonb_build_object(
      'tracking_available', v_login_tracking_available,
      'window_minutes', 15,
      'count', v_password_failures + v_staff_failures,
      'active_password_locks', v_active_password_locks
    ),
    'rate_limits', jsonb_build_object(
      'table_detected', v_rate_limit_table_detected
    ),
    'uptime', jsonb_build_object(
      'status', 'ok',
      'database', 'connected',
      'checked_at', now(),
      'historical_monitoring_configured', false
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_security_dashboard_metrics()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_security_dashboard_metrics()
  TO service_role;

COMMIT;
