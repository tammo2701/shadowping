-- Read-only preflight for the ShadowPing profile identity migration.
-- Save the friends count/status result before applying the migration.

-- 1) Actual profiles and friends columns, types, defaults and nullability.
SELECT
  table_name,
  ordinal_position,
  column_name,
  data_type,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('profiles', 'friends')
ORDER BY table_name, ordinal_position;

-- Existing profile indexes, including any username lookup index.
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'profiles'
ORDER BY indexname;

SELECT conname, contype, pg_get_constraintdef(oid) AS definition, convalidated
FROM pg_constraint
WHERE conrelid = 'public.profiles'::regclass
ORDER BY conname;

-- 2) Triggers on auth.users and the exact function definitions they call.
SELECT
  t.tgname AS trigger_name,
  pg_get_triggerdef(t.oid, true) AS trigger_definition,
  n.nspname AS function_schema,
  p.proname AS function_name,
  pg_get_functiondef(p.oid) AS function_definition
FROM pg_trigger AS t
JOIN pg_class AS c ON c.oid = t.tgrelid
JOIN pg_namespace AS cn ON cn.oid = c.relnamespace
JOIN pg_proc AS p ON p.oid = t.tgfoid
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE cn.nspname = 'auth'
  AND c.relname = 'users'
  AND NOT t.tgisinternal
ORDER BY t.tgname;

-- 3) Existing RLS state and policies. This migration preserves current policies.
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  p.polname AS policy_name,
  p.polcmd AS command,
  p.polpermissive AS permissive,
  pg_get_expr(p.polqual, p.polrelid) AS using_expression,
  pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression,
  ARRAY(SELECT rolname FROM pg_roles WHERE oid = ANY (p.polroles)) AS roles
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
LEFT JOIN pg_policy AS p ON p.polrelid = c.oid
WHERE n.nspname = 'public'
  AND c.relname IN ('profiles', 'friends')
ORDER BY c.relname, p.polname;

-- 4) Existing table and column privileges for the potentially sensitive email.
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'profiles'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY grantee, privilege_type;

SELECT grantee, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name = 'profiles'
  AND column_name = 'email'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY grantee, privilege_type;

-- 5) Handle cleanup preview. This returns counts only, not profile data.
WITH normalized AS (
  SELECT
    id,
    username,
    row_number() OVER (PARTITION BY lower(btrim(username)) ORDER BY id) AS duplicate_number
  FROM public.profiles
), marked AS (
  SELECT *,
    CASE
      WHEN username IS NULL OR username !~ '^[A-Za-z0-9_]{3,20}$' THEN 'invalid_or_missing'
      WHEN duplicate_number > 1 THEN 'case_insensitive_duplicate'
      ELSE NULL
    END AS repair_reason
  FROM normalized
)
SELECT repair_reason, count(*) AS affected_profiles
FROM marked
WHERE repair_reason IS NOT NULL
GROUP BY repair_reason
ORDER BY repair_reason;

-- 6) Friends baseline: save this exact total/status distribution before migration.
SELECT
  count(*) AS total_rows,
  coalesce(
    jsonb_object_agg(coalesce(status, '<NULL>'), status_count),
    '{}'::jsonb
  ) AS rows_by_status
FROM (
  SELECT status, count(*) AS status_count
  FROM public.friends
  GROUP BY status
) AS counts;

-- UUID columns cannot contain legacy display names. If either type is not uuid,
-- report that separately and do not guess a name-to-user mapping.
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'friends'
  AND column_name IN ('id', 'user_id', 'friend_id', 'status')
ORDER BY ordinal_position;
