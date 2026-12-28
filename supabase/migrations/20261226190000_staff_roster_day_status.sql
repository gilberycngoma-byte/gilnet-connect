BEGIN;

ALTER TABLE public.staff_shift_assignments
  ADD COLUMN IF NOT EXISTS day_status text NOT NULL DEFAULT 'Scheduled';

UPDATE public.staff_shift_assignments
   SET day_status = 'Off'
 WHERE shift_pattern = 'Off'
   AND day_status = 'Scheduled';

ALTER TABLE public.staff_shift_assignments
  DROP CONSTRAINT IF EXISTS staff_shift_assignments_day_status_check,
  ADD CONSTRAINT staff_shift_assignments_day_status_check
    CHECK (
      (day_status = 'Scheduled' AND shift_pattern IN ('Morning', 'Afternoon', 'Night'))
      OR (day_status IN ('Off', 'Sick', 'Leave') AND shift_pattern = 'Off')
    );

NOTIFY pgrst, 'reload schema';
COMMIT;
