import { useState, useEffect, useRef, useMemo } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { supabase } from '../lib/supabase'
import { useTranslation } from '../lib/i18n'
import { getMapStyles } from '../lib/theme'
import { getDeviceId } from '../lib/device'
import useAuth from '../hooks/useAuth'

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '–'
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  if (h > 0) return `${h}h ${m % 60}min`
  if (m > 0) return `${m}min ${s % 60}s`
  return `${s}s`
}

function formatTime(ts, lang = 'de') {
  const date = new Date(ts)
  if (!Number.isFinite(date.getTime())) return '–'
  return date.toLocaleTimeString(lang === 'en' ? 'en-GB' : 'de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

// GPS-Punkte mit schlechter Genauigkeit rausfiltern – dieselbe Schwelle wie
// die Live-Karte (Game.jsx), damit das Replay nicht durch Jumps aufbläht.
const ACCURACY_MAX = 100

function haversine(a, b) {
  const R = 6371000
  const dLat = (b[1] - a[1]) * Math.PI / 180
  const dLng = (b[0] - a[0]) * Math.PI / 180
  const la1 = a[1] * Math.PI / 180
  const la2 = b[1] * Math.PI / 180
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

function formatDistance(m) {
  if (!m) return '–'
  if (m >= 1000) return `${(m / 1000).toFixed(2).replace(/\.?0+$/, '')} km`
  return `${Math.round(m)} m`
}

// 6-Zeichen-Code – wie im Dashboard (kryptografisch zufällig statt Math.random)
function generateCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const arr = new Uint32Array(6)
  if (crypto?.getRandomValues) crypto.getRandomValues(arr)
  else for (let i = 0; i < 6; i++) arr[i] = Math.floor(Math.random() * 0xFFFFFFFF)
  return Array.from(arr, n => chars[n % chars.length]).join('')
}

// Farbe pro Spieler (zyklisch)
const PLAYER_COLORS = [
  '#0061A4', '#BA1A1A', '#006874', '#7D5260',
  '#386A20', '#984061', '#006C51', '#5C5C00',
]

const EVENT_CFG = {
  game_started:      { icon: '🚀', labelKey: 'results.event.started' },
  game_ended:        { icon: '🏁', labelKey: 'results.event.ended' },
  player_caught:     { icon: '🎯', labelKey: 'results.event.caught' },
  role_switched:     { icon: '🔄', labelKey: 'results.event.switched' },
  player_eliminated: { icon: '💀', labelKey: 'results.event.eliminated' },
}

// Rollenabhängiges Status-Label – "Entkommen" ergibt nur für Runner Sinn,
// Hunter die das Spiel aktiv überstehen haben einfach "teilgenommen"
function statusInfo(p, t) {
  if (p.status === 'caught')     return { text: t('results.status.caught'), bg: 'var(--md-error-container)',    color: 'var(--md-on-error-container)' }
  if (p.status === 'eliminated') return { text: t('results.status.out'),    bg: 'var(--md-surface-container)',  color: 'var(--md-on-surface-variant)' }
  // status === 'active'
  if (p.role === 'runner') return { text: t('results.status.escaped'), bg: 'var(--md-tertiary-container)', color: 'var(--md-on-tertiary-container)' }
  return { text: t('results.status.hunter'), bg: 'var(--md-tertiary-container)', color: 'var(--md-on-tertiary-container)' }
}

export default function Results() {
  const { t, lang } = useTranslation()
  const tRef = useRef(t)
  tRef.current = t
  const { id }   = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()

  const [lobby,    setLobby]    = useState(null)
  const [players,  setPlayers]  = useState([])
  const [events,   setEvents]   = useState([])
  const [history,  setHistory]  = useState([]) // location_history
  const [settings, setSettings]  = useState(null) // lobby_settings (für "Nochmal spielen")
  const [loading,  setLoading]  = useState(true)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [tab,      setTab]      = useState('results') // 'results' | 'replay'
  const [replaying, setReplaying] = useState(false)
  const [rematchError, setRematchError] = useState('')
  const rematchJoinedRef = useRef(false)
  const playersRef = useRef(players)
  const userRef = useRef(user)
  useEffect(() => { playersRef.current = players }, [players])
  useEffect(() => { userRef.current = user }, [user])

  const mapContainer = useRef(null)
  const mapRef       = useRef(null)
  const mapStyleIdx  = useRef(0)
  const [replayReady, setReplayReady] = useState(false)
  const [replayPlaying, setReplayPlaying] = useState(false)
  const [replayTime, setReplayTime] = useState(0)
  const replayMarkersRef = useRef({})
  const replayRoutesRef = useRef({})

  // Pro Spieler: genaue GPS-Punkte + gelaufene Distanz (Haversine über
  // aufeinanderfolgende Punkte). Wird von Karte UND Legende genutzt, damit
  // beide dieselben (gefilterten) Daten zeigen.
  const routeData = useMemo(() => {
    const byPlayer = {}
    history.forEach(h => {
      if (h.accuracy != null && h.accuracy > ACCURACY_MAX) return
      const timestamp = Date.parse(h.recorded_at)
      if (!Number.isFinite(timestamp) || !Number.isFinite(h.longitude) || !Number.isFinite(h.latitude)) return
      if (!byPlayer[h.player_id]) byPlayer[h.player_id] = []
      byPlayer[h.player_id].push({ lng: h.longitude, lat: h.latitude, timestamp })
    })
    const out = {}
    for (const pid in byPlayer) {
      const pts = byPlayer[pid].sort((a, b) => a.timestamp - b.timestamp)
      let dist = 0
      for (let i = 1; i < pts.length; i++) {
        dist += haversine([pts[i - 1].lng, pts[i - 1].lat], [pts[i].lng, pts[i].lat])
      }
      out[pid] = { pts, dist }
    }
    return out
  }, [history])

  const replayRange = useMemo(() => {
    let start = Infinity, end = -Infinity
    Object.values(routeData).forEach(route => route.pts.forEach(point => {
      start = Math.min(start, point.timestamp)
      end = Math.max(end, point.timestamp)
    }))
    return start < Infinity ? { start, end } : null
  }, [routeData])
  const currentReplayTime = replayRange
    ? Math.max(replayRange.start, Math.min(replayTime || replayRange.start, replayRange.end))
    : 0

  useEffect(() => {
    setReplayPlaying(false)
    if (replayRange) setReplayTime(replayRange.start)
  }, [replayRange])

  useEffect(() => {
    if (!replayPlaying || !replayRange || replayRange.end <= replayRange.start) return
    if (replayTime >= replayRange.end) { setReplayPlaying(false); return }
    const timer = setInterval(() => setReplayTime(current => Math.min(current + 1000, replayRange.end)), 250)
    return () => clearInterval(timer)
  }, [replayPlaying, replayRange, replayTime])

  useEffect(() => {
    Object.values(replayMarkersRef.current).forEach(({ marker, points }) => {
      if (!points.length) return
      marker.getElement().style.display = replayTime < points[0].timestamp ? 'none' : 'flex'
      let right = points.findIndex(point => point.timestamp >= replayTime)
      if (right < 0) right = points.length - 1
      const before = points[Math.max(0, right - 1)]
      const after = points[right]
      const span = after.timestamp - before.timestamp
      const ratio = span > 0 ? Math.max(0, Math.min(1, (replayTime - before.timestamp) / span)) : 0
      marker.setLngLat([
        before.lng + (after.lng - before.lng) * ratio,
        before.lat + (after.lat - before.lat) * ratio,
      ])
    })
    Object.values(replayRoutesRef.current).forEach(({ source, points }) => {
      const traveled = points.filter(point => point.timestamp <= replayTime)
      const next = points.find(point => point.timestamp > replayTime)
      const last = traveled[traveled.length - 1]
      if (last && next && next.timestamp > last.timestamp) {
        const fraction = (replayTime - last.timestamp) / (next.timestamp - last.timestamp)
        traveled.push({
          lng: last.lng + (next.lng - last.lng) * fraction,
          lat: last.lat + (next.lat - last.lat) * fraction,
        })
      }
      const feature = traveled.length > 1 ? [{
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: traveled.map(point => [point.lng, point.lat]) },
      }] : []
      source.setData({ type: 'FeatureCollection', features: feature })
    })
  }, [replayTime, replayReady])

  useEffect(() => {
    if (!id) return
    let active = true
    async function loadResults() {
      setLoading(true)
      setLoadError('')
      try {
        const [lobbyRes, playersRes, eventsRes, settingsRes] = await Promise.all([
          supabase.from('lobbies').select('*').eq('id', id).single(),
          supabase.from('lobby_players').select('*').eq('lobby_id', id).order('joined_at'),
          supabase.from('game_events').select('*').eq('lobby_id', id).order('created_at'),
          supabase.from('lobby_settings').select('*').eq('lobby_id', id).maybeSingle(),
        ])
        for (const result of [lobbyRes, playersRes, eventsRes, settingsRes]) if (result.error) throw result.error

        const allHistory = []
        for (let from = 0; ; from += 1000) {
          const { data, error } = await supabase.from('location_history').select('*')
            .eq('lobby_id', id).order('recorded_at').range(from, from + 999)
          if (error) throw error
          allHistory.push(...(data || []))
          if (!data || data.length < 1000) break
        }
        if (!active) return
        setLobby(lobbyRes.data)
        setPlayers(playersRes.data || [])
        setEvents(eventsRes.data || [])
        setHistory(allHistory)
        setSettings(settingsRes.data || null)
      } catch (error) {
        console.error('[Results] Ergebnisse konnten nicht geladen werden:', error.message)
        if (active) setLoadError(tRef.current('results.load.error'))
      } finally {
        if (active) setLoading(false)
      }
    }
    loadResults()
    return () => { active = false }
  }, [id, loadAttempt])

  const hasEndEvent = events.some(event => event.event_type === 'game_ended')
  useEffect(() => {
    if (!id || lobby?.status !== 'finished' || hasEndEvent) return
    const refresh = async () => {
      const { data, error } = await supabase.from('game_events').select('*')
        .eq('lobby_id', id).order('created_at')
      if (!error && data?.some(event => event.event_type === 'game_ended')) setEvents(data)
    }
    const channel = supabase.channel(`results-finish-${id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'game_events', filter: `lobby_id=eq.${id}` }, refresh)
      .subscribe()
    const poll = setInterval(refresh, 1000)
    return () => { clearInterval(poll); supabase.removeChannel(channel) }
  }, [id, lobby?.status, hasEndEvent])

  // ── "Nochmal spielen" ────────────────────────────────────────
  // Der Host erstellt eine neue Lobby mit denselben Settings + neuem Code und
  // schreibt ein play_again-Event in die ALTE Lobby. Andere Spieler, die noch
  // auf der Results-Seite sind, werden per Realtime automatisch als Runner
  // in die neue Runde übernommen.
  const isHost = !!(lobby && user && lobby.host_id === user.id)

  async function startAgain() {
    if (!lobby || !settings || !user || replaying) return
    setReplaying(true)
    setRematchError('')
    let newLobbyId = null
    try {
      // Eindeutigen Code finden (wie beim Erstellen im Dashboard)
      let code = null
      for (let i = 0; i < 10; i++) {
        const c = generateCode()
        const { data, error } = await supabase.from('lobbies').select('id').eq('code', c).maybeSingle()
        if (error) throw error
        if (!data) { code = c; break }
      }
      if (!code) throw new Error(t('dash.err.no.code'))

      // Neue Lobby mit den Einstellungen/Feldern der letzten Runde
      const newLobbyRow = { ...lobby }
      delete newLobbyRow.id
      delete newLobbyRow.code
      delete newLobbyRow.status
      delete newLobbyRow.created_at
      delete newLobbyRow.updated_at
      newLobbyRow.code = code
      newLobbyRow.status = 'waiting'
      newLobbyRow.updated_at = new Date().toISOString()
      const { data: newLobby, error: e1 } = await supabase
        .from('lobbies').insert(newLobbyRow).select().single()
      if (e1) throw e1
      newLobbyId = newLobby.id

      // Settings der alten Runde übernehmen
      const newSettings = { ...settings }
      delete newSettings.id
      delete newSettings.created_at
      delete newSettings.updated_at
      newSettings.lobby_id = newLobby.id
      const { error: se } = await supabase.from('lobby_settings').insert(newSettings)
      if (se) throw se

      // Host als Hunter eintragen (wie beim normalen Erstellen)
      const myOld = players.find(p => p.user_id === user.id)
      const { error: hostError } = await supabase.from('lobby_players').insert({
        lobby_id: newLobby.id, user_id: user.id,
        display_name: myOld?.display_name || user.email?.split('@')[0] || 'Hunter',
        role: 'hunter', status: 'active', is_online: true,
        device_id: getDeviceId(),
      })
      if (hostError) throw hostError

      // Andere Spieler per Event in die neue Runde lotsen
      const { error: eventError } = await supabase.from('game_events').insert({
        lobby_id: id, event_type: 'play_again',
        actor_id: myOld?.id, metadata: { new_lobby_id: newLobby.id, created_by: user.id },
      })
      if (eventError) throw eventError

      navigate(`/lobby/${newLobby.id}`)
    } catch (e) {
      console.error('[Results] Nochmal spielen fehlgeschlagen:', e.message)
      if (newLobbyId) {
        await supabase.from('lobby_players').delete().eq('lobby_id', newLobbyId)
        await supabase.from('lobby_settings').delete().eq('lobby_id', newLobbyId)
        await supabase.from('lobbies').delete().eq('id', newLobbyId)
      }
      setRematchError(t('results.rematch.error', 'Die neue Runde konnte nicht gestartet werden. Bitte erneut versuchen.'))
    }
    finally { setReplaying(false) }
  }

  // Realtime: andere Spieler übernehmen die neue Runde automatisch
  useEffect(() => {
    if (!id) return
    const ch = supabase.channel(`results-again-${id}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'game_events', filter: `lobby_id=eq.${id}`,
      }, async ({ new: ev }) => {
        if (!ev || ev.event_type !== 'play_again' || rematchJoinedRef.current) return
        // Der Host hat die Lobby selbst erstellt – kein erneutes Beitreten nötig
        const currentUser = userRef.current
        if (ev.metadata?.created_by === currentUser?.id) return
        const newId = ev.metadata?.new_lobby_id
        if (!newId || !currentUser) return
        try {
          const { data: existing, error: lookupError } = await supabase.from('lobby_players')
            .select('id').eq('lobby_id', newId).eq('user_id', currentUser.id).maybeSingle()
          if (lookupError) throw lookupError
          if (!existing) {
            const myOld = playersRef.current.find(p => p.user_id === currentUser.id)
            const { error: joinError } = await supabase.from('lobby_players').insert({
              lobby_id: newId, user_id: currentUser.id,
              display_name: myOld?.display_name || currentUser.email?.split('@')[0] || 'Runner',
              role: 'runner', status: 'active', is_online: true,
              device_id: getDeviceId(),
            })
            if (joinError && joinError.code !== '23505') throw joinError
          }
          rematchJoinedRef.current = true
          navigate(`/lobby/${newId}`)
        } catch (e) { console.error('[Results] Auto-Beitritt fehlgeschlagen:', e.message) }
      })
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [id, navigate])

  // Karte initialisieren wenn Replay-Tab geöffnet wird
  useEffect(() => {
    if (tab !== 'replay' || !mapContainer.current || mapRef.current) return

    function buildMap(styleUrl) {
      const map = new maplibregl.Map({
        container: mapContainer.current,
        style: styleUrl,
        center: [10.0, 51.5], zoom: 13,
        attributionControl: false,
      })
      // Ref sofort setzen (nicht erst bei 'load') – sonst kann das Map-Objekt
      // bei schnellem Tab-Wechsel vor dem Laden nie sauber aufgeräumt werden
      mapRef.current = map

      map.on('style.error', () => {
        const styles = getMapStyles()
        const next = mapStyleIdx.current + 1
        if (next < styles.length) {
          mapStyleIdx.current = next
          try { map.remove() } catch {}
          mapRef.current = null
          buildMap(styles[next])
        }
      })

      map.on('load', () => {
        // Wichtig bei Karten in flex/tab-Containern: Größe neu berechnen,
        // sonst bleibt der Canvas manchmal bei 0px hängen (unsichtbare Karte)
        map.resize()
        setReplayReady(true)

        const playerList = players.filter(p => routeData[p.id]?.pts.length > 0)
        if (!playerList.length) return

        let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity

        // Track bounds are used to frame every route in the map.
        playerList.forEach((player) => {
          routeData[player.id].pts.forEach(pt => {
            if (pt.lng < minLng) minLng = pt.lng; if (pt.lng > maxLng) maxLng = pt.lng
            if (pt.lat < minLat) minLat = pt.lat; if (pt.lat > maxLat) maxLat = pt.lat
          })
        })

        playerList.forEach((player, idx) => {
          const coords = routeData[player.id].pts.map(pt => [pt.lng, pt.lat])
          const colorIndex = players.findIndex(p => p.id === player.id)
          const color = PLAYER_COLORS[colorIndex % PLAYER_COLORS.length]

          if (coords.length > 1) {
            const routeSource = {
              type: 'geojson',
              data: { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } },
            }
            map.addSource(`route-${player.id}`, {
              ...routeSource,
            })
            replayRoutesRef.current[player.id] = { source: map.getSource(`route-${player.id}`), points: routeData[player.id].pts }
            // Weißer Untergrund für Kontrast (Linie sonst auf hellen Karten schwer sichtbar)
            map.addLayer({
              id: `route-outline-${player.id}`, type: 'line', source: `route-${player.id}`,
              paint: { 'line-color': '#ffffff', 'line-width': player.role === 'hunter' ? 6 : 5, 'line-opacity': 0.8 },
            })
            map.addLayer({
              id: `route-line-${player.id}`, type: 'line', source: `route-${player.id}`,
              paint: {
                'line-color': color,
                'line-width': player.role === 'hunter' ? 3.5 : 3,
                'line-opacity': 0.85,
                'line-dasharray': [1],
              },
            })
          }

          if (coords.length > 0) {
            const startEl = document.createElement('div')
            startEl.style.cssText = `width:18px;height:18px;border-radius:50%;background:${color};border:2px solid white;box-shadow:0 1px 4px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;color:white;font:700 9px sans-serif;`
            startEl.textContent = 'S'
            new maplibregl.Marker({ element: startEl }).setLngLat(coords[0]).addTo(map)
          }

          const first = coords[0]
          const last = coords[coords.length - 1]
          if (first) {
            const endEl = document.createElement('div')
            endEl.style.cssText = `
              background:${color};color:white;border:3px solid white;
              border-radius:50%;width:34px;height:34px;
              display:flex;align-items:center;justify-content:center;
              font-size:13px;font-weight:900;box-shadow:0 2px 8px rgba(0,0,0,.4);
              font-family:-apple-system,sans-serif;
            `
            endEl.textContent = (player.display_name || '?')[0].toUpperCase()
            // Popup über setDOMContent bauen (nicht setHTML) – display_name ist
            // Nutzereingabe und darf kein HTML/JS ausführen (XSS).
            const popup = new maplibregl.Popup({ offset: 20, closeButton: false })
            const box = document.createElement('div')
            const strong = document.createElement('strong')
            strong.textContent = player.display_name || '?'
            const roleSpan = document.createElement('span')
            roleSpan.style.cssText = 'font-size:11px;color:#666'
            roleSpan.textContent = player.role === 'hunter' ? t('results.status.hunter') : t('results.status.runner')
            box.appendChild(strong); box.appendChild(document.createElement('br')); box.appendChild(roleSpan)
            popup.setDOMContent(box)
            const marker = new maplibregl.Marker({ element: endEl }).setLngLat(first).setPopup(popup).addTo(map)
            replayMarkersRef.current[player.id] = { marker, points: routeData[player.id].pts }
          }
        })

        if (minLng < Infinity) {
          if (maxLng - minLng < 0.0001 && maxLat - minLat < 0.0001) {
            map.setCenter([(minLng + maxLng) / 2, (minLat + maxLat) / 2])
            map.setZoom(16)
          } else {
            map.fitBounds([[minLng, minLat], [maxLng, maxLat]], {
              padding: { top: 60, bottom: 60, left: 40, right: 40 },
              maxZoom: 17, duration: 0,
            })
          }
        }
      })
    }

    buildMap(getMapStyles()[0])

    return () => {
      if (mapRef.current) { try { mapRef.current.remove() } catch {} mapRef.current = null }
      replayMarkersRef.current = {}
      replayRoutesRef.current = {}
      setReplayReady(false)
    }
  }, [tab, routeData, players])

  if (loading) return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--md-background)' }}>
      <div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor: 'var(--md-primary)' }} />
    </div>
  )
  if (loadError) return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-6 text-center" style={{ background:'var(--md-background)' }}>
      <p role="alert" className="m3-body-medium" style={{ color:'var(--md-on-surface-variant)' }}>{loadError}</p>
      <button type="button" onClick={() => setLoadAttempt(value => value + 1)} className="m3-btn m3-btn-tonal min-h-11 px-5">
        {t('results.load.retry')}
      </button>
    </div>
  )

  const startEvent = events.filter(e => e.event_type === 'game_started').reduce((first, event) =>
    !first || Date.parse(event.created_at) < Date.parse(first.created_at) ? event : first, null)
  const endEvent = events.filter(e => e.event_type === 'game_ended').reduce((last, event) =>
    !last || Date.parse(event.created_at) > Date.parse(last.created_at) ? event : last, null)
  const reason     = endEvent?.metadata?.reason
  const huntersWin = reason === 'all_caught'
  const runnersWin = reason === 'time_limit'
  const duration   = startEvent && endEvent
    ? Date.parse(endEvent.created_at) - Date.parse(startEvent.created_at) : null
  const validDuration = Number.isFinite(duration) && duration >= 0 ? duration : null

  const catchEvents = events.filter(e => e.event_type === 'player_caught')
  const playerMap   = Object.fromEntries(players.map(p => [p.id, p]))
  const hasReplay   = history.length > 0

  const winEmoji    = huntersWin ? '🎯' : runnersWin ? '🏃' : '🏁'
  const winTitle    = huntersWin ? t('results.hunters.win') : runnersWin ? t('results.runners.win') : t('results.ended')
  const winSub      = reason === 'all_caught' ? t('results.all.caught')
                    : reason === 'time_limit'  ? t('results.time.limit')
                    : reason === 'host_ended'  ? t('results.host.ended')
                    : lobby?.name || ''
  const winBg       = huntersWin ? 'var(--md-error-container)' : runnersWin ? 'var(--md-primary-container)' : 'var(--md-surface-container)'
  const winText     = huntersWin ? 'var(--md-on-error-container)' : runnersWin ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)'

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--md-background)' }}>

      {/* Top App Bar */}
      <div className="pt-safe px-2 flex items-center gap-1 border-b flex-shrink-0"
           style={{ background: 'var(--md-surface)', borderColor: 'var(--md-outline-variant)' }}>
        <button onClick={() => navigate('/dashboard', { replace: true })}
          className="w-12 h-12 flex items-center justify-center rounded-full"
          style={{ color: 'var(--md-on-surface-variant)' }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <h1 className="flex-1 text-center m3-title-large py-3" style={{ color: 'var(--md-on-surface)' }}>
          {lobby?.name || t('results.title')}
        </h1>
        <div className="w-12" />
      </div>

      {/* Tabs */}
      <div className="flex border-b flex-shrink-0"
           style={{ background: 'var(--md-surface)', borderColor: 'var(--md-outline-variant)' }}>
        {[['results', t('results.results')], hasReplay ? ['replay', t('results.replay')] : null].filter(Boolean).map(([tabId, label]) => (
          <button key={tabId} onClick={() => setTab(tabId)}
            className="flex-1 py-3 m3-label-large border-b-2 transition-all"
            style={{
              borderColor: tab === tabId ? 'var(--md-primary)' : 'transparent',
              color: tab === tabId ? 'var(--md-primary)' : 'var(--md-on-surface-variant)',
            }}>
            {label}
          </button>
        ))}
      </div>

      {/* ── RESULTS TAB ── */}
      {tab === 'results' && (
        <div className="flex-1 overflow-y-auto">
          <div className="px-4 py-4 space-y-3 pb-10 max-w-sm mx-auto">

            {/* Winner Card */}
            <div className="rounded-[28px] p-6 text-center anim-pop" style={{ background: winBg }}>
              <p className="text-6xl mb-3">{winEmoji}</p>
              <h2 className="m3-headline-medium mb-1" style={{ color: winText }}>{winTitle}</h2>
              <p className="m3-body-medium mb-4" style={{ color: winText, opacity: 0.75 }}>{winSub}</p>
              {validDuration !== null && (
                <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full"
                     style={{ background: 'rgba(0,0,0,0.1)' }}>
                  <span className="m3-label-large" style={{ color: winText }}>⏱ {formatDuration(validDuration)}</span>
                </div>
              )}
            </div>

            {/* Stats Grid */}
            <div className="grid grid-cols-3 gap-2">
              {[
                { icon: '👥', val: players.length, label: t('results.players') },
                { icon: '🎯', val: catchEvents.length, label: t('results.caught') },
                { icon: '⏱',  val: formatDuration(validDuration), label: t('results.duration') },
              ].map(({ icon, val, label }, i) => (
                <div key={label} className="rounded-[20px] p-4 text-center anim-pop"
                     style={{ background: 'var(--md-surface-container-low)', animationDelay: `${i * 60}ms` }}>
                  <p className="text-2xl mb-1">{icon}</p>
                  <p className="m3-title-medium leading-tight" style={{ color: 'var(--md-on-surface)' }}>{val}</p>
                  <p className="m3-label-small mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>{label}</p>
                </div>
              ))}
            </div>

            {/* Spieler */}
            <div className="rounded-[28px] overflow-hidden" style={{ background: 'var(--md-surface-container-low)' }}>
              <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--md-outline-variant)' }}>
                <h3 className="m3-label-large" style={{ color: 'var(--md-on-surface)' }}>{t('results.players')}</h3>
              </div>
              {players.map((p, i) => {
                const si = statusInfo(p, t)
                return (
                <div key={p.id} className="flex items-center gap-3 px-4 py-3"
                     style={{ borderBottom: i < players.length - 1 ? `1px solid var(--md-outline-variant)` : 'none' }}>
                  <div className="w-9 h-9 rounded-full flex items-center justify-center text-white text-sm font-black flex-shrink-0"
                       style={{ background: PLAYER_COLORS[i % PLAYER_COLORS.length] }}>
                    {(p.display_name || '?')[0].toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="m3-label-large truncate" style={{ color: 'var(--md-on-surface)' }}>{p.display_name}</p>
                    <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>
                      {p.role === 'hunter' ? t('results.status.hunter') : t('results.status.runner')}
                      {routeData[p.id]?.dist > 0 && <> · {formatDistance(routeData[p.id].dist)}</>}
                    </p>
                  </div>
                  <span className="m3-label-small px-2.5 py-1 rounded-full font-medium"
                        style={{ background: si.bg, color: si.color }}>
                    {si.text}
                  </span>
                </div>
                )
              })}
            </div>

            {/* Spielverlauf */}
            {events.filter(e => EVENT_CFG[e.event_type]).length > 0 && (
              <div className="rounded-[28px] overflow-hidden" style={{ background: 'var(--md-surface-container-low)' }}>
                <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--md-outline-variant)' }}>
                  <h3 className="m3-label-large" style={{ color: 'var(--md-on-surface)' }}>{t('results.timeline')}</h3>
                </div>
                {events.filter(e => EVENT_CFG[e.event_type]).map((ev, i, arr) => {
                  const cfg    = EVENT_CFG[ev.event_type]
                  const actor  = ev.actor_id  ? playerMap[ev.actor_id]  : null
                  const target = ev.target_id ? playerMap[ev.target_id] : null
                  let sub = ''
                  if (ev.event_type === 'player_caught') sub = t('results.caught.by', { target: target?.display_name || '?', actor: actor?.display_name || '?' })
                  else if (actor) sub = actor.display_name
                  return (
                    <div key={ev.id} className="flex items-center gap-3 px-4 py-3"
                         style={{ borderBottom: i < arr.length - 1 ? `1px solid var(--md-outline-variant)` : 'none' }}>
                      <span className="text-xl flex-shrink-0">{cfg.icon}</span>
                      <div className="flex-1 min-w-0">
                        <p className="m3-label-medium" style={{ color: 'var(--md-on-surface)' }}>{t(cfg.labelKey)}</p>
                        {sub && <p className="m3-body-small truncate" style={{ color: 'var(--md-on-surface-variant)' }}>{sub}</p>}
                      </div>
                      <span className="m3-label-small tabular-nums flex-shrink-0" style={{ color: 'var(--md-outline)' }}>
                        {startEvent && <span className="mr-1">+{formatDuration(Date.parse(ev.created_at) - Date.parse(startEvent.created_at))}</span>}
                        {formatTime(ev.created_at, lang)}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}

            {/* Nochmal spielen – hostet der Anführer neu, andere folgen automatisch */}
            {isHost ? (
              <>
              {rematchError && <p role="alert" className="m3-body-small mb-2 text-center" style={{ color: 'var(--md-error)' }}>{rematchError}</p>}
              <button onClick={startAgain} disabled={replaying || !settings}
                className="m3-btn m3-btn-tonal w-full py-4 text-base">
                {replaying
                  ? <span className="flex items-center justify-center gap-2">
                      <div className="w-4 h-4 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor: 'var(--md-primary)' }} />
                      {t('results.again.loading')}
                    </span>
                  : <span className="flex items-center justify-center gap-2">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M20 9a8 8 0 10-1.2 4.2M20 4v5h-5" />
                      </svg>
                      {t('results.again')}
                    </span>}
              </button>
              </>
            ) : (
              <p className="m3-body-small text-center" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('results.again.hint')}
              </p>
            )}

            <button onClick={() => navigate('/dashboard', { replace: true })}
              className="m3-btn m3-btn-filled w-full py-4 text-base">
              {t('results.back')}
            </button>
          </div>
        </div>
      )}

      {/* ── REPLAY TAB ── */}
      {tab === 'replay' && (
        <div className="flex-1 flex flex-col">
          {/* Legende – Farbe + Distanz pro Spieler */}
          <div className="px-4 py-2 flex gap-2 overflow-x-auto flex-shrink-0 border-b"
               style={{ background: 'var(--md-surface)', borderColor: 'var(--md-outline-variant)' }}>
            {players.filter(p => routeData[p.id]?.pts.length).map(p => {
              const i = players.findIndex(player => player.id === p.id)
              const dist = routeData[p.id]?.dist
              return (
                <div key={p.id} className="flex items-center gap-1.5 flex-shrink-0 rounded-full px-2.5 py-1"
                     style={{ background: 'var(--md-surface-container)' }}>
                  <div className="w-2.5 h-2.5 rounded-full" style={{ background: PLAYER_COLORS[i % PLAYER_COLORS.length] }} />
                  <span className="m3-label-small" style={{ color: 'var(--md-on-surface-variant)' }}>{p.display_name}</span>
                  {dist > 0 && (
                    <span className="m3-label-small font-semibold tabular-nums"
                          style={{ color: PLAYER_COLORS[i % PLAYER_COLORS.length] }}>
                      {formatDistance(dist)}
                    </span>
                  )}
                </div>
              )
            })}
          </div>

          {replayRange && <div className="px-4 py-3 border-b flex-shrink-0" style={{ background:'var(--md-surface)', borderColor:'var(--md-outline-variant)' }}>
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => {
                if (replayTime >= replayRange.end) setReplayTime(replayRange.start)
                setReplayPlaying(value => !value)
              }} disabled={replayRange.end <= replayRange.start}
                className="m3-btn m3-btn-tonal min-h-10 flex-shrink-0 px-4 disabled:opacity-50">
                {replayPlaying ? t('results.replay.pause') : t('results.replay.play')}
              </button>
              <div className="min-w-0 flex-1">
                <input type="range" min={replayRange.start} max={Math.max(replayRange.end, replayRange.start + 1)} step="1000"
                  value={currentReplayTime} onChange={event => { setReplayPlaying(false); setReplayTime(Number(event.target.value)) }}
                  aria-label={t('results.replay.position')} className="w-full accent-[var(--md-primary)]" />
                <div className="flex justify-between gap-2 tabular-nums">
                  <span className="m3-label-small" style={{ color:'var(--md-on-surface-variant)' }}>{formatTime(replayRange.start, lang)}</span>
                  <span className="m3-label-small" style={{ color:'var(--md-on-surface-variant)' }}>{formatTime(replayRange.end, lang)}</span>
                </div>
              </div>
            </div>
          </div>}

          {/* Karte */}
          <div ref={mapContainer} className="flex-1 relative" style={{ minHeight: 0 }}>
            {!replayReady && (
              <div className="absolute inset-0 flex items-center justify-center"
                   style={{ background: 'var(--md-surface-container-low)' }}>
                <div className="text-center">
                  <div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin mx-auto mb-3"
                       style={{ borderColor: 'var(--md-primary)' }} />
                  <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>{t('results.loading')}</p>
                </div>
              </div>
            )}
          </div>

          {/* Info */}
          <div className="px-4 py-3 flex-shrink-0 border-t"
               style={{ background: 'var(--md-surface)', borderColor: 'var(--md-outline-variant)' }}>
            <p className="m3-body-small text-center" style={{ color: 'var(--md-on-surface-variant)' }}>
              {replayRange ? `${formatDuration(currentReplayTime - replayRange.start)} · ${formatTime(new Date(currentReplayTime).toISOString(), lang)}` : t('results.replay.empty')}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
