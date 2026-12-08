BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE TABLE public.night_audit_reminders (
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  business_date date NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  PRIMARY KEY (property_code, business_date, user_id)
);

ALTER TABLE public.night_audit_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.night_audit_reminders FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.gpm_create_overdue_night_audit_reminders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  due_date date := (now() AT TIME ZONE 'Africa/Lusaka')::date - 2;
  created_count integer;
BEGIN
  INSERT INTO public.night_audit_reminders (
    property_code,
    business_date,
    user_id,
    message
  )
  WITH assigned_staff AS (
    SELECT assignee.property_code, assignee.user_id
    FROM public.night_audit_assignees AS assignee
    JOIN public.staff_members AS member
      ON member.auth_user_id = assignee.user_id
      AND member.property_code = assignee.property_code
      AND member.active
  ),
  reminder_recipients AS (
    SELECT property_code, user_id
    FROM assigned_staff

    UNION

    SELECT property.code, role_row.user_id
    FROM public.properties AS property
    JOIN public.user_roles AS role_row
      ON role_row.property_code = property.code
      AND role_row.role IN (
        'Admin', 'Manager', 'Supervisor',
        'super_admin', 'property_admin', 'property_manager'
      )
    JOIN public.staff_members AS member
      ON member.auth_user_id = role_row.user_id
      AND member.property_code = property.code
      AND member.active
    WHERE NOT EXISTS (
      SELECT 1
      FROM assigned_staff
      WHERE assigned_staff.property_code = property.code
    )
  )
  SELECT
    recipient.property_code,
    due_date,
    recipient.user_id,
    pg_catalog.format(
      'Night Audit for %s has not been closed within 24 hours. Please complete it or contact the property administrator.',
      due_date
    )
  FROM reminder_recipients AS recipient
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.operation_rows AS audit
    WHERE audit.property_code = recipient.property_code
      AND audit.kind = 'night_audit_reports'
      AND NOT audit.deleted
      AND audit.payload->>'date' = due_date::text
      AND audit.payload->>'status' = 'Closed'
  )
  ON CONFLICT (property_code, business_date, user_id) DO NOTHING;

  GET DIAGNOSTICS created_count = ROW_COUNT;
  RETURN created_count;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_create_overdue_night_audit_reminders()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_create_overdue_night_audit_reminders()
  TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.gpm_claim_night_audit_reminders()
RETURNS TABLE (business_date date, message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.gpm_property() IS NULL THEN
    RAISE EXCEPTION 'Sign in to view Night Audit reminders.';
  END IF;

  RETURN QUERY
  WITH pending AS (
    SELECT reminder.property_code, reminder.business_date, reminder.user_id
    FROM public.night_audit_reminders AS reminder
    WHERE reminder.property_code = public.gpm_property()
      AND reminder.user_id = auth.uid()
      AND reminder.read_at IS NULL
    ORDER BY reminder.business_date DESC
    LIMIT 20
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.night_audit_reminders AS reminder
  SET read_at = now()
  FROM pending
  WHERE reminder.property_code = pending.property_code
    AND reminder.business_date = pending.business_date
    AND reminder.user_id = pending.user_id
  RETURNING reminder.business_date, reminder.message;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_claim_night_audit_reminders()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_claim_night_audit_reminders()
  TO authenticated;

DO $setup$
DECLARE
  existing_job bigint;
BEGIN
  SELECT jobid
  INTO existing_job
  FROM cron.job
  WHERE jobname = 'gpm-night-audit-reminders';

  IF existing_job IS NOT NULL THEN
    PERFORM cron.unschedule(existing_job);
  END IF;

  PERFORM cron.schedule(
    'gpm-night-audit-reminders',
    '0 * * * *',
    'SELECT public.gpm_create_overdue_night_audit_reminders();'
  );
END;
$setup$;

NOTIFY pgrst, 'reload schema';

COMMIT;
