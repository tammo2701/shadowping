-- Store the database-observed acceptance time separately from recorded_at,
-- which is supplied by the device and represents the GPS fix time.
-- Existing rows intentionally remain NULL: their historical server receipt
-- time cannot be reconstructed from recorded_at.

ALTER TABLE public.player_positions
  ADD COLUMN last_received_at timestamptz;

CREATE FUNCTION public.shadowping_set_player_positions_last_received_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  NEW.last_received_at := clock_timestamp();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.shadowping_set_player_positions_last_received_at()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER shadowping_set_player_positions_last_received_at
  BEFORE INSERT OR UPDATE ON public.player_positions
  FOR EACH ROW
  EXECUTE FUNCTION public.shadowping_set_player_positions_last_received_at();

COMMENT ON COLUMN public.player_positions.last_received_at IS
  'Database clock time when this position row was last inserted or updated; distinct from the device GPS fix time in recorded_at.';

-- Manual rollback (run only if this migration must be reverted):
-- BEGIN;
-- DROP TRIGGER IF EXISTS shadowping_set_player_positions_last_received_at
--   ON public.player_positions;
-- DROP FUNCTION IF EXISTS public.shadowping_set_player_positions_last_received_at();
-- ALTER TABLE public.player_positions DROP COLUMN IF EXISTS last_received_at;
-- COMMIT;
