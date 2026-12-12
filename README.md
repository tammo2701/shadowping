# ShadowPing Web

ShadowPing is a GPS-based multiplayer chase game. Players create private lobbies, invite friends, and play as hunters or runners in a browser, PWA, or native app wrapper.

## Production

- Web app: <https://shadowping.twils.de>
- Privacy notice: <https://shadowping.twils.de/datenschutz>
- Support and account deletion: <gps.shadowping@gmail.com>

## Stack

- React 18 and Vite 6
- Supabase Auth, Postgres, Realtime, and Edge Functions
- MapLibre GL
- Tailwind CSS
- Cloudflare Workers with static assets and WebSocket handling

## Local development

Requirements: Node.js 20 or newer.

```bash
npm install
npm run dev
```

Create a local `.env` file based on `.env.example`:

```dotenv
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-publishable-or-anon-key
```

Do not replace `VITE_SUPABASE_URL` with the ShadowPing website domain. It must remain the Supabase project endpoint.

## Supabase Auth URLs

In Supabase Dashboard, open **Authentication → Sign In / Providers → URL Configuration** (or **Authentication → URL Configuration**, depending on the dashboard version).

Set:

- Site URL: `https://shadowping.twils.de`
- Web redirect: `https://shadowping.twils.de/auth`
- Native app redirect: `shadowping://auth-callback`
- Optional local development redirect: `http://localhost:5173/auth`

The OAuth provider callback shown by Supabase normally remains:

```text
https://your-project-ref.supabase.co/auth/v1/callback
```

Copy that Supabase callback into the relevant Google, Discord, GitHub, Twitch, X, Spotify, or Facebook provider settings. Do not replace it with the ShadowPing website URL.

## Build and deploy

```bash
npm run build
npx wrangler deploy
```

Production deployment requires a Cloudflare API token with permission to edit Workers Scripts. For a new terminal session:

```powershell
$env:CLOUDFLARE_API_TOKEN = "your-token"
npx wrangler deploy
```

The token can also be stored permanently as a user environment variable. Do not commit it or the Supabase service-role key.

## Repository contents

The repository contains application source and deployment configuration, including:

- `src/` — React application and Worker code
- `public/` — static PWA files
- `index.html` — Vite entry point and page metadata
- `wrangler.toml` — Cloudflare Workers configuration
- `.env.example` — required public client configuration

`node_modules/`, `dist/`, and `.env` files are excluded from git. Build output is uploaded by Wrangler and should not be committed.

## Data and security

The app sends account and gameplay data to Supabase. During active matches, GPS fixes are stored as current positions and location history for gameplay and results.

The browser build contains a Supabase publishable/anon key because it is a client-side application. That key is not an admin credential; database authorization must be enforced with Supabase Row Level Security policies. Never expose the service-role key in the web, iOS, or Android app.
