-- Public leaderboard over legacy client-written records.
-- Every result is explicitly marked unverified_approximate: roles and events
-- were historically writable by clients and are not authoritative evidence.
-- This function exposes names and aggregate values only; it returns no IDs,
-- lobby data, event metadata, GPS data, or replay data.

-- Drop/recreate so the return shape can be upgraded if an earlier draft was
-- installed before the all-round score column was added.
DROP FUNCTION IF EXISTS public.get_public_leaderboard(text, integer);

CREATE FUNCTION public.get_public_leaderboard(
  p_metric text,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  rank bigint,
  username text,
  display_name text,
  games bigint,
  wins bigint,
  catches bigint,
  caught bigint,
  allround_score bigint,
  data_quality text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_limit integer;
BEGIN
  IF p_metric IS NULL OR p_metric NOT IN ('allround', 'games', 'wins', 'catches', 'caught') THEN
    RAISE EXCEPTION 'Unsupported leaderboard metric';
  END IF;

  -- Bound response size for public callers. NULL uses the default page size.
  v_limit := greatest(1, least(coalesce(p_limit, 50), 100));

  RETURN QUERY
  WITH finished_lobbies AS (
    SELECT l.id
    FROM public.lobbies AS l
    WHERE l.status = 'finished'
  ),
  last_end_reason AS (
    SELECT DISTINCT ON (e.lobby_id)
      e.lobby_id,
      e.metadata ->> 'reason' AS reason
    FROM public.game_events AS e
    JOIN finished_lobbies AS fl ON fl.id = e.lobby_id
    WHERE e.event_type = 'game_ended'
    ORDER BY e.lobby_id, e.created_at DESC, e.id DESC
  ),
  player_game_rows AS (
    SELECT
      lp.id AS player_row_id,
      lp.user_id,
      lp.lobby_id,
      lp.role AS current_role,
      ler.reason
    FROM public.lobby_players AS lp
    JOIN finished_lobbies AS fl ON fl.id = lp.lobby_id
    LEFT JOIN last_end_reason AS ler ON ler.lobby_id = lp.lobby_id
  ),
  caught_events AS (
    SELECT
      e.lobby_id,
      e.actor_id AS player_row_id,
      1::bigint AS catches,
      0::bigint AS caught
    FROM public.game_events AS e
    JOIN finished_lobbies AS fl ON fl.id = e.lobby_id
    WHERE e.event_type = 'player_caught'
      AND e.actor_id IS NOT NULL

    UNION ALL

    SELECT
      e.lobby_id,
      e.target_id AS player_row_id,
      0::bigint AS catches,
      1::bigint AS caught
    FROM public.game_events AS e
    JOIN finished_lobbies AS fl ON fl.id = e.lobby_id
    WHERE e.event_type = 'player_caught'
      AND e.target_id IS NOT NULL
  ),
  event_counts AS (
    SELECT
      ce.lobby_id,
      ce.player_row_id,
      sum(ce.catches)::bigint AS catches,
      sum(ce.caught)::bigint AS caught
    FROM caught_events AS ce
    JOIN public.lobby_players AS lp
      ON lp.id = ce.player_row_id
     AND lp.lobby_id = ce.lobby_id
    GROUP BY ce.lobby_id, ce.player_row_id
  ),
  user_totals AS (
    SELECT
      pgr.user_id,
      count(*)::bigint AS games,
      count(*) FILTER (
        WHERE (pgr.current_role = 'hunter' AND pgr.reason = 'all_caught')
           OR (pgr.current_role = 'runner' AND pgr.reason = 'time_limit')
      )::bigint AS wins,
      coalesce(sum(ec.catches), 0)::bigint AS catches,
      coalesce(sum(ec.caught), 0)::bigint AS caught
    FROM player_game_rows AS pgr
    LEFT JOIN event_counts AS ec
      ON ec.lobby_id = pgr.lobby_id
     AND ec.player_row_id = pgr.player_row_id
    GROUP BY pgr.user_id
  ),
  ranked AS (
    SELECT
      row_number() OVER (
        ORDER BY
          CASE p_metric
            WHEN 'allround' THEN ut.wins * 3 + ut.catches
            WHEN 'games' THEN ut.games
            WHEN 'wins' THEN ut.wins
            WHEN 'catches' THEN ut.catches
            WHEN 'caught' THEN ut.caught
          END DESC,
          ut.wins DESC,
          ut.catches DESC,
          ut.games DESC,
          pg_catalog.lower(pr.username),
          pr.id
      ) AS place,
      pr.username,
      pr.display_name,
      ut.games,
      ut.wins,
      ut.catches,
      ut.caught,
      ut.wins * 3 + ut.catches AS allround_score
    FROM user_totals AS ut
    JOIN public.profiles AS pr ON pr.id = ut.user_id
  )
  SELECT
    ranked.place,
    ranked.username,
    ranked.display_name,
    ranked.games,
    ranked.wins,
    ranked.catches,
    ranked.caught,
    ranked.allround_score,
    'unverified_approximate'::text
  FROM ranked
  ORDER BY ranked.place
  LIMIT v_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_public_leaderboard(text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_leaderboard(text, integer)
  TO anon, authenticated;

COMMENT ON FUNCTION public.get_public_leaderboard(text, integer) IS
  'Returns a bounded public leaderboard from legacy client-written game rows. Values are approximate/unverified until authoritative server-side result recording is deployed.';
