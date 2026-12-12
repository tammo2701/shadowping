import { createClient } from '@supabase/supabase-js'

const supabaseUrl     = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Supabase-Zugangsdaten fehlen. .env Datei prüfen.')
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession:     true,   // Session in localStorage speichern
    autoRefreshToken:   true,   // Token automatisch erneuern
    detectSessionInUrl: true,   // Session aus URL lesen (OAuth-Flows)
    // PKCE statt implicit: Der Code wird im WebView (App) getauscht, Tokens
    // liegen nie in der URL (Fragment) – sonst würde OAuth aus der App
    // auf der Website einloggen statt in der App.
    flowType:           'pkce',
    storageKey:         'shadowping-auth', // eigener Key verhindert Konflikte
  },
})
