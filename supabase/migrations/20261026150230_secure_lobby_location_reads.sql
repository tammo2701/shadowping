-- Restrict GPS rows to the same lobby and role/team rules used by Game.jsx.
-- The helper is SECURITY DEFINER so its read of player_positions for the
-- spectator proximity rule cannot recurse through the policies below.
-- Migration execution must use the Supabase postgres role (BYPASSRLS).
-- PRECONDITION / remaining risk: this policy trusts lobby_players membership
-- rows and lobby_settings visibility values. Existing permissive INSERT/UPDATE
-- policies on those tables are intentionally outside this migration's scope;
-- harden them separately before treating this as a complete authorization
-- boundary (a user may otherwise forge membership or broaden visibility).

CREATE OR REPLACE FUNCTION private.visible_lobby_player_ids()
RETURNS TABLE (lobby_id uuid, player_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH viewer_memberships AS (
    SELECT
      lp.lobby_id,
      lp.id AS viewer_player_id,
      lp.role AS viewer_role,
      lp.status AS viewer_status,
      lp.team AS viewer_team,
      ls.all_see_all,
      ls.hunter_sees_runners,
      ls.runners_see_hunter,
      ls.runners_see_runners
    FROM public.lobby_players AS lp
    JOIN public.lobbies AS lobby
      ON lobby.id = lp.lobby_id
    JOIN public.lobby_settings AS ls
      ON ls.lobby_id = lp.lobby_id
    WHERE lp.user_id = (SELECT auth.uid())
      AND lp.role IN ('hunter', 'runner')
      AND lp.status IN ('active', 'caught', 'eliminated')
      -- Missing or invalid visibility settings fail closed.
      AND ls.all_see_all IS NOT NULL
      AND ls.hunter_sees_runners IS NOT NULL
      AND ls.runners_see_hunter IS NOT NULL
      AND ls.runners_see_runners IS NOT NULL
  ),
  viewer_access AS (
    SELECT
      vm.*,
      CASE
        WHEN vm.viewer_status IN ('caught', 'eliminated') THEN NOT EXISTS (
          SELECT 1
          FROM public.player_positions AS own_position
          JOIN public.lobby_players AS active_player
            ON active_player.lobby_id = vm.lobby_id
           AND active_player.status = 'active'
           AND active_player.id <> vm.viewer_player_id
          JOIN public.player_positions AS active_position
            ON active_position.player_id = active_player.id
           AND active_position.lobby_id = vm.lobby_id
          CROSS JOIN LATERAL (
            SELECT
              pg_catalog.power(
                pg_catalog.sin(
                  pg_catalog.radians(
                    active_position.latitude::double precision
                    - own_position.latitude::double precision
                  ) / 2.0
                ),
                2.0
              )
              + pg_catalog.cos(pg_catalog.radians(own_position.latitude::double precision))
              * pg_catalog.cos(pg_catalog.radians(active_position.latitude::double precision))
              * pg_catalog.power(
                  pg_catalog.sin(
                    pg_catalog.radians(
                      active_position.longitude::double precision
                      - own_position.longitude::double precision
                    ) / 2.0
                  ),
                  2.0
                ) AS raw_a
          ) AS haversine
          CROSS JOIN LATERAL (
            SELECT CASE
              WHEN haversine.raw_a < 0.0 THEN 0.0::double precision
              WHEN haversine.raw_a > 1.0 THEN 1.0::double precision
              ELSE haversine.raw_a
            END AS a
          ) AS clamped
          WHERE own_position.lobby_id = vm.lobby_id
            AND own_position.player_id = vm.viewer_player_id
            AND 6371000.0 * 2.0
              * pg_catalog.atan2(
                  pg_catalog.sqrt(clamped.a),
                  pg_catalog.sqrt(1.0 - clamped.a)
                ) < 50.0
        )
        ELSE false
      END AS spectator_can_see_all
    FROM viewer_memberships AS vm
  )
  SELECT access.lobby_id, target.id
  FROM viewer_access AS access
  JOIN public.lobby_players AS target
    ON target.lobby_id = access.lobby_id
  WHERE CASE
    -- Game.jsx treats caught/eliminated players as spectators: they see all
    -- lobby positions unless an active player is within 50 metres.
    WHEN access.viewer_status IN ('caught', 'eliminated')
      THEN access.spectator_can_see_all
    ELSE
      target.id = access.viewer_player_id
      OR access.all_see_all
      OR (
        access.viewer_role = 'hunter'
        AND access.hunter_sees_runners
        AND target.role = 'runner'
      )
      OR (
        access.viewer_role = 'runner'
        AND target.role = 'hunter'
        AND access.runners_see_hunter
      )
      OR (
        access.viewer_role = 'runner'
        AND target.role = 'runner'
        AND access.runners_see_runners
      )
      OR (
        access.viewer_team IS NOT NULL
        AND target.team = access.viewer_team
        AND target.role = access.viewer_role
      )
  END;
END;
$function$;

REVOKE ALL ON FUNCTION private.visible_lobby_player_ids()
  FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT EXECUTE ON FUNCTION private.visible_lobby_player_ids()
  TO authenticated;

ALTER TABLE public.player_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.location_history ENABLE ROW LEVEL SECURITY;

-- Remove every currently permissive SELECT policy on these two GPS tables.
DROP POLICY IF EXISTS "Alle können Positionen lesen" ON public.player_positions;
DROP POLICY IF EXISTS "Angemeldete Nutzer können Positionen sehen" ON public.player_positions;
DROP POLICY IF EXISTS pp_select ON public.player_positions;

DROP POLICY IF EXISTS "Angemeldete Nutzer können History sehen" ON public.location_history;
DROP POLICY IF EXISTS "Spieler können History lesen" ON public.location_history;
DROP POLICY IF EXISTS lh_select ON public.location_history;

CREATE POLICY player_positions_select_visible_lobby_members
  ON public.player_positions
  FOR SELECT
  TO authenticated
  USING (
    (lobby_id, player_id) IN (
      SELECT visible.lobby_id, visible.player_id
      FROM private.visible_lobby_player_ids() AS visible
    )
  );

CREATE POLICY location_history_select_visible_lobby_members
  ON public.location_history
  FOR SELECT
  TO authenticated
  USING (
    (lobby_id, player_id) IN (
      SELECT visible.lobby_id, visible.player_id
      FROM private.visible_lobby_player_ids() AS visible
    )
  );

-- Manual rollback (run only if this migration must be reverted):
-- DROP POLICY IF EXISTS player_positions_select_visible_lobby_members
--   ON public.player_positions;
-- DROP POLICY IF EXISTS location_history_select_visible_lobby_members
--   ON public.location_history;
-- CREATE POLICY "Alle können Positionen lesen"
--   ON public.player_positions FOR SELECT TO authenticated USING (true);
-- CREATE POLICY "Angemeldete Nutzer können Positionen sehen"
--   ON public.player_positions FOR SELECT TO authenticated USING (true);
-- CREATE POLICY pp_select
--   ON public.player_positions FOR SELECT TO authenticated USING (true);
-- CREATE POLICY "Angemeldete Nutzer können History sehen"
--   ON public.location_history FOR SELECT TO authenticated USING (true);
-- CREATE POLICY "Spieler können History lesen"
--   ON public.location_history FOR SELECT TO authenticated USING (true);
-- CREATE POLICY lh_select
--   ON public.location_history FOR SELECT TO authenticated USING (true);
-- DROP FUNCTION IF EXISTS private.visible_lobby_player_ids();
-- REVOKE USAGE ON SCHEMA private FROM authenticated;
