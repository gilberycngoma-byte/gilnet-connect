BEGIN;

REVOKE ALL ON FUNCTION public.gpm_check_in(), public.gpm_check_out()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gpm_check_in(), public.gpm_check_out()
  TO authenticated;

REVOKE ALL ON FUNCTION public.gpm_check_in(uuid, inet), public.gpm_check_out(uuid, inet)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_check_in(uuid, inet), public.gpm_check_out(uuid, inet)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
