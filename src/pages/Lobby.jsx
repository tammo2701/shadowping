import { useState, useEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import QRCode from 'qrcode'
import { supabase } from '../lib/supabase'
import { getMapStyles } from '../lib/theme'
import { loadLobbyPlayers, isOnline, teamColor } from '../lib/players'
import { getDeviceId } from '../lib/device'
import useAuth from '../hooks/useAuth'
import { notify, Notifs } from '../lib/notify'
import FriendsPanel from '../components/FriendsPanel'
import { useTranslation } from '../lib/i18n'
import { useInbox } from '../context/InboxContext'

function circleGeoJSON(lngC, latC, rM, steps = 64) {
  const R = 6371000, pts = []
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI
    pts.push([
      lngC + ((rM * Math.cos(a)) / R) * (180 / Math.PI) / Math.cos(latC * Math.PI / 180),
      latC + ((rM * Math.sin(a)) / R) * (180 / Math.PI),
    ])
  }
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [pts] } }
}

const DEFAULT_SETTINGS = {
  gps_interval: 30, runner_gps_interval: 300,
  hunter_sees_runners: true, runners_see_hunter: false,
  all_see_all: false, runners_see_runners: false,
  proximity_thresholds: [100, 50, 20], catch_timeout: 60,
  time_limit: null, win_condition: 'all_caught',
  play_lat: null, play_lng: null, play_radius: 500,
  head_start_enabled: false, head_start_seconds: 120,
  compass_enabled: false,
  radar_noise_enabled: false, radar_noise_strength: 50,
  radar_movement_signal_enabled: false, radar_movement_signal_mode: 'moving_clearer', radar_movement_strength: 50,
  shrink_zone_enabled: false, shrink_duration_minutes: 20, shrink_min_radius: 30, zone_exit_alert: true,
  game_mode: 'standard',
}

// Sekunden → "30s" / "1min" / "1min 30s" (ohne falsches Runden)
function formatSeconds(sec) {
  if (sec < 60) return `${sec}s`
  const m = Math.floor(sec / 60)
  const r = sec % 60
  return r ? `${m}min ${r}s` : `${m}min`
}

export default function Lobby() {
  const { t }   = useTranslation()
  const tRef = useRef(t); tRef.current = t
  const { id }   = useParams()
  const navigate = useNavigate()
  const { user, profile } = useAuth()
  const { sendLobbyInvite } = useInbox()

  const tokenRef    = useRef(null)
  const radiusMapEl = useRef(null)
  const miniMapRef  = useRef(null)
  const sheetScrollRef = useRef(null)

  const [lobby,       setLobby]       = useState(null)
  const [rawSettings, setRawSettings] = useState(null)
  const [players,     setPlayers]     = useState([])
  const [loading,     setLoading]     = useState(true)
  const [error,       setError]       = useState('')
  const [blocked,     setBlocked]     = useState(false) // anderes Gerät in dieser Lobby
  const [copied,      setCopied]      = useState(false)
  const [toast,       setToast]       = useState('')
  const [starting,    setStarting]    = useState(false)
  const [showSheet,   setShowSheet]   = useState(false)
  const [showInvite,  setShowInvite]  = useState(false)
  const [tab,         setTab]         = useState('area')
  const [themeTick,   setThemeTick]   = useState(0)
  const [geoSearch,   setGeoSearch]   = useState('')
  const [geoLoading,  setGeoLoading]  = useState(false)
  const [qrUrl,       setQrUrl]       = useState(null)
  const [showQR,      setShowQR]      = useState(false)
  const [pendingInvite, setPendingInvite] = useState(null)
  const [sentInviteTo,  setSentInviteTo]  = useState(null)
  const [teamToast,     setTeamToast]     = useState('')

  const s = { ...DEFAULT_SETTINGS, ...(rawSettings || {}) }
  const isHost      = lobby?.host_id === user?.id
  const myPlayer    = players.find(p => p.user_id === user?.id)
  const hunters     = players.filter(p => p.role === 'hunter')
  const runners     = players.filter(p => p.role === 'runner')
  const isShortRange = s.game_mode === 'short_range'

  // Refs der neuesten Werte – damit der Realtime-Kanal NICHT bei jedem
  // 3s-Poll neu aufgebaut werden muss (players ändert sich ständig).
  const playersRef = useRef(players); playersRef.current = players
  const myPlayerRef = useRef(myPlayer); myPlayerRef.current = myPlayer
  const sentInviteToRef = useRef(sentInviteTo); sentInviteToRef.current = sentInviteTo

  // ── Token ──────────────────────────────────────────────────
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { tokenRef.current = data.session?.access_token })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, s) => { tokenRef.current = s?.access_token })
    return () => subscription.unsubscribe()
  }, [])

  // ── Data ───────────────────────────────────────────────────
  const fetchPlayers = useCallback(async () => {
    const data = await loadLobbyPlayers(id)
    if (!data) return
    const previous = playersRef.current
    if (previous.length > 0 && data.length > previous.length) {
      const joined = data.filter(player => !previous.some(old => old.id === player.id))
      joined.forEach(player => {
        setToast(tRef.current('lobby.joined', { name: player.display_name }))
        setTimeout(() => setToast(''), 3500)
        notify(tRef.current('lobby.new.player'), tRef.current('lobby.joined', { name: player.display_name }), {
          tag: `join-${player.id}`, url: `/lobby/${id}`,
        })
      })
    }
    // Update the ref synchronously: realtime and the 3-second fallback poll
    // can finish together, and must not report the same join twice.
    playersRef.current = data
    setPlayers(data)
  }, [id])

  const fetchSettings = useCallback(async () => {
    const { data } = await supabase.from('lobby_settings').select('*').eq('lobby_id', id).maybeSingle()
    if (data) { setRawSettings(data); return }
    // Upsert statt Insert: Doppel-Aufrufe (StrictMode/Realtime) erzeugen
    // sonst eine PK-Verletzung beim ersten Öffnen.
    const { data: c } = await supabase.from('lobby_settings').upsert({ lobby_id: id }, { onConflict: 'lobby_id' }).select().single()
    if (c) setRawSettings(c)
  }, [id])

  useEffect(() => {
    if (!id) return
    async function init() {
      try {
        const { data: l, error: e } = await supabase.from('lobbies').select('*').eq('id', id).single()
        if (e) throw e
        setLobby(l)
        await Promise.all([fetchPlayers(), fetchSettings()])
      } catch (e) { setError(e.message) }
      finally { setLoading(false) }
    }
    init()
  }, [id])

  // ── Realtime ───────────────────────────────────────────────
  useEffect(() => {
    if (!id) return
    const ch = supabase.channel(`lobby-${id}-v4`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lobbies', filter: `id=eq.${id}` }, ({ new: u }) => { if (u) setLobby(u) })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lobby_players', filter: `lobby_id=eq.${id}` }, () => fetchPlayers())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lobby_settings', filter: `lobby_id=eq.${id}` }, ({ new: u }) => { if (u) setRawSettings(u) })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'game_events', filter: `lobby_id=eq.${id}` }, ({ new: ev }) => {
        if (!ev) return
        const me = myPlayerRef.current
        if (ev.event_type === 'team_invite' && ev.metadata?.target_player_id === me?.id) {
          const senderName = playersRef.current.find(p => p.id === ev.actor_id)?.display_name || tRef.current('lobby.someone')
          setPendingInvite({ fromId: ev.actor_id, fromName: senderName, teamId: ev.metadata?.team_id })
        }
        if (ev.event_type === 'team_invite_canceled' && ev.metadata?.target_player_id === me?.id) { setPendingInvite(null) }
        if (ev.event_type === 'team_invite_accepted' && ev.actor_id === sentInviteToRef.current) { setSentInviteTo(null); setTeamToast(tRef.current('lobby.team.formed')); setTimeout(() => setTeamToast(''), 3000) }
        if (ev.event_type === 'team_invite_declined' && ev.actor_id === sentInviteToRef.current) { setSentInviteTo(null); setTeamToast(tRef.current('lobby.team.declined')); setTimeout(() => setTeamToast(''), 3000) }
      })
      .subscribe()
    return () => supabase.removeChannel(ch)
  }, [id, fetchPlayers])

  useEffect(() => {
    if (!id) return
    const iv = setInterval(fetchPlayers, 3000)
    return () => clearInterval(iv)
  }, [fetchPlayers])

  // ── iOS Scroll-Lock ─────────────────────────────────────────
  // Safari scrollt die Lobby-Seite wenn das Settings-Sheet als Fixed-
  // Overlay gezeigt wird. Danach ist der Header "gescrollt weg".
  // Dieser klassische iOS-Scroll-Lock-Pattern verhindert das.
  useEffect(() => {
    if (!showSheet) return
    const scrollY = window.scrollY
    document.body.style.position = 'fixed'
    document.body.style.top = `-${scrollY}px`
    document.body.style.width = '100%'
    return () => {
      const top = document.body.style.top
      document.body.style.position = ''
      document.body.style.top = ''
      document.body.style.width = ''
      window.scrollTo(0, parseInt(top || '0') * -1)
    }
  }, [showSheet])

  // ── Status-Wechsel → weiterleiten ───────────────────────────
  // Rejoin: Die Lobby kann beim Laden schon aktiv/finished sein.
  // Ohne Guard sofort weiterleiten – sonst bleibt man hängen.
  const prevStatusRef = useRef(null)
  useEffect(() => {
    if (!lobby?.status) return
    // Nur beim echten Übergang waiting → active benachrichtigen
    if (prevStatusRef.current === 'waiting' && lobby.status === 'active') Notifs.gameStarted(t('notif.start.title'),t('notif.start.body'))
    prevStatusRef.current = lobby.status
    if (lobby.status === 'active')   navigate(`/game/${id}`,    { replace: true })
    if (lobby.status === 'finished') navigate(`/results/${id}`, { replace: true })
  }, [lobby?.status, t])

  // Status-Poll als Fallback, falls Realtime nicht zustellt
  useEffect(() => {
    if (!id || !user) return
    const iv = setInterval(async () => {
      const { data } = await supabase.from('lobbies').select('status').eq('id', id).single()
      if (data?.status === 'active')   navigate(`/game/${id}`,    { replace: true })
      if (data?.status === 'finished') navigate(`/results/${id}`, { replace: true })
    }, 1500)
    return () => clearInterval(iv)
  }, [id, user])

  // ── Host-Auto-Insert ─────────────────────────────────────────
  useEffect(() => {
    if (!lobby || !user || loading || lobby.host_id !== user.id) return
    if (players.some(p => p.user_id === user.id)) return
    const name = profile?.display_name?.trim() || profile?.username?.trim() || user.email?.split('@')[0]?.trim() || t('lobby.host')
    supabase.from('lobby_players').upsert(
      { lobby_id: lobby.id, user_id: user.id, display_name: name, role: 'hunter', status: 'active', is_online: true, device_id: getDeviceId() },
      { onConflict: 'lobby_id,user_id' }
    ).then(() => fetchPlayers())
  }, [lobby, user, players, loading])

  // ── Geräte-Sperre ────────────────────────────────────────────
  // Ein Account = ein Gerät pro Lobby. Gehört die eigene lobby_players-Zeile
  // einem anderen Gerät, wird komplett blockiert – Heartbeat/Offline-Updates
  // auf dieser fremden Zeile unterbleiben dann ebenfalls.
  useEffect(() => {
    if (!myPlayer?.id || blocked) return
    const did = getDeviceId()
    if (myPlayer.device_id && myPlayer.device_id !== did) { setBlocked(true); return }
    if (!myPlayer.device_id) {
      // Legacy-Zeile (vor der Geräte-Sperre) → diesem Gerät zuordnen.
      supabase.from('lobby_players').update({ device_id: did }).eq('id', myPlayer.id)
    }
  }, [myPlayer?.id, blocked])

  // ── Heartbeat ────────────────────────────────────────────────
  useEffect(() => {
    if (blocked || !myPlayer?.id) return
    supabase.from('lobby_players').update({ is_online: true }).eq('id', myPlayer.id)
    const iv = setInterval(() => supabase.from('lobby_players').update({ is_online: true }).eq('id', myPlayer.id), 15000)
    return () => clearInterval(iv)
  }, [myPlayer?.id, blocked])

  // ── Offline beim Verlassen ───────────────────────────────────
  useEffect(() => {
    if (blocked || !myPlayer?.id) return
    const pid = myPlayer.id
    const go = () => fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/lobby_players?id=eq.${pid}`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY, 'Authorization': `Bearer ${tokenRef.current}`, 'Prefer': 'return=minimal' }, body: JSON.stringify({ is_online: false }), keepalive: true }
    )
    window.addEventListener('beforeunload', go)
    return () => { window.removeEventListener('beforeunload', go); supabase.from('lobby_players').update({ is_online: false }).eq('id', pid) }
  }, [myPlayer?.id, blocked])

  // ── Mini-Map ─────────────────────────────────────────────────
  useEffect(() => {
    if (!showSheet || tab !== 'area' || !radiusMapEl.current || miniMapRef.current) return
    async function initMap() {
      let lat = s.play_lat, lng = s.play_lng
      if (!lat || !lng) {
        try {
          const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { timeout: 6000 }))
          lat = pos.coords.latitude; lng = pos.coords.longitude
          updateSettings({ play_lat: lat, play_lng: lng })
        } catch { lat = 51.1657; lng = 10.4515 }
      }
      if (miniMapRef.current) return
      const map = new maplibregl.Map({
        container: radiusMapEl.current,
        style: getMapStyles()[0],
        center: [lng, lat], zoom: isShortRange ? 16 : 13, attributionControl: false,
      })
      map.on('load', () => {
        map.resize()
        const r = s.play_radius || (isShortRange ? 150 : 500)
        map.addSource('area', { type: 'geojson', data: circleGeoJSON(lng, lat, r) })
        map.addLayer({ id: 'area-fill', type: 'fill', source: 'area', paint: { 'fill-color': '#0061A4', 'fill-opacity': 0.12 } })
        map.addLayer({ id: 'area-line', type: 'line', source: 'area', paint: { 'line-color': '#0061A4', 'line-width': 2.5, 'line-dasharray': [4, 4] } })
      })
      map.on('click', e => {
        const { lng: cL, lat: cA } = e.lngLat
        updateSettings({ play_lat: cA, play_lng: cL })
        try { map.getSource('area')?.setData(circleGeoJSON(cL, cA, s.play_radius || 500)) } catch {}
      })
      miniMapRef.current = map
    }
    initMap()
    return () => { try { miniMapRef.current?.remove() } catch {} miniMapRef.current = null }
  }, [showSheet, tab, themeTick])

  // Theme-Wechsel (Settings / System) → Mini-Map mit passendem Style neu bauen.
  useEffect(() => {
    const onChange = () => {
      if (!radiusMapEl.current) return
      try { miniMapRef.current?.remove() } catch {}
      miniMapRef.current = null
      setThemeTick(x => x + 1)
    }
    window.addEventListener('shadowping-theme', onChange)
    return () => window.removeEventListener('shadowping-theme', onChange)
  }, [showSheet, tab])

  useEffect(() => {
    if (!miniMapRef.current) return
    try { miniMapRef.current.getSource('area')?.setData(circleGeoJSON(s.play_lng || 10, s.play_lat || 51, s.play_radius || 500)) } catch {}
  }, [s.play_radius, s.play_lat, s.play_lng])

  // ── Actions ──────────────────────────────────────────────────
  async function updateSettings(patch) {
    const previous = rawSettings
    setRawSettings(prev => ({ ...DEFAULT_SETTINGS, ...(prev || {}), ...patch }))
    const { data, error: saveError } = await supabase.from('lobby_settings')
      .update(patch).eq('lobby_id', id).select('lobby_id').maybeSingle()
    if (saveError || !data) {
      const { data: latest } = await supabase.from('lobby_settings').select('*').eq('lobby_id', id).maybeSingle()
      setRawSettings(latest || previous)
      alert(tRef.current('lobby.settings.save.failed', { msg: saveError?.message || 'no row updated' }))
      return false
    }
    return true
  }

  async function toggleRole(player) {
    const newRole = player.role === 'hunter' ? 'runner' : 'hunter'
    await supabase.from('lobby_players').update({ role: newRole }).eq('id', player.id)
    setPlayers(prev => prev.map(p => p.id === player.id ? { ...p, role: newRole } : p))
  }

  async function sendTeamInvite(targetPlayer) {
    if (!myPlayer || targetPlayer.id === myPlayer.id || myPlayer.role !== targetPlayer.role || myPlayer.team || targetPlayer.team) return
    const teamId = [myPlayer.id, targetPlayer.id].sort().join('-').slice(0, 12)
    await supabase.from('game_events').insert({ lobby_id: id, event_type: 'team_invite', actor_id: myPlayer.id, metadata: { target_player_id: targetPlayer.id, team_id: teamId } })
    setSentInviteTo(targetPlayer.id)
    setTeamToast(t('lobby.team.sent'))
    setTimeout(() => setTeamToast(''), 4000)
  }

  async function cancelTeamInvite() {
    if (!sentInviteTo) return
    await supabase.from('game_events').insert({ lobby_id: id, event_type: 'team_invite_canceled', actor_id: myPlayer.id, metadata: { target_player_id: sentInviteTo } })
    setSentInviteTo(null); setTeamToast(t('lobby.team.canceled')); setTimeout(() => setTeamToast(''), 3000)
  }

  async function acceptTeamInvite() {
    if (!pendingInvite || !myPlayer) return
    await supabase.from('lobby_players').update({ team: pendingInvite.teamId }).in('id', [myPlayer.id, pendingInvite.fromId])
    await supabase.from('game_events').insert({ lobby_id: id, event_type: 'team_invite_accepted', actor_id: myPlayer.id, metadata: { team_id: pendingInvite.teamId } })
    setPendingInvite(null); setTeamToast(t('lobby.team.formed')); setTimeout(() => setTeamToast(''), 3000); fetchPlayers()
  }

  async function declineTeamInvite() {
    if (!pendingInvite) return
    await supabase.from('game_events').insert({ lobby_id: id, event_type: 'team_invite_declined', actor_id: myPlayer.id })
    setPendingInvite(null)
  }

  async function leaveTeam() {
    await supabase.from('lobby_players').update({ team: null }).eq('id', myPlayer.id); fetchPlayers()
  }

  async function startGame() {
    if (starting) return
    // Authz-Guard: nur der Host darf das Spiel starten (Defense-in-Depth;
    // RLS-Policy auf lobbies sollte UPDATE ebenfalls auf host_id einschränken).
    if (!isHost) { alert(t('lobby.err.host')); return }
    if (!hunters.length)    { alert(t('lobby.alert.hunter')); return }
    if (players.length < 2) { alert(t('lobby.alert.players')); return }
    setStarting(true)
    try {
      const { error: e } = await supabase.from('lobbies').update({ status: 'active', updated_at: new Date().toISOString() }).eq('id', id)
      if (e) { alert(t('lobby.err.update', { msg: e.message })); setStarting(false); return }
      const { data: check } = await supabase.from('lobbies').select('status').eq('id', id).single()
      if (check?.status !== 'active') { alert(t('lobby.err.rls')); setStarting(false); return }
      const { error: eventError } = await supabase.from('game_events').insert({ lobby_id: id, event_type: 'game_started', actor_id: myPlayer?.id, metadata: { player_count: players.length } })
      if (eventError) console.error('[Lobby] Startzeit konnte nicht gespeichert werden:', eventError.message)
      window.location.href = `/game/${id}`
    } catch (ex) { alert(`Fehler: ${ex.message}`); setStarting(false) }
  }

  async function leaveLobby() {
    const msg = isHost ? t('lobby.leave.confirm.host') : t('lobby.leave.confirm')
    if (!confirm(msg)) return
    if (isHost) {
      await supabase.from('lobbies').delete().eq('id', id)
    } else {
      await supabase.from('lobby_players').delete().eq('lobby_id', id).eq('user_id', user.id)
      const { data: remaining } = await supabase.from('lobby_players').select('id').eq('lobby_id', id)
      if (!remaining?.length) await supabase.from('lobbies').delete().eq('id', id)
    }
    navigate('/dashboard', { replace: true })
  }

  async function searchLocation() {
    if (!geoSearch.trim()) return; setGeoLoading(true)
    try {
      const res  = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(geoSearch)}&format=json&limit=1`)
      const data = await res.json()
      if (data[0]) { const lat=parseFloat(data[0].lat),lng=parseFloat(data[0].lon); updateSettings({play_lat:lat,play_lng:lng}); miniMapRef.current?.easeTo({center:[lng,lat],zoom:13,duration:800}) }
    } catch {} finally { setGeoLoading(false) }
  }

  function copyCode() { navigator.clipboard.writeText(lobby.code); setCopied(true); setTimeout(() => setCopied(false), 2000) }

  // Freund aus dem Einladen-Sheet: ECHTE Lobby-Einladung senden. Der
  // Eingeladene bekommt app-weit ein Popup mit Annehmen/Ablehnen (InboxProvider).
  async function inviteLobby(friend) {
    try {
      const res = await sendLobbyInvite(lobby.id, friend.uid)
      if (!res.ok) {
        if (res.error?.code === '23505') return { ok: false, text: t('lobby.invite.already') }
        return { ok: false, text: res.error?.message || t('dash.friends.invite.fail') }
      }
      return { ok: true, text: t('lobby.invite.sent', { name: friend.name }) }
    } catch (e) { return { ok: false, text: e.message } }
  }

  function openQR() {
    setShowQR(true)
    if (qrUrl) return
    const url = `https://shadowping.pages.dev/join/${lobby.code}`
    // QR lokal generieren – der Join-Code/Link geht nicht an einen Drittanbieter.
    QRCode.toDataURL(url, { width: 560, margin: 4, errorCorrectionLevel: 'M' })
      .then(u => setQrUrl(u))
      .catch(() => {})
  }

  // ── Render ───────────────────────────────────────────────────
  if (loading) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--md-background)' }}>
      <div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor: 'var(--md-primary)' }} />
    </div>
  )
  if (error) return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 gap-4" style={{ background: 'var(--md-background)' }}>
      <p className="m3-body-large" style={{ color: 'var(--md-error)' }}>{error}</p>
      <button onClick={() => navigate('/dashboard')} className="m3-btn m3-btn-filled">{t('common.back')}</button>
    </div>
  )

  if (blocked) return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 gap-4 text-center" style={{ background: 'var(--md-background)' }}>
      <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-3xl" style={{ background: 'var(--md-error-container)' }}>📵</div>
      <p className="m3-body-large" style={{ color: 'var(--md-on-surface)' }}>{t('common.device.other')}</p>
      <button onClick={() => navigate('/dashboard')} className="m3-btn m3-btn-filled">{t('common.back')}</button>
    </div>
  )

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--md-background)' }}>

      {/* Toasts */}
      {(toast || teamToast) && (
        <div className="fixed z-50 px-4 pointer-events-none anim-banner"
             style={{ top:'calc(env(safe-area-inset-top,0px) + 70px)', left:'50%', transform:'translateX(-50%)', whiteSpace:'nowrap' }}>
          <div className="rounded-2xl px-4 py-2.5 text-sm font-medium shadow-lg" style={{ background:'#1C1B1F', color:'#FFFFFF' }}>
            {teamToast || `👋 ${toast}`}
          </div>
        </div>
      )}

      {/* Team-Einladung */}
      {pendingInvite && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center px-6 anim-fade">
          <div className="rounded-[28px] p-6 max-w-xs w-full shadow-2xl anim-pop relative" style={{ background:'var(--md-surface)' }}>
            <button onClick={declineTeamInvite} className="absolute top-3 right-3 w-8 h-8 flex items-center justify-center rounded-full opacity-60 active:opacity-100" style={{ color:'var(--md-on-surface-variant)' }} aria-label="schließen">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path strokeLinecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
            <p className="text-4xl text-center mb-3">🤝</p>
            <h3 className="m3-title-medium text-center mb-1" style={{ color:'var(--md-on-surface)' }}>{t('lobby.team.invite.title')}</h3>
            <p className="m3-body-medium text-center mb-6" style={{ color:'var(--md-on-surface-variant)' }}>
              <strong>{pendingInvite.fromName}</strong> {t('lobby.team.invite.wants')}
            </p>
            <div className="flex gap-3">
              <button onClick={declineTeamInvite} className="flex-1 py-3 rounded-full border font-medium text-sm" style={{ borderColor:'var(--md-outline)', color:'var(--md-on-surface-variant)' }}>{t('lobby.team.decline')}</button>
              <button onClick={acceptTeamInvite} className="flex-1 py-3 rounded-full font-medium text-sm" style={{ background:'var(--md-primary)', color:'var(--md-on-primary)' }}>{t('lobby.team.accept')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Top Bar */}
      <div className="pt-safe px-2 flex items-center gap-1 border-b" style={{ background:'var(--md-surface)', borderColor:'var(--md-outline-variant)' }}>
        <button onClick={leaveLobby} className="flex items-center gap-1.5 px-3 py-2 rounded-full" style={{ color:'var(--md-error)' }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>
          </svg>
          <span className="m3-label-large font-semibold">{t('lobby.leave')}</span>
        </button>
        <div className="flex-1 min-w-0 text-center py-3">
          <div className="min-w-0">
            <p className="m3-title-medium min-w-0 truncate" style={{ color:'var(--md-on-surface)' }}>{lobby?.name}</p>
          </div>
          <div className="mt-0.5 flex items-center justify-center gap-1.5 m3-label-small" style={{ color:'var(--md-on-surface-variant)' }}>
            <span>{t('lobby.players', { n: players.length })}</span>
            <span aria-hidden="true" className="opacity-50">·</span>
            <span>{isShortRange ? t('lobby.mode.radar') : t('lobby.mode.standard')}</span>
          </div>
        </div>
        {isHost ? (
          <button onClick={() => setShowSheet(true)} className="w-12 h-12 flex items-center justify-center rounded-full" style={{ color:'var(--md-on-surface-variant)' }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
            </svg>
          </button>
        ) : <div className="w-20" />}
      </div>

      {/* Code-Zeile */}
      <div className="px-4 py-3 flex items-center gap-3" style={{ background:'var(--md-surface-container-low)' }}>
        <button onClick={copyCode} className="flex-1 flex items-center justify-center gap-3 py-3 rounded-full border" style={{ borderColor:'var(--md-outline-variant)', background:'var(--md-surface)' }}>
          <span className="font-mono font-black text-xl tracking-widest" style={{ color:'var(--md-on-surface)' }}>{lobby?.code}</span>
          <span className="m3-label-small" style={{ color:'var(--md-primary)' }}>{copied ? t('lobby.copied') : t('lobby.copy')}</span>
        </button>
        <button onClick={() => setShowInvite(true)} aria-label={t('lobby.invite.title')}
          className="w-12 h-12 flex items-center justify-center rounded-full border" style={{ borderColor:'var(--md-outline-variant)', background:'var(--md-surface)', color:'var(--md-on-surface-variant)' }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/>
          </svg>
        </button>
        <button onClick={openQR} className="w-12 h-12 flex items-center justify-center rounded-full border" style={{ borderColor:'var(--md-outline-variant)', background:'var(--md-surface)', color:'var(--md-on-surface-variant)' }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 16v.01M8 12H4m4 0v4m0-4V8m0 0H4m4 0V4m0 4h4M4 8V4h4M4 16v4h4v-4H4zm12-8h4v4h-4V8zm0 8h4v-2h-4v2z"/>
          </svg>
        </button>
      </div>

      {/* Spielerliste */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5 pb-36">
        {[[`🎯 ${t('lobby.hunter')}`, hunters, 'hunter'], [`🏃 ${t('lobby.runner')}`, runners, 'runner']].map(([label, group, role]) => (
          <div key={role}>
            <div className="flex items-center gap-2 mb-2 px-1">
              <div className="w-2 h-2 rounded-full" style={{ background: role==='hunter' ? 'var(--md-tertiary)' : 'var(--md-secondary)' }}/>
              <p className="m3-label-medium" style={{ color:'var(--md-on-surface-variant)' }}>{label} — {group.length}</p>
            </div>
            <div className="space-y-2">
              {group.map(p => (
                <div key={p.id} className="rounded-[20px] px-4 py-3 flex items-center gap-3" style={{ background:'var(--md-surface-container-low)' }}>
                  <div className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-sm flex-shrink-0"
                       style={{ background: role==='hunter' ? '#BA1A1A' : '#0061A4' }}>
                    {(p.display_name||'?')[0].toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="m3-title-small truncate" style={{ color:'var(--md-on-surface)' }}>{p.display_name}</span>
                      {p.user_id===user?.id && <span className="m3-label-small" style={{ color:'var(--md-on-surface-variant)' }}>{t('lobby.you')}</span>}
                      {p.user_id===lobby?.host_id && <span className="text-xs">👑</span>}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      <div className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: isOnline(p) ? '#22c55e' : 'var(--md-outline-variant)' }}/>
                      <span className="m3-label-small" style={{ color:'var(--md-on-surface-variant)' }}>{isOnline(p) ? t('lobby.online') : t('lobby.offline')}</span>
                      {p.team && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full"
                              style={{ background:'var(--md-primary-container)', color:'var(--md-on-primary-container)' }}>
                          <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: teamColor(p.team) }}/>
                          👥 {p.team===myPlayer?.team ? t('lobby.team.your') : t('lobby.team')}
                          {p.user_id===user?.id && <button onClick={leaveTeam} className="ml-0.5 opacity-60">×</button>}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {p.user_id!==user?.id && !myPlayer?.team && myPlayer?.role===p.role && (
                      sentInviteTo===p.id
                        ? <button onClick={cancelTeamInvite} className="text-xs px-2 py-1 rounded-full" style={{ background:'var(--md-surface-container)', color:'var(--md-on-surface-variant)' }}>{t('lobby.team.cancel')}</button>
                        : !p.team && (
                            <button onClick={() => sendTeamInvite(p)} className="text-xs px-3 py-1.5 rounded-full font-medium border" style={{ borderColor:'var(--md-outline)', color:'var(--md-primary)' }}>{t('lobby.team.invite')}</button>
                          )
                    )}
                    {isHost && (
                      <button onClick={() => toggleRole(p)} className="m3-btn m3-btn-outlined py-1.5 px-3 text-xs">
                        {p.role==='hunter' ? t('lobby.to.runner') : t('lobby.to.hunter')}
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {group.length===0 && (
                <div className="rounded-[20px] py-4 text-center border border-dashed" style={{ borderColor:'var(--md-outline-variant)' }}>
                  <p className="m3-label-small" style={{ color:'var(--md-on-surface-variant)' }}>{t('lobby.empty')}</p>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Bottom */}
      <div className="fixed bottom-0 left-0 right-0 pb-safe px-4 pt-3 border-t" style={{ background:'var(--md-surface)', borderColor:'var(--md-outline-variant)' }}>
        {isHost ? (
          <>
            <button onClick={startGame} disabled={players.length<2||hunters.length===0||starting} className="m3-btn m3-btn-filled w-full py-4 text-base disabled:opacity-40">
              {starting ? <span className="flex items-center gap-2"><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"/>{t('lobby.starting')}</span> : t('lobby.start')}
            </button>
            {(hunters.length===0||players.length<2) && (
              <p className="text-center m3-label-small mt-1.5" style={{ color:'var(--md-on-surface-variant)' }}>
                {hunters.length===0 ? t('lobby.need.hunter') : t('lobby.need.players')}
              </p>
            )}
          </>
        ) : (
          <p className="text-center py-3 m3-body-medium" style={{ color:'var(--md-on-surface-variant)' }}>{t('lobby.waiting')}</p>
        )}
      </div>

      {/* Settings Sheet */}
      {showSheet && (
        <div className="fixed inset-0 z-40 flex flex-col anim-sheet" style={{ background:'var(--md-background)' }}>
          <div className="pt-safe px-2 flex items-center gap-1 border-b" style={{ background:'var(--md-surface)', borderColor:'var(--md-outline-variant)' }}>
            <div className="w-12"/>
            <h2 className="flex-1 text-center py-4 m3-title-medium" style={{ color:'var(--md-on-surface)' }}>{t('lobby.sheet.rules')}</h2>
            <button onClick={() => { setShowSheet(false); miniMapRef.current = null }} className="w-12 h-12 flex items-center justify-center rounded-full m3-label-large" style={{ color:'var(--md-primary)' }}>{t('lobby.sheet.done')}</button>
          </div>
          <div className="flex overflow-x-auto border-b" style={{ background:'var(--md-surface)', borderColor:'var(--md-outline-variant)' }}>
            {[['area',t('lobby.tab.area')],['gps',t('lobby.tab.gps')],['rules',t('lobby.tab.rules')]].map(([tabId, label]) => (
              <button key={tabId} onClick={() => { sheetScrollRef.current?.scrollTo({ top: 0 }); setTab(tabId) }} className="flex-1 px-2 py-3.5 m3-label-large whitespace-nowrap border-b-2 transition-all text-center"
                style={{ borderColor: tab===tabId ? 'var(--md-primary)' : 'transparent', color: tab===tabId ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}>
                {label}
              </button>
            ))}
          </div>
          <div ref={sheetScrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 pb-8">

            {tab==='area' && <div key="area" className="anim-tab space-y-3">
              <SCard title={t('lobby.area.title')} desc={t('lobby.area.desc')}>
                <div className="flex gap-2 mb-3">
                  <input value={geoSearch} onChange={e => setGeoSearch(e.target.value)} onKeyDown={e => e.key==='Enter'&&searchLocation()} placeholder={t('lobby.area.search')}
                    className="flex-1 px-3 py-2.5 rounded-2xl text-sm outline-none border"
                    style={{ background:'var(--md-surface)', borderColor:'var(--md-outline-variant)', color:'var(--md-on-surface)' }}/>
                  <button onClick={searchLocation} disabled={geoLoading} className="m3-btn m3-btn-tonal px-4 text-sm disabled:opacity-50">{geoLoading?'…':t('lobby.area.go')}</button>
                </div>
                <div ref={radiusMapEl} className="w-full rounded-2xl overflow-hidden border mb-3" style={{ height: isShortRange ? '280px' : '192px', borderColor:'var(--md-outline-variant)' }}/>
                <button onClick={() => navigator.geolocation.getCurrentPosition(
                  ({coords}) => { updateSettings({play_lat:coords.latitude,play_lng:coords.longitude}); miniMapRef.current?.easeTo({center:[coords.longitude,coords.latitude],zoom:isShortRange?16:14,duration:700}) },
                  () => alert(t('lobby.area.gps.err')), { enableHighAccuracy:true }
                )} className="m3-btn m3-btn-tonal w-full py-2.5 text-sm">{t('lobby.area.gps')}</button>
              </SCard>
              <SCard title={isShortRange ? t('lobby.area.radius.title.radar') : t('lobby.area.radius.title')}>
                <SliderRow label={isShortRange ? t('lobby.area.range') : t('lobby.area.radius')}
                  value={s.play_radius===0 ? t('lobby.area.no.limit') : s.play_radius>=1000 ? `${(s.play_radius/1000).toFixed(1)} km` : `${s.play_radius} m`}
                  min={isShortRange?50:0} max={isShortRange?3000:5000} step={isShortRange?50:100} current={s.play_radius||(isShortRange?150:500)}
                  onChange={v => updateSettings({play_radius:v})}
                  minLabel={isShortRange?'50m':t('lobby.area.no.limit')} maxLabel={isShortRange?'3 km':'5 km'}/>
              </SCard>
            </div>}

            {tab==='gps' && <div key="gps" className="anim-tab space-y-2">
              {isShortRange && <SCard title={t('lobby.radar.noise.title')} desc={t('lobby.radar.noise.desc')}>
                <SRow label={t('lobby.radar.noise.enabled')}>
                  <SSwitch value={!!s.radar_noise_enabled} onChange={v => updateSettings({radar_noise_enabled:v})}/>
                </SRow>
                {s.radar_noise_enabled && <StrengthChoice label={t('lobby.radar.noise.strength')}
                  value={s.radar_noise_strength ?? 50} onChange={v => updateSettings({radar_noise_strength:v})} t={t}/>}
              </SCard>}
              {isShortRange && <SCard title={t('lobby.radar.movement.title')} desc={t('lobby.radar.movement.desc')}>
                <SRow label={t('lobby.radar.movement.enabled')}>
                  <SSwitch value={!!s.radar_movement_signal_enabled} onChange={v => updateSettings({radar_movement_signal_enabled:v})}/>
                </SRow>
                {s.radar_movement_signal_enabled && <>
                  <div className="grid grid-cols-2 gap-2 py-2">
                    {[
                      ['moving_clearer', t('lobby.radar.movement.moving')],
                      ['still_clearer', t('lobby.radar.movement.still')],
                    ].map(([mode, label]) => <button key={mode} type="button"
                      aria-pressed={s.radar_movement_signal_mode === mode}
                      onClick={() => updateSettings({radar_movement_signal_mode:mode})}
                      className="min-h-11 rounded-xl border px-3 py-2 text-sm font-medium transition-colors"
                      style={{
                        borderColor:s.radar_movement_signal_mode === mode?'var(--md-primary)':'var(--md-outline-variant)',
                        background:s.radar_movement_signal_mode === mode?'var(--md-primary-container)':'var(--md-surface)',
                        color:s.radar_movement_signal_mode === mode?'var(--md-on-primary-container)':'var(--md-on-surface-variant)',
                      }}>{label}</button>)}
                  </div>
                  <StrengthChoice label={t('lobby.radar.movement.strength')}
                    value={s.radar_movement_strength ?? 50}
                    onChange={v => updateSettings({radar_movement_strength:v})} t={t}/>
                </>}
              </SCard>}
              <SCard title={t('lobby.gps.hunter')} desc={t('lobby.gps.hunter.desc')}>
                <SliderRow label={t('lobby.gps.interval')}
                  value={(s.gps_interval||30)<60?`${s.gps_interval||30}s`:`${Math.round((s.gps_interval||30)/60)}min`}
                  min={isShortRange?5:15} max={60} step={isShortRange?5:5} current={s.gps_interval||30}
                  onChange={v => updateSettings({gps_interval:v})} minLabel={isShortRange?'5s':'15s'} maxLabel="1min"/>
              </SCard>
              <SCard title={t('lobby.gps.runner')}>
                <SliderRow label={t('lobby.gps.interval')}
                  value={isShortRange&&(s.runner_gps_interval||10)<60?`${s.runner_gps_interval||10}s`:`${Math.round((s.runner_gps_interval||300)/60)}min`}
                  min={isShortRange?5:60} max={isShortRange?60:900} step={isShortRange?5:30} current={s.runner_gps_interval||(isShortRange?10:300)}
                  onChange={v => updateSettings({runner_gps_interval:v})} minLabel={isShortRange?'5s':'1min'} maxLabel={isShortRange?'1min':'15min'}/>
              </SCard>
              <SCard title={t('lobby.gps.visibility')}>
                {[[t('lobby.gps.vis.hunter.runners'),'hunter_sees_runners'],[t('lobby.gps.vis.runners.hunter'),'runners_see_hunter'],[t('lobby.gps.vis.runners'),'runners_see_runners'],[t('lobby.gps.vis.all'),'all_see_all']].map(([l,k]) => (
                  <SRow key={k} label={l}><SSwitch value={!!s[k]} onChange={v => updateSettings({[k]:v})}/></SRow>
                ))}
              </SCard>
              <SCard title={t('lobby.alerts.title')} desc={t('lobby.alerts.desc')}>
                <div className="flex gap-2 flex-wrap">
                  {[20,50,100,200,500].map(m => {
                    const active=(s.proximity_thresholds||[]).includes(m)
                    return (
                      <button key={m} onClick={() => { const curr=s.proximity_thresholds||[]; updateSettings({proximity_thresholds:active?curr.filter(t=>t!==m):[...curr,m].sort((a,b)=>b-a)}) }}
                        className="px-3.5 py-2 rounded-full text-sm font-semibold transition-all active:scale-95"
                        style={{ background: active?'var(--md-primary-container)':'var(--md-surface-container-high)', color: active?'var(--md-on-primary-container)':'var(--md-on-surface)' }}>
                        {m}m
                      </button>
                    )
                  })}
                </div>
                <p className="m3-label-small mt-3" style={{ color:'var(--md-on-surface-variant)' }}>
                  {t('lobby.alerts.active')} {(s.proximity_thresholds||[]).length===0?t('lobby.alerts.none'):[...(s.proximity_thresholds||[])].sort((a,b)=>a-b).map(t=>`${t}m`).join(' · ')}
                </p>
              </SCard>
            </div>}

            {tab==='rules' && <div key="rules" className="anim-tab space-y-3">
              <div className="anim-view" style={{animationDelay:'0ms',animationFillMode:'both'}}>
              <SCard title={t('lobby.rules.win')}>
                {[[`${'🎯'} ${t('lobby.rules.all.caught')}`,t('lobby.rules.all.caught.desc')], [`${'⏱'} ${t('lobby.rules.time.limit')}`,t('lobby.rules.time.limit.desc')]].map(([label,desc], i) => (
                  <button key={i} onClick={() => updateSettings({win_condition: i===0?'all_caught':'time_limit'})}
                    className="w-full flex items-center gap-3 p-4 rounded-2xl border mb-2 text-left transition-all active:scale-[0.98]"
                    style={{ background: s.win_condition===(i===0?'all_caught':'time_limit')?'var(--md-primary-container)':'var(--md-surface)', borderColor: s.win_condition===(i===0?'all_caught':'time_limit')?'var(--md-primary)':'var(--md-outline-variant)' }}>
                    <div>
                      <p className="m3-title-small" style={{ color:'var(--md-on-surface)' }}>{label}</p>
                      <p className="m3-body-small mt-0.5" style={{ color:'var(--md-on-surface-variant)' }}>{desc}</p>
                    </div>
                  </button>
                ))}
              </SCard>
              </div>
              <div className="anim-view" style={{animationDelay:'80ms',animationFillMode:'both'}}>
              <SCard title={t('lobby.rules.time.limit')}>
                <SRow label={t('lobby.rules.no.time.limit')}>
                  <SSwitch value={!s.time_limit} onChange={v => updateSettings({time_limit: v ? null : (s.time_limit || 30)})} />
                </SRow>
                {s.time_limit && (
                  <SliderRow label={t('lobby.duration')} value={`${s.time_limit} min`}
                    min={5} max={120} step={5} current={s.time_limit}
                    onChange={v => updateSettings({time_limit:v})} minLabel="5min" maxLabel="2h"/>
                )}
              </SCard>
              </div>
              <div className="anim-view" style={{animationDelay:'160ms',animationFillMode:'both'}}>
              <SCard title={t('lobby.rules.catch.timeout')}>
                <div className="flex gap-2">
                  {[[30,'30s'],[60,'1min'],[120,'2min'],[300,'5min']].map(([v,l]) => (
                    <button key={v} onClick={() => updateSettings({catch_timeout:v})}
                      className="flex-1 py-2.5 rounded-full text-sm font-medium border transition-all"
                      style={{ background: s.catch_timeout===v?'var(--md-primary)':'var(--md-surface)', color: s.catch_timeout===v?'var(--md-on-primary)':'var(--md-on-surface-variant)', borderColor: s.catch_timeout===v?'var(--md-primary)':'var(--md-outline-variant)' }}>
                      {l}
                    </button>
                  ))}
                </div>
              </SCard>
              </div>
              <div className="anim-view" style={{animationDelay:'240ms',animationFillMode:'both'}}>
              <SCard title={t('lobby.rules.headstart')} desc={t('lobby.rules.headstart.desc')}>
                <SRow label={t('lobby.enabled')}><SSwitch value={!!s.head_start_enabled} onChange={v => updateSettings({head_start_enabled:v})}/></SRow>
                {s.head_start_enabled && (
                  <SliderRow label={t('lobby.duration')} value={formatSeconds(s.head_start_seconds || 120)}
                    min={30} max={900} step={30} current={s.head_start_seconds||120}
                    onChange={v => updateSettings({head_start_seconds:v})} minLabel="30s" maxLabel="15min"/>
                )}
              </SCard>
              </div>
              <div className="anim-view" style={{animationDelay:'320ms',animationFillMode:'both'}}>
              <SCard title={t('lobby.extra.shrink')} desc={t('lobby.extra.shrink.desc')}>
                <SRow label={t('lobby.enabled')}><SSwitch value={!!s.shrink_zone_enabled} onChange={v => updateSettings({shrink_zone_enabled:v})}/></SRow>
                {s.shrink_zone_enabled && (<>
                  <SliderRow label={t('lobby.extra.shrink.duration')} value={`${s.shrink_duration_minutes||20}min`} min={5} max={60} step={5} current={s.shrink_duration_minutes||20} onChange={v => updateSettings({shrink_duration_minutes:v})} minLabel="5min" maxLabel="60min"/>
                  <SliderRow label={t('lobby.extra.shrink.radius')} value={`${s.shrink_min_radius||30}m`} min={10} max={200} step={10} current={s.shrink_min_radius||30} onChange={v => updateSettings({shrink_min_radius:v})} minLabel="10m" maxLabel="200m"/>
                  <SRow label={t('lobby.extra.shrink.warn')}><SSwitch value={!!s.zone_exit_alert} onChange={v => updateSettings({zone_exit_alert:v})}/></SRow>
                </>)}
              </SCard>
              </div>
            </div>}

                      </div>
        </div>
      )}

      {/* Freunde einladen */}
      {showInvite && (
        <div className="fixed inset-0 z-[45] flex flex-col anim-sheet" style={{ background:'var(--md-background)' }}>
          <div className="pt-safe px-2 flex items-center gap-1 border-b" style={{ background:'var(--md-surface)', borderColor:'var(--md-outline-variant)' }}>
            <div className="w-12"/>
            <h2 className="flex-1 text-center py-4 m3-title-medium" style={{ color:'var(--md-on-surface)' }}>{t('lobby.invite.title')}</h2>
            <button onClick={() => setShowInvite(false)} className="w-12 h-12 flex items-center justify-center rounded-full m3-label-large" style={{ color:'var(--md-primary)' }}>{t('lobby.sheet.done')}</button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 pb-8">
            <FriendsPanel pick onInvite={inviteLobby} />
          </div>
        </div>
      )}

      {/* QR Modal */}
      {showQR && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center px-6 anim-fade" onClick={() => setShowQR(false)}>
          <div className="rounded-[28px] p-6 max-w-xs w-full text-center shadow-2xl anim-pop" style={{ background:'var(--md-surface)' }} onClick={e => e.stopPropagation()}>
            <p className="m3-title-medium mb-1" style={{ color:'var(--md-on-surface)' }}>{t('dash.qr.scan')}</p>
            <p className="m3-body-small mb-4" style={{ color:'var(--md-on-surface-variant)' }}>{t('lobby.qr.aim')}</p>
            <div className="rounded-2xl p-3 mb-3 border" style={{ borderColor:'var(--md-outline-variant)' }}>
              {qrUrl ? <img src={qrUrl} alt="QR" className="w-full rounded-xl"/> : <div className="aspect-square flex items-center justify-center"><div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor:'var(--md-primary)' }}/></div>}
            </div>
            <p className="font-mono text-xl font-black tracking-widest mb-4" style={{ color:'var(--md-on-surface)' }}>{lobby?.code}</p>
            <button onClick={() => setShowQR(false)} className="m3-btn m3-btn-filled w-full py-3">{t('lobby.qr.close')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

function SCard({ title, desc, children }) {
  return (
    <div className="rounded-[28px] p-4" style={{ background:'var(--md-surface-container-low)' }}>
      <p className="m3-label-large mb-0.5" style={{ color:'var(--md-on-surface)' }}>{title}</p>
      {desc && <p className="m3-body-small mb-3" style={{ color:'var(--md-on-surface-variant)' }}>{desc}</p>}
      <div className={desc?'':'mt-3'}>{children}</div>
    </div>
  )
}
function SRow({ label, children }) {
  return <div className="flex items-center justify-between py-2.5"><span className="m3-body-medium" style={{ color:'var(--md-on-surface)' }}>{label}</span>{children}</div>
}
function SSwitch({ value, onChange }) {
  return <div className={`m3-switch ${value?'on':'off'}`} onClick={() => onChange(!value)}><div className="m3-switch-thumb"/></div>
}
function StrengthChoice({ label, value, onChange, t }) {
  const options = [
    [0, t('lobby.radar.noise.low')],
    [50, t('lobby.radar.noise.medium')],
    [100, t('lobby.radar.noise.high')],
  ]
  const selected = options.reduce((best, option) =>
    Math.abs(option[0] - value) < Math.abs(best[0] - value) ? option : best, options[0])
  return <div className="py-2">
    <div className="flex items-center justify-between gap-3 mb-2">
      <span className="m3-label-medium" style={{ color:'var(--md-on-surface-variant)' }}>{label}</span>
      <span className="m3-label-large font-semibold" style={{ color:'var(--md-on-surface)' }}>{selected[1]}</span>
    </div>
    <div className="grid grid-cols-3 gap-2" role="group" aria-label={label}>
      {options.map(([strength, optionLabel]) => <button key={strength} type="button"
        aria-pressed={selected[0] === strength} onClick={() => onChange(strength)}
        className="min-h-10 rounded-xl border px-2 py-2 text-sm font-medium transition-colors"
        style={{
          borderColor:selected[0] === strength?'var(--md-primary)':'var(--md-outline-variant)',
          background:selected[0] === strength?'var(--md-primary-container)':'var(--md-surface)',
          color:selected[0] === strength?'var(--md-on-primary-container)':'var(--md-on-surface-variant)',
        }}>{optionLabel}</button>)}
    </div>
  </div>
}
function SliderRow({ label, value, min, max, step, current, onChange, minLabel, maxLabel }) {
  const pct = max > min ? Math.round(((current - min) / (max - min)) * 100) : 0
  return (
    <div className="py-2">
      <div className="flex justify-between mb-2">
        <span className="m3-label-medium" style={{ color:'var(--md-on-surface-variant)' }}>{label}</span>
        <span className="m3-label-large font-bold" style={{ color:'var(--md-on-surface)' }}>{value}</span>
      </div>
      <input type="range" min={min} max={max} step={step} value={current} onChange={e => onChange(parseInt(e.target.value))}
        className="m3-slider" style={{ '--slider-fill': `${pct}%` }}/>
      {(minLabel||maxLabel) && <div className="flex justify-between mt-1"><span className="m3-label-small" style={{ color:'var(--md-outline)' }}>{minLabel}</span><span className="m3-label-small" style={{ color:'var(--md-outline)' }}>{maxLabel}</span></div>}
    </div>
  )
}
