BEGIN;

CREATE TABLE IF NOT EXISTS public.app_updates (
  version text PRIMARY KEY,
  apk_url text NOT NULL,
  message text NOT NULL DEFAULT '',
  force_update boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS app_updates_created_at_desc
  ON public.app_updates (created_at DESC);

ALTER TABLE public.app_updates ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.app_updates TO anon, authenticated;
GRANT ALL ON public.app_updates TO service_role;

DROP POLICY IF EXISTS app_updates_read ON public.app_updates;
CREATE POLICY app_updates_read
  ON public.app_updates
  FOR SELECT
  TO anon, authenticated
  USING (true);

COMMIT;
