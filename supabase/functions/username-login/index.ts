import { createClient } from "@supabase/supabase-js";

const INVALID_LOGIN = "Benutzername oder Passwort ist falsch.";
const JSON_HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store" };

function jsonResponse(body: Record<string, unknown>, status: number, origin?: string | null) {
  const headers = new Headers(JSON_HEADERS);
  headers.set("Vary", "Origin");
  if (origin) headers.set("Access-Control-Allow-Origin", origin);
  return new Response(JSON.stringify(body), { status, headers });
}

function allowedOrigins(): Set<string> {
  return new Set(
    (Deno.env.get("SHADOWPING_ALLOWED_ORIGINS") ?? "")
      .split(",")
      .map((value) => value.trim().replace(/\/$/, ""))
      .filter(Boolean),
  );
}

function normalizeUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const username = value.trim().replace(/^@/, "").toLowerCase();
  return username.length <= 20 && /^[a-z0-9_]{3,20}$/.test(username) ? username : null;
}

function ipAddress(req: Request): string {
  // Supabase's gateway supplies these proxy headers. The value is HMACed before
  // it is sent to Postgres and is never stored or logged in clear text.
  const edgeAddress = req.headers.get("cf-connecting-ip")?.trim();
  const forwarded = req.headers.get("x-forwarded-for")?.split(",").map((part) => part.trim()).filter(Boolean).at(-1);
  return edgeAddress || forwarded || "unknown";
}

async function bucketHash(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createClients() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SHADOWPING_SERVICE_ROLE_KEY");
  const publicKey = Deno.env.get("SHADOWPING_PUBLIC_KEY");
  if (!url || !serviceRoleKey || !publicKey) throw new Error("Missing function configuration");

  const authOptions = {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  };
  return {
    admin: createClient(url, serviceRoleKey, authOptions),
    auth: createClient(url, publicKey, authOptions),
  };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const origins = allowedOrigins();

  if (origin && !origins.has(origin.replace(/\/$/, ""))) {
    return new Response(null, { status: 403, headers: { "Vary": "Origin" } });
  }

  if (req.method === "OPTIONS") {
    const headers = new Headers({
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    });
    if (origin) headers.set("Access-Control-Allow-Origin", origin);
    return new Response(null, { status: 204, headers });
  }
  if (req.method !== "POST") return jsonResponse({ error: INVALID_LOGIN }, 405, origin);
  if (origins.size === 0) {
    console.error("[username-login] Allowed origins are not configured");
    return jsonResponse({ error: "Anmeldung ist vorübergehend nicht verfügbar." }, 503, origin);
  }

  let body: unknown;
  try {
    const rawBody = await req.text();
    if (rawBody.length > 4096) return jsonResponse({ error: INVALID_LOGIN }, 401, origin);
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: INVALID_LOGIN }, 401, origin);
  }

  const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const username = normalizeUsername(record.username);
  const password = typeof record.password === "string" ? record.password : "";
  const passwordLengthValid = password.length <= 1024;
  const suppliedUsername = typeof record.username === "string"
    ? record.username.trim().replace(/^@/, "").toLowerCase().slice(0, 128)
    : "invalid";

  try {
    const rateSecret = Deno.env.get("SHADOWPING_RATE_LIMIT_SECRET");
    if (!rateSecret || rateSecret.length < 32) throw new Error("Missing rate limit configuration");

    const ipHash = await bucketHash(rateSecret, `ip:${ipAddress(req)}`);
    const usernameHash = await bucketHash(rateSecret, `username:${suppliedUsername}`);
    const { admin, auth } = createClients();

    const { data: allowed, error: rateError } = await admin.rpc("consume_username_login_rate_limit", {
      p_bucket_hashes: [ipHash, usernameHash],
      p_max_attempts: [30, 10],
      p_window_seconds: 900,
    });
    if (rateError) {
      console.error("[username-login] Rate-limit check failed");
      return jsonResponse({ error: "Anmeldung ist vorübergehend nicht verfügbar." }, 503, origin);
    }
    if (allowed !== true) return jsonResponse({ error: INVALID_LOGIN }, 429, origin);

    const dummyAuthUserId = "00000000-0000-0000-0000-000000000000";
    let authUserId = dummyAuthUserId;
    let profileFound = false;
    if (username && passwordLengthValid) {
      const { data: profile, error: profileError } = await admin
        .from("profiles")
        .select("id")
        .eq("username", username)
        .maybeSingle();

      if (profileError) throw new Error("Profile lookup failed");
      if (profile?.id) {
        authUserId = profile.id;
        profileFound = true;
      }
    }

    // Make the same Auth Admin lookup even for unknown/malformed handles to
    // reduce timing differences that could reveal whether a handle exists.
    const { data: authUser } = await admin.auth.admin.getUserById(authUserId);
    const email = profileFound ? authUser?.user?.email ?? null : null;

    // Run a password sign-in on every attempt. Missing handles use a synthetic
    // address, so the response never tells the caller whether a handle exists.
    const signInEmail = email ?? `unknown-${usernameHash}@invalid.shadowping`;
    const { data: session, error: signInError } = await auth.auth.signInWithPassword({
      email: signInEmail,
      password: password.slice(0, 1024),
    });

    if (!email || signInError || !session.session?.access_token || !session.session?.refresh_token) {
      return jsonResponse({ error: INVALID_LOGIN }, 401, origin);
    }

    return jsonResponse({
      access_token: session.session.access_token,
      refresh_token: session.session.refresh_token,
    }, 200, origin);
  } catch {
    console.error("[username-login] Login request failed");
    return jsonResponse({ error: "Anmeldung ist vorübergehend nicht verfügbar." }, 503, origin);
  }
});
