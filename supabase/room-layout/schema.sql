BEGIN;

CREATE TABLE IF NOT EXISTS public.room_layouts (
  property_code text NOT NULL,
  room_number text NOT NULL CHECK (length(btrim(room_number)) BETWEEN 1 AND 32),
  room_number_key text GENERATED ALWAYS AS (lower(btrim(room_number))) STORED,
  room_type text NOT NULL CHECK (length(btrim(room_type)) BETWEEN 1 AND 80),
  floor text NOT NULL CHECK (length(btrim(floor)) BETWEEN 1 AND 40),
  display_order integer NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  deleted boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (property_code, room_number_key)
);

CREATE INDEX IF NOT EXISTS room_layouts_property_order_idx
  ON public.room_layouts (property_code, display_order, room_number_key);

ALTER TABLE public.room_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_layouts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.room_layouts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.room_layouts TO service_role;

CREATE OR REPLACE FUNCTION public.gpm_room_layout_mutate(
  target_property_code text,
  target_room_number text,
  target_room_type text,
  target_floor text,
  target_display_order integer,
  expected_revision bigint,
  mark_deleted boolean,
  actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_row public.room_layouts%ROWTYPE;
  next_revision bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Only the GPM room-layout service can update room layouts.';
  END IF;
  IF target_property_code IS NULL
     OR target_property_code !~ '^[A-Z0-9 _-]{1,32}$'
     OR target_room_number IS NULL
     OR length(btrim(target_room_number)) NOT BETWEEN 1 AND 32
     OR target_room_type IS NULL
     OR length(btrim(target_room_type)) NOT BETWEEN 1 AND 80
     OR target_floor IS NULL
     OR length(btrim(target_floor)) NOT BETWEEN 1 AND 40
     OR target_display_order IS NULL
     OR target_display_order < 0
     OR expected_revision IS NULL
     OR expected_revision < 0 THEN
    RAISE EXCEPTION 'Room layout data is invalid.';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      target_property_code || ':room-layout:' || lower(btrim(target_room_number)),
      0
    )
  );

  SELECT *
  INTO current_row
  FROM public.room_layouts
  WHERE property_code = target_property_code
    AND room_number_key = lower(btrim(target_room_number))
  FOR UPDATE;

  IF NOT FOUND THEN
    IF expected_revision <> 0 THEN
      RAISE EXCEPTION 'Conflict: room layout changed on another device.';
    END IF;
    INSERT INTO public.room_layouts (
      property_code,
      room_number,
      room_type,
      floor,
      display_order,
      revision,
      deleted,
      updated_by
    )
    VALUES (
      target_property_code,
      btrim(target_room_number),
      btrim(target_room_type),
      btrim(target_floor),
      target_display_order,
      1,
      mark_deleted,
      actor_user_id
    )
    RETURNING * INTO current_row;
  ELSE
    IF current_row.revision <> expected_revision THEN
      RAISE EXCEPTION 'Conflict: room layout changed on another device.';
    END IF;
    next_revision := current_row.revision + 1;
    UPDATE public.room_layouts
    SET room_number = btrim(target_room_number),
        room_type = btrim(target_room_type),
        floor = btrim(target_floor),
        display_order = target_display_order,
        revision = next_revision,
        deleted = mark_deleted,
        updated_by = actor_user_id,
        updated_at = now()
    WHERE property_code = target_property_code
      AND room_number_key = lower(btrim(target_room_number))
    RETURNING * INTO current_row;
  END IF;

  RETURN jsonb_build_object(
    'property_code', current_row.property_code,
    'room_number', current_row.room_number,
    'room_type', current_row.room_type,
    'floor', current_row.floor,
    'display_order', current_row.display_order,
    'revision', current_row.revision,
    'deleted', current_row.deleted,
    'updated_at', current_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.gpm_room_layout_mutate(
  text, text, text, text, integer, bigint, boolean, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gpm_room_layout_mutate(
  text, text, text, text, integer, bigint, boolean, uuid
) TO service_role;

COMMIT;
