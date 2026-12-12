# ShadowPing profile identity rollout

The current checkout does not have permission to inspect or deploy the Supabase
project. Do not run the migration until the read-only preflight output has been
reviewed, especially the `auth.users` trigger definitions and `profiles` grants.

## 1. Inspect the live schema first

Run `supabase/preflight/profile_identity_preflight.sql` in the Supabase SQL
Editor. Save the `friends` total/status output. Confirm:

- `profiles.id` is the auth user UUID and `profiles.username` is the current
  handle/name field.
- Existing Auth triggers do not require extra `profiles` columns beyond the
  migration's supported fields (`id`, `username`, `display_name`, optional
  `email` and `last_seen`). The migration aborts if it detects another required
  column without a default.
- The friends identity columns are UUIDs. This migration never rewrites
  `public.friends`; UUIDs, row IDs, status values, and all existing requests are
  left unchanged.
- The trigger definitions and policies are the expected ones. The migration
  adds its own metadata/profile triggers and preserves other policies.

## 2. Apply the database migration

From the repository root, link the intended project and apply the migration:

```powershell
npx supabase@latest login
npx supabase@latest link --project-ref <PROJECT_REF>
npx supabase@latest db push
```

Review the CLI's proposed migration before confirming. The migration records
before/after friend row counts and status distributions in the non-exposed
`private.profile_identity_friend_snapshot` table and aborts if either changes.
Username repairs are recorded in
`private.profile_username_repair_audit` before/after each repair.

Afterward, run:

```sql
SELECT stage, row_count, status_counts, captured_at
FROM private.profile_identity_friend_snapshot
WHERE migration_key = 'profile_identity_and_username_login'
ORDER BY CASE stage WHEN 'before' THEN 0 ELSE 1 END;

SELECT repair_reason, count(*) AS repaired_profiles
FROM private.profile_username_repair_audit
WHERE migration_key = 'profile_identity_and_username_login'
GROUP BY repair_reason
ORDER BY repair_reason;

SELECT count(*) AS invalid_handles
FROM public.profiles
WHERE username !~ '^[A-Za-z0-9_]{3,20}$';

SELECT grantee, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name = 'profiles'
  AND column_name = 'email'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated');
```

## 3. Configure and deploy `username-login`

Set these Edge Function secrets in the Supabase Dashboard or with the CLI:

- `SHADOWPING_SERVICE_ROLE_KEY`: service-role key, server-side only.
- `SHADOWPING_PUBLIC_KEY`: publishable key (or legacy anon key) used only for
  `signInWithPassword`.
- `SHADOWPING_ALLOWED_ORIGINS`: comma-separated exact browser origins, for
  example `https://your-production-domain.example,http://localhost:5173`.
  Include the exact origin used by the Android/iOS WebView if applicable.
- `SHADOWPING_RATE_LIMIT_SECRET`: random secret of at least 32 characters.

`SUPABASE_URL` is provided by the Edge Function runtime. Never add the
service-role key to `.env`, frontend code, or any `VITE_` variable.

Set the values through **Project Settings → Edge Functions → Secrets** in the
Dashboard, or load them from a protected local secrets file using `supabase
secrets set --env-file ...`. Do not commit that file or put the service-role
value into source code.

```powershell
npx supabase@latest functions deploy username-login `
  --project-ref <PROJECT_REF> --no-verify-jwt
```

JWT verification must be disabled for this one function because callers are not
signed in yet. The function authenticates passwords through Supabase Auth,
uses the service key only for the internal profile lookup and rate-limit RPC,
and returns only access/refresh tokens. It applies atomic per-IP and per-handle
limits (30 and 10 attempts per 15 minutes) using HMACed identifiers. Supabase
Auth's own sign-in protections remain active as an additional layer.

The rate-limit function lives in `public` because the Edge Function calls it
through PostgREST. Its SQL grants `EXECUTE` only to `service_role`; it returns
only a boolean and no account data. Keep `public` in the project's exposed Data
API schemas, or the RPC call will fail closed with a temporary-unavailable
response. The public schema is exposed by default, but projects can change this
in Data API settings.

## 4. Check privacy and friend preservation

The migration grants signed-in clients SELECT access only to `id`, `username`,
`display_name`, and optional `last_seen`; it revokes client SELECT on other
profile columns, including `email`. It does not grant profile access to `anon`.
The function itself never returns an email address or distinguishes unknown
handles from incorrect passwords.

Compare the `before` and `after` rows in
`private.profile_identity_friend_snapshot`. The migration does not issue any
INSERT, UPDATE, or DELETE against `public.friends`; accepted contacts and
incoming/outgoing pending requests stay attached to the same UUIDs.
