-- ShadowPing profile identity migration.
-- Profiles keep their UUIDs; friends rows are snapshotted and never modified.
-- Apply only after reviewing supabase/preflight/profile_identity_preflight.sql.

BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

DO $preflight$
DECLARE
  v_missing text;
  v_required text;
  v_friend_types text;
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Expected public.profiles; inspect the live schema before applying this migration.';
  END IF;
  IF to_regclass('public.friends') IS NULL THEN
    RAISE EXCEPTION 'Expected public.friends; this migration requires a friends-row preservation check.';
  END IF;

  SELECT string_agg(required_column, ', ')
  INTO v_missing
  FROM unnest(ARRAY['id', 'username']) AS required_column
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'profiles'
      AND column_name = required_column
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'public.profiles is missing required column(s): %', v_missing;
  END IF;

  SELECT string_agg(required_column, ', ')
  INTO v_missing
  FROM unnest(ARRAY['id', 'user_id', 'friend_id', 'status']) AS required_column
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'friends'
      AND column_name = required_column
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'public.friends is missing expected column(s): %', v_missing;
  END IF;

  SELECT string_agg(column_name || '=' || data_type, ', ' ORDER BY column_name)
  INTO v_friend_types
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'friends'
    AND column_name IN ('id', 'user_id', 'friend_id')
    AND data_type <> 'uuid';
  IF v_friend_types IS NOT NULL THEN
    RAISE EXCEPTION 'Friends identity columns are not UUIDs (%). No automatic name-based remapping was attempted.', v_friend_types;
  END IF;

  -- A separate trigger below can insert the fallback profile only if the
  -- existing Auth trigger did not create one. Fail early on unknown required
  -- profile fields rather than silently invent values for them.
  SELECT string_agg(a.attname, ', ' ORDER BY a.attname)
  INTO v_required
  FROM pg_attribute AS a
  LEFT JOIN pg_attrdef AS d
    ON d.adrelid = a.attrelid
   AND d.adnum = a.attnum
  WHERE a.attrelid = 'public.profiles'::regclass
    AND a.attnum > 0
    AND NOT a.attisdropped
    AND a.attnotnull
    AND d.adbin IS NULL
    AND a.attgenerated = ''
    AND a.attidentity = ''
    AND a.attname NOT IN ('id', 'username', 'display_name', 'email', 'last_seen', 'created_at', 'updated_at');
  IF v_required IS NOT NULL THEN
    RAISE EXCEPTION 'public.profiles has unsupported required column(s) with no default: %. Extend the trigger before applying.', v_required;
  END IF;
END;
$preflight$;

CREATE TABLE IF NOT EXISTS private.profile_username_repair_audit (
  migration_key text NOT NULL,
  profile_id uuid NOT NULL,
  old_username text,
  new_username text,
  repair_reason text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (migration_key, profile_id)
);
REVOKE ALL ON TABLE private.profile_username_repair_audit FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.profile_identity_friend_snapshot (
  migration_key text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('before', 'after')),
  row_count bigint NOT NULL,
  status_counts jsonb NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (migration_key, stage)
);
REVOKE ALL ON TABLE private.profile_identity_friend_snapshot FROM PUBLIC, anon, authenticated;

DO $friend_snapshot_before$
DECLARE
  v_count bigint;
  v_statuses jsonb;
BEGIN
  SELECT count(*) INTO v_count FROM public.friends;
  SELECT coalesce(jsonb_object_agg(status_key, status_count), '{}'::jsonb)
  INTO v_statuses
  FROM (
    SELECT coalesce(status, '<NULL>') AS status_key, count(*) AS status_count
    FROM public.friends
    GROUP BY coalesce(status, '<NULL>')
  ) AS counts;

  INSERT INTO private.profile_identity_friend_snapshot
    (migration_key, stage, row_count, status_counts)
  VALUES
    ('profile_identity_and_username_login', 'before', v_count, v_statuses)
  ON CONFLICT (migration_key, stage) DO UPDATE
    SET row_count = EXCLUDED.row_count,
        status_counts = EXCLUDED.status_counts,
        captured_at = now();
END;
$friend_snapshot_before$;

-- Capture every friends row in a temporary table so the migration can compare
-- UUIDs, statuses, timestamps and request IDs exactly after its profile-only
-- edits. The copy disappears when this migration transaction commits.
CREATE TEMP TABLE _shadowping_friends_before
ON COMMIT DROP AS
SELECT * FROM public.friends;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS display_name text;

-- Preserve the old visible name before changing any invalid/duplicate handles.
UPDATE public.profiles AS p
SET display_name = coalesce(
  nullif(btrim(p.display_name), ''),
  nullif(btrim(p.username), ''),
  (
    SELECT nullif(split_part(u.email, '@', 1), '')
    FROM auth.users AS u
    WHERE u.id = p.id
  ),
  'Spieler'
)
WHERE p.display_name IS NULL OR btrim(p.display_name) = '';

CREATE TEMP TABLE _shadowping_profile_username_repairs
ON COMMIT DROP AS
WITH ranked AS (
  SELECT
    id,
    username,
    row_number() OVER (PARTITION BY lower(btrim(username)) ORDER BY id) AS duplicate_number
  FROM public.profiles
)
SELECT
  id,
  username AS old_username,
  CASE
    WHEN username IS NULL OR username !~ '^[A-Za-z0-9_]{3,20}$' THEN 'invalid_or_missing'
    ELSE 'case_insensitive_duplicate'
  END AS repair_reason
FROM ranked
WHERE username IS NULL
   OR username !~ '^[A-Za-z0-9_]{3,20}$'
   OR duplicate_number > 1;

DO $repair_handles$
DECLARE
  r record;
  v_suffix integer;
  v_candidate text;
BEGIN
  FOR r IN
    SELECT id, old_username, repair_reason
    FROM _shadowping_profile_username_repairs
    ORDER BY id
  LOOP
    v_suffix := 0;
    LOOP
      v_candidate := 'u_' || substr(md5(r.id::text), 1, 14) || lpad(to_hex(v_suffix), 4, '0');
      EXIT WHEN NOT EXISTS (
        SELECT 1
        FROM public.profiles AS p
        WHERE p.id <> r.id
          AND lower(p.username) = lower(v_candidate)
      );
      v_suffix := v_suffix + 1;
      IF v_suffix > 65535 THEN
        RAISE EXCEPTION 'Could not generate a unique fallback username for profile %', r.id;
      END IF;
    END LOOP;

    INSERT INTO private.profile_username_repair_audit
      (migration_key, profile_id, old_username, new_username, repair_reason)
    VALUES
      ('profile_identity_and_username_login', r.id, r.old_username, v_candidate, r.repair_reason)
    ON CONFLICT (migration_key, profile_id) DO NOTHING;

    UPDATE public.profiles
    SET username = v_candidate
    WHERE id = r.id;

    UPDATE private.profile_username_repair_audit
    SET new_username = v_candidate
    WHERE migration_key = 'profile_identity_and_username_login'
      AND profile_id = r.id;
  END LOOP;

  -- Store handles canonically. display_name already contains the old casing
  -- and spelling where it had to be backfilled.
  INSERT INTO private.profile_username_repair_audit
    (migration_key, profile_id, old_username, new_username, repair_reason)
  SELECT
    'profile_identity_and_username_login',
    p.id,
    p.username,
    pg_catalog.lower(pg_catalog.btrim(p.username)),
    'canonicalized_case'
  FROM public.profiles AS p
  WHERE p.username ~ '^[A-Za-z0-9_]{3,20}$'
    AND p.username <> pg_catalog.lower(pg_catalog.btrim(p.username))
  ON CONFLICT (migration_key, profile_id) DO NOTHING;

  UPDATE public.profiles
  SET username = pg_catalog.lower(pg_catalog.btrim(username));
END;
$repair_handles$;

ALTER TABLE public.profiles
  ALTER COLUMN username SET NOT NULL;

DO $username_check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND conname = 'shadowping_profiles_username_format_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT shadowping_profiles_username_format_check
      CHECK (username ~ '^[A-Za-z0-9_]{3,20}$') NOT VALID;
  END IF;
END;
$username_check$;
ALTER TABLE public.profiles VALIDATE CONSTRAINT shadowping_profiles_username_format_check;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_unique
  ON public.profiles (lower(username));

-- Username login performs exact lookups against the canonical lowercase
-- handle. Avoid a duplicate index when a simple username index already exists.
DO $username_lookup_index$
DECLARE
  v_username_attnum smallint;
BEGIN
  SELECT attnum INTO v_username_attnum
  FROM pg_attribute
  WHERE attrelid = 'public.profiles'::regclass
    AND attname = 'username'
    AND NOT attisdropped;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index AS i
    WHERE i.indrelid = 'public.profiles'::regclass
      AND i.indnkeyatts = 1
      AND i.indkey[0] = v_username_attnum
      AND i.indexprs IS NULL
      AND i.indpred IS NULL
  ) THEN
    CREATE INDEX profiles_username_lookup_idx ON public.profiles (username);
  END IF;
END;
$username_lookup_index$;

CREATE OR REPLACE FUNCTION public.shadowping_normalize_profile_username()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $normalize_profile_username$
BEGIN
  NEW.username := pg_catalog.lower(pg_catalog.btrim(NEW.username));
  IF NEW.username !~ '^[a-z0-9_]{3,20}$' THEN
    RAISE EXCEPTION 'Username must contain 3 to 20 letters, digits or underscores.';
  END IF;
  RETURN NEW;
END;
$normalize_profile_username$;
REVOKE ALL ON FUNCTION public.shadowping_normalize_profile_username() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS shadowping_normalize_profile_username ON public.profiles;
CREATE TRIGGER shadowping_normalize_profile_username
  BEFORE INSERT OR UPDATE OF username ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.shadowping_normalize_profile_username();

-- Profile identity is visible to signed-in users for friend search. Email is
-- deliberately excluded from column grants; RLS alone cannot hide a column.
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles FROM PUBLIC, anon, authenticated;

-- Revoke old per-column grants too; table-level REVOKE does not remove them.
DO $revoke_profile_column_privileges$
DECLARE
  v_column record;
BEGIN
  FOR v_column IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles'
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE SELECT (%1$I) ON TABLE public.profiles FROM PUBLIC, anon, authenticated',
      v_column.column_name
    );
    EXECUTE pg_catalog.format(
      'REVOKE INSERT (%1$I) ON TABLE public.profiles FROM PUBLIC, anon, authenticated',
      v_column.column_name
    );
    EXECUTE pg_catalog.format(
      'REVOKE UPDATE (%1$I) ON TABLE public.profiles FROM PUBLIC, anon, authenticated',
      v_column.column_name
    );
  END LOOP;
END;
$revoke_profile_column_privileges$;

GRANT SELECT (id, username, display_name) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (username, display_name) ON TABLE public.profiles TO authenticated;

DO $profile_column_grants$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'last_seen'
  ) THEN
    EXECUTE 'GRANT SELECT (last_seen) ON TABLE public.profiles TO authenticated';
    EXECUTE 'GRANT UPDATE (last_seen) ON TABLE public.profiles TO authenticated';
  END IF;
END;
$profile_column_grants$;

DO $profile_policies$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname = 'shadowping_profiles_read_identity_authenticated'
  ) THEN
    CREATE POLICY shadowping_profiles_read_identity_authenticated
      ON public.profiles FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname = 'shadowping_profiles_update_own'
  ) THEN
    CREATE POLICY shadowping_profiles_update_own
      ON public.profiles FOR UPDATE TO authenticated
      USING ((SELECT auth.uid()) = id)
      WITH CHECK ((SELECT auth.uid()) = id);
  END IF;
END;
$profile_policies$;

CREATE OR REPLACE FUNCTION public.shadowping_prepare_profile_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $prepare_profile_identity$
DECLARE
  v_meta jsonb;
  v_username text;
  v_display_name text;
  v_suffix integer;
BEGIN
  v_meta := CASE
    WHEN pg_catalog.jsonb_typeof(NEW.raw_user_meta_data) = 'object'
      THEN coalesce(NEW.raw_user_meta_data, '{}'::jsonb)
    ELSE '{}'::jsonb
  END;

  v_username := pg_catalog.lower(nullif(pg_catalog.btrim(v_meta ->> 'username'), ''));
  IF v_username IS NULL OR v_username !~ '^[A-Za-z0-9_]{3,20}$' THEN
    v_suffix := 0;
    LOOP
      v_username := 'u_' || pg_catalog.substr(pg_catalog.md5(NEW.id::text), 1, 14)
        || pg_catalog.lpad(pg_catalog.to_hex(v_suffix), 4, '0');
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.profiles AS p
        WHERE p.id <> NEW.id AND pg_catalog.lower(p.username) = pg_catalog.lower(v_username)
      );
      v_suffix := v_suffix + 1;
      IF v_suffix > 65535 THEN
        RAISE EXCEPTION 'Unable to generate a profile handle';
      END IF;
    END LOOP;
  END IF;

  v_display_name := coalesce(
    nullif(pg_catalog.btrim(v_meta ->> 'display_name'), ''),
    nullif(pg_catalog.btrim(v_meta ->> 'name'), ''),
    nullif(pg_catalog.btrim(v_meta ->> 'full_name'), ''),
    nullif(pg_catalog.btrim(v_meta ->> 'preferred_username'), ''),
    nullif(pg_catalog.btrim(v_meta ->> 'username'), ''),
    nullif(pg_catalog.split_part(NEW.email, '@', 1), ''),
    v_username,
    'Spieler'
  );

  NEW.raw_user_meta_data := v_meta || pg_catalog.jsonb_build_object(
    'username', v_username,
    'display_name', pg_catalog.left(v_display_name, 80)
  );
  RETURN NEW;
END;
$prepare_profile_identity$;

CREATE OR REPLACE FUNCTION public.shadowping_sync_profile_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $sync_profile_identity$
DECLARE
  v_meta jsonb := coalesce(NEW.raw_user_meta_data, '{}'::jsonb);
  v_username text := pg_catalog.lower(nullif(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'username'), ''));
  v_display_name text := nullif(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'display_name'), '');
  v_username_changed boolean;
  v_display_name_changed boolean;
  v_columns text := 'id, username, display_name';
  v_values text := '$1, $2, $3';
BEGIN
  IF v_username IS NULL OR v_username !~ '^[A-Za-z0-9_]{3,20}$' THEN
    RAISE EXCEPTION 'Auth metadata was not normalized before profile synchronization';
  END IF;
  IF v_display_name IS NULL THEN
    v_display_name := v_username;
  END IF;

  IF TG_OP = 'INSERT' THEN
    UPDATE public.profiles
    SET username = v_username,
        display_name = pg_catalog.left(v_display_name, 80)
    WHERE id = NEW.id;

    IF NOT FOUND THEN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'email'
      ) THEN
        v_columns := v_columns || ', email';
        v_values := v_values || ', $4';
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'last_seen'
      ) THEN
        v_columns := v_columns || ', last_seen';
        v_values := v_values || ', pg_catalog.now()';
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'created_at'
      ) AND NOT EXISTS (
        SELECT 1 FROM pg_attribute AS a
        LEFT JOIN pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'public.profiles'::regclass
          AND a.attname = 'created_at'
          AND d.adbin IS NOT NULL
      ) THEN
        v_columns := v_columns || ', created_at';
        v_values := v_values || ', pg_catalog.now()';
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'updated_at'
      ) AND NOT EXISTS (
        SELECT 1 FROM pg_attribute AS a
        LEFT JOIN pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'public.profiles'::regclass
          AND a.attname = 'updated_at'
          AND d.adbin IS NOT NULL
      ) THEN
        v_columns := v_columns || ', updated_at';
        v_values := v_values || ', pg_catalog.now()';
      END IF;

      IF v_values LIKE '%$4%' THEN
        EXECUTE pg_catalog.format(
          'INSERT INTO public.profiles (%s) VALUES (%s)', v_columns, v_values
        ) USING NEW.id, v_username, pg_catalog.left(v_display_name, 80), NEW.email;
      ELSE
        EXECUTE pg_catalog.format(
          'INSERT INTO public.profiles (%s) VALUES (%s)', v_columns, v_values
        ) USING NEW.id, v_username, pg_catalog.left(v_display_name, 80);
      END IF;
    END IF;
  ELSE
    v_username_changed := (NEW.raw_user_meta_data ->> 'username')
      IS DISTINCT FROM (OLD.raw_user_meta_data ->> 'username');
    v_display_name_changed := (NEW.raw_user_meta_data ->> 'display_name')
      IS DISTINCT FROM (OLD.raw_user_meta_data ->> 'display_name');

    IF v_username_changed OR v_display_name_changed THEN
      UPDATE public.profiles
      SET username = CASE WHEN v_username_changed THEN v_username ELSE username END,
          display_name = CASE WHEN v_display_name_changed
            THEN pg_catalog.left(v_display_name, 80) ELSE display_name END
      WHERE id = NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$sync_profile_identity$;

REVOKE ALL ON FUNCTION public.shadowping_prepare_profile_identity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shadowping_sync_profile_identity() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS shadowping_prepare_profile_identity ON auth.users;
CREATE TRIGGER shadowping_prepare_profile_identity
  BEFORE INSERT OR UPDATE OF raw_user_meta_data ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.shadowping_prepare_profile_identity();

DROP TRIGGER IF EXISTS zz_shadowping_sync_profile_identity ON auth.users;
CREATE TRIGGER zz_shadowping_sync_profile_identity
  AFTER INSERT OR UPDATE OF raw_user_meta_data ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.shadowping_sync_profile_identity();

-- Private, atomic fixed-window rate limiter. The Edge Function sends only
-- HMAC-SHA256 bucket identifiers; raw usernames and IP addresses are not stored.
CREATE TABLE IF NOT EXISTS private.username_login_rate_buckets (
  bucket_hash text PRIMARY KEY CHECK (bucket_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz NOT NULL,
  attempt_count integer NOT NULL,
  blocked_until timestamptz,
  last_attempt_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS username_login_rate_buckets_last_attempt_idx
  ON private.username_login_rate_buckets (last_attempt_at);
REVOKE ALL ON TABLE private.username_login_rate_buckets FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_username_login_rate_limit(
  p_bucket_hashes text[],
  p_max_attempts integer[],
  p_window_seconds integer DEFAULT 900
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $consume_username_login_rate_limit$
DECLARE
  v_index integer;
  v_attempt_count integer;
  v_blocked_until timestamptz;
  v_allowed boolean := true;
BEGIN
  IF pg_catalog.cardinality(p_bucket_hashes) <> 2
     OR pg_catalog.cardinality(p_max_attempts) <> 2
     OR p_window_seconds < 300
     OR p_window_seconds > 3600
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(p_bucket_hashes) AS hashes(bucket_hash)
       WHERE bucket_hash !~ '^[0-9a-f]{64}$'
     )
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(p_max_attempts) AS limits(max_attempts)
       WHERE max_attempts < 1 OR max_attempts > 100
     ) THEN
    RAISE EXCEPTION 'Invalid rate-limit request';
  END IF;

  FOR v_index IN 1..2 LOOP
    INSERT INTO private.username_login_rate_buckets AS current_bucket
      (bucket_hash, window_started_at, attempt_count, blocked_until, last_attempt_at)
    VALUES
      (p_bucket_hashes[v_index], pg_catalog.now(), 1, NULL, pg_catalog.now())
    ON CONFLICT (bucket_hash) DO UPDATE SET
      window_started_at = CASE
        WHEN current_bucket.window_started_at <= pg_catalog.now() - pg_catalog.make_interval(secs => p_window_seconds)
          THEN pg_catalog.now()
        ELSE current_bucket.window_started_at
      END,
      attempt_count = CASE
        WHEN current_bucket.window_started_at <= pg_catalog.now() - pg_catalog.make_interval(secs => p_window_seconds)
          THEN 1
        ELSE current_bucket.attempt_count + 1
      END,
      blocked_until = CASE
        WHEN current_bucket.window_started_at <= pg_catalog.now() - pg_catalog.make_interval(secs => p_window_seconds)
          THEN NULL
        WHEN current_bucket.blocked_until > pg_catalog.now()
          THEN current_bucket.blocked_until
        WHEN current_bucket.attempt_count + 1 > p_max_attempts[v_index]
          THEN pg_catalog.now() + pg_catalog.make_interval(secs => p_window_seconds)
        ELSE NULL
      END,
      last_attempt_at = pg_catalog.now()
    RETURNING attempt_count, blocked_until
      INTO v_attempt_count, v_blocked_until;

    IF v_attempt_count > p_max_attempts[v_index]
       OR (v_blocked_until IS NOT NULL AND v_blocked_until > pg_catalog.now()) THEN
      v_allowed := false;
    END IF;
  END LOOP;

  -- Opportunistic cleanup keeps the private limiter table bounded without
  -- scanning it on every login attempt.
  IF pg_catalog.random() < 0.002 THEN
    DELETE FROM private.username_login_rate_buckets
    WHERE last_attempt_at < pg_catalog.now() - interval '48 hours';
  END IF;

  RETURN v_allowed;
END;
$consume_username_login_rate_limit$;

REVOKE ALL ON FUNCTION public.consume_username_login_rate_limit(text[], integer[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_username_login_rate_limit(text[], integer[], integer)
  TO service_role;

DO $friend_snapshot_after$
DECLARE
  v_count bigint;
  v_statuses jsonb;
  v_before_count bigint;
  v_before_statuses jsonb;
BEGIN
  SELECT count(*) INTO v_count FROM public.friends;
  SELECT coalesce(jsonb_object_agg(status_key, status_count), '{}'::jsonb)
  INTO v_statuses
  FROM (
    SELECT coalesce(status, '<NULL>') AS status_key, count(*) AS status_count
    FROM public.friends
    GROUP BY coalesce(status, '<NULL>')
  ) AS counts;

  SELECT row_count, status_counts
  INTO v_before_count, v_before_statuses
  FROM private.profile_identity_friend_snapshot
  WHERE migration_key = 'profile_identity_and_username_login'
    AND stage = 'before';

  IF v_count IS DISTINCT FROM v_before_count
     OR v_statuses IS DISTINCT FROM v_before_statuses THEN
    RAISE EXCEPTION 'Friends rows/statuses changed during profile migration; rolling back.';
  END IF;

  IF EXISTS (
    SELECT * FROM _shadowping_friends_before
    EXCEPT
    SELECT * FROM public.friends
  ) OR EXISTS (
    SELECT * FROM public.friends
    EXCEPT
    SELECT * FROM _shadowping_friends_before
  ) THEN
    RAISE EXCEPTION 'A friends row, UUID or status changed during profile migration; rolling back.';
  END IF;

  INSERT INTO private.profile_identity_friend_snapshot
    (migration_key, stage, row_count, status_counts)
  VALUES
    ('profile_identity_and_username_login', 'after', v_count, v_statuses)
  ON CONFLICT (migration_key, stage) DO UPDATE
    SET row_count = EXCLUDED.row_count,
        status_counts = EXCLUDED.status_counts,
        captured_at = now();
END;
$friend_snapshot_after$;

COMMIT;
