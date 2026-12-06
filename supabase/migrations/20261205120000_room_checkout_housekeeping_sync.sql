BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE TABLE IF NOT EXISTS public.restaurant_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  room_number text,
  guest_name text,
  item text,
  amount numeric NOT NULL CHECK (amount >= 0),
  charge_type text,
  payment_status text NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid', 'paid', 'declined')),
  decline_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS restaurant_orders_property_created_idx
  ON public.restaurant_orders (property_code, created_at DESC);

ALTER TABLE public.restaurant_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS restaurant_orders_property_access ON public.restaurant_orders;
CREATE POLICY restaurant_orders_property_access ON public.restaurant_orders
  FOR ALL TO authenticated
  USING (
    property_code = public.gpm_property()
    AND public.gpm_role() IN ('Admin', 'Manager', 'Supervisor', 'Front Desk', 'Restaurant')
  )
  WITH CHECK (
    property_code = public.gpm_property()
    AND public.gpm_role() IN ('Admin', 'Manager', 'Supervisor', 'Front Desk', 'Restaurant')
  );

REVOKE ALL ON public.restaurant_orders FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.restaurant_orders TO authenticated;
GRANT ALL ON public.restaurant_orders TO service_role;

DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'restaurant_orders'
    ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.restaurant_orders;
  END IF;
END;
$publication$;

CREATE TABLE IF NOT EXISTS public.room_housekeeping_sync_state (
  property_code text NOT NULL REFERENCES public.properties(code) ON DELETE CASCADE,
  room_number text NOT NULL,
  dirty_revision integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_code, room_number)
);

ALTER TABLE public.room_housekeeping_sync_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.room_housekeeping_sync_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.room_housekeeping_sync_state TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_ensure_dirty_room_housekeeping_task(
  p_property_code text,
  p_room_number text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  room_revision integer;
  current_dirty_revision integer;
  task_id text;
BEGIN
  IF p_property_code IS NULL OR p_room_number IS NULL OR p_room_number = '' THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(913202, hashtext(p_property_code || ':' || p_room_number));

  SELECT room.revision
  INTO room_revision
  FROM public.operation_rows AS room
  WHERE room.property_code = p_property_code
    AND room.kind = 'rooms'
    AND room.id = p_room_number
    AND NOT room.deleted
    AND room.payload->>'status' = 'Dirty';

  IF room_revision IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.room_housekeeping_sync_state AS current_state (
    property_code,
    room_number,
    dirty_revision
  )
  VALUES (p_property_code, p_room_number, room_revision)
  ON CONFLICT (property_code, room_number) DO UPDATE
  SET
    dirty_revision = COALESCE(
      current_state.dirty_revision,
      EXCLUDED.dirty_revision
    ),
    updated_at = now()
  RETURNING dirty_revision INTO current_dirty_revision;

  IF current_dirty_revision IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.operation_rows AS task
    WHERE task.property_code = p_property_code
      AND task.kind = 'housekeeping_tasks'
      AND NOT task.deleted
      AND task.payload->>'room_number' = p_room_number
      AND task.payload->>'task' = 'Clean Room'
      AND (
        task.payload->>'room_cycle_revision' = current_dirty_revision::text
        OR (
          task.payload->>'room_cycle_revision' IS NULL
          AND COALESCE(task.payload->>'status', 'Reported') NOT IN ('Done', 'Inspected')
        )
      )
  ) THEN
    RETURN false;
  END IF;

  task_id := gen_random_uuid()::text;
  INSERT INTO public.operation_rows (
    property_code,
    kind,
    id,
    payload,
    revision,
    deleted
  )
  VALUES (
    p_property_code,
    'housekeeping_tasks',
    task_id,
    jsonb_build_object(
      'id', task_id,
      'property_code', p_property_code,
      'room_number', p_room_number,
      'task', 'Clean Room',
      'assigned_to', '',
      'status', 'Reported',
      'priority', 'High',
      'created_at', now(),
      'room_cycle_revision', current_dirty_revision
    ),
    1,
    false
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_ensure_dirty_room_housekeeping_task(text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_ensure_dirty_room_housekeeping_task(text, text)
  TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.gpm_create_checkout_housekeeping_task()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  old_status text;
BEGIN
  IF NEW.kind <> 'rooms' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    old_status := OLD.payload->>'status';
  END IF;

  IF NEW.deleted OR NEW.payload->>'status' IS DISTINCT FROM 'Dirty' THEN
    IF old_status = 'Dirty' OR NEW.deleted THEN
      UPDATE public.room_housekeeping_sync_state
      SET dirty_revision = NULL, updated_at = now()
      WHERE property_code = NEW.property_code
        AND room_number = NEW.id;
    END IF;
    RETURN NEW;
  END IF;

  IF old_status IS DISTINCT FROM 'Dirty' THEN
    INSERT INTO public.room_housekeeping_sync_state (
      property_code,
      room_number,
      dirty_revision
    )
    VALUES (NEW.property_code, NEW.id, NEW.revision)
    ON CONFLICT (property_code, room_number) DO UPDATE
    SET dirty_revision = EXCLUDED.dirty_revision, updated_at = now();
  END IF;

  PERFORM public.gpm_ensure_dirty_room_housekeeping_task(NEW.property_code, NEW.id);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_create_checkout_housekeeping_task()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS gpm_create_checkout_housekeeping_task ON public.operation_rows;
CREATE TRIGGER gpm_create_checkout_housekeeping_task
  AFTER INSERT OR UPDATE OF payload, deleted ON public.operation_rows
  FOR EACH ROW
  EXECUTE FUNCTION public.gpm_create_checkout_housekeeping_task();

CREATE OR REPLACE FUNCTION public.gpm_sync_dirty_room_housekeeping_tasks()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  room record;
  created_count integer := 0;
BEGIN
  FOR room IN
    SELECT property_code, id
    FROM public.operation_rows
    WHERE kind = 'rooms'
      AND NOT deleted
      AND payload->>'status' = 'Dirty'
    ORDER BY property_code, id
  LOOP
    IF public.gpm_ensure_dirty_room_housekeeping_task(room.property_code, room.id) THEN
      created_count := created_count + 1;
    END IF;
  END LOOP;

  RETURN created_count;
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_sync_dirty_room_housekeeping_tasks()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_sync_dirty_room_housekeeping_tasks()
  TO service_role, postgres;

DO $setup$
DECLARE
  existing_job bigint;
BEGIN
  SELECT jobid
  INTO existing_job
  FROM cron.job
  WHERE jobname = 'gpm-room-auto-sync';

  IF existing_job IS NOT NULL THEN
    PERFORM cron.unschedule(existing_job);
  END IF;

  PERFORM cron.schedule(
    'gpm-room-auto-sync',
    '0 * * * *',
    'SELECT public.gpm_sync_dirty_room_housekeeping_tasks();'
  );
END;
$setup$;

NOTIFY pgrst, 'reload schema';
COMMIT;
