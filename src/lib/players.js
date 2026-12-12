import { supabase } from './supabase'

// Online-Status zeitbasiert statt über das (verlässlich wackelige) is_online-
// Boolean. Gleicher Signalgeber wie die Freundesliste: profiles.last_seen wird
// global (App.jsx) alle 30s aktualisiert und gilt 90s als "online". Das ist
// robust gegen hängengebliebene is_online=true (App-Crash) und zu späte
// Herzschläge beim Seitenaufruf.
export const ONLINE_MS = 90000

// Stabile Team-Farbe aus der team_id – gleiche Team-ID ergibt auf allen
// Geräten dieselbe Farbe, damit mehrere Teams unterscheidbar sind.
const TEAM_COLORS = ['#E53935', '#1E88E5', '#43A047', '#FB8C00', '#8E24AA', '#00ACC1']
export function teamColor(teamId) {
  if (!teamId) return null
  let h = 0
  for (let i = 0; i < teamId.length; i++) h = (h * 31 + teamId.charCodeAt(i)) >>> 0
  return TEAM_COLORS[h % TEAM_COLORS.length]
}

export function isOnline(p) {
  if (p?.last_seen) return Date.now() - new Date(p.last_seen).getTime() < ONLINE_MS
  // Fallback, falls das Profil noch kein last_seen hat.
  return p?.is_online === true
}

// lobby_players laden und profiles.last_seen einblenden.
export async function loadLobbyPlayers(lobbyId) {
  const res = await supabase
    .from('lobby_players').select('*, profiles(last_seen)').eq('lobby_id', lobbyId).order('joined_at')
  if (res.data) {
    return res.data.map(p => ({ ...p, last_seen: p.profiles?.last_seen || null }))
  }
  // Fallback (z.B. fehlender FK): last_seen separat nachladen.
  const r2 = await supabase.from('lobby_players').select('*').eq('lobby_id', lobbyId).order('joined_at')
  if (!r2.data) return null
  const uids = [...new Set(r2.data.map(p => p.user_id))]
  const { data: profs } = await supabase.from('profiles').select('id, last_seen').in('id', uids)
  const byId = new Map((profs || []).map(p => [p.id, p]))
  return r2.data.map(p => ({ ...p, last_seen: byId.get(p.user_id)?.last_seen || null }))
}
