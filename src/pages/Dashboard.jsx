import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import useAuth from '../hooks/useAuth'
import { PENDING_JOIN_KEY } from '../lib/constants'
import { getDeviceId } from '../lib/device'
import Settings from './Settings'
import FriendsPanel from '../components/FriendsPanel'
import Leaderboard from '../components/Leaderboard'
import { useTranslation } from '../lib/i18n'
import { useInbox } from '../context/InboxContext'

function generateCode() {
  // Kryptografisch zufälliger 6-Zeichen-Code statt Math.random
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  const arr = new Uint32Array(6)
  if (crypto?.getRandomValues) crypto.getRandomValues(arr)
  else for (let i = 0; i < 6; i++) arr[i] = Math.floor(Math.random() * 0xFFFFFFFF)
  return Array.from(arr, n => chars[n % chars.length]).join('')
}

export default function Dashboard() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { user, profile, updateProfile, signOut } = useAuth()
  const inbox = useInbox()

  const [view,      setView]      = useState('home')
  const [lobbyName, setLobbyName] = useState('')
  const [myName,    setMyName]    = useState('')
  const [createMode, setCreateMode] = useState('standard') // 'standard' | 'short_range'
  const [joinCode,  setJoinCode]  = useState('')
  const [joinName,  setJoinName]  = useState('')
  const [loading,   setLoading]   = useState(false)
  const [error,     setError]     = useState('')

  const [showNameEdit, setShowNameEdit] = useState(false)
  const [newName,      setNewName]      = useState('')
  const [newUsername,  setNewUsername]  = useState('')
  const [nameLoading,  setNameLoading]  = useState(false)
  const [nameError,    setNameError]    = useState('')

  const [showQR,  setShowQR]  = useState(false)
  const [qrError, setQrError] = useState('')
  const videoRef  = useRef(null)
  const scanRef   = useRef(null)
  const streamRef = useRef(null)

  // Username mit generischem Fallback („Spieler")…
  const username = profile?.display_name?.trim() || profile?.username?.trim() || user?.email?.split('@')[0]?.trim() || t('dash.default.name')
  // …aber als Join-/Create-Name IMMER nur den echten Namen verwenden.
  // Sonst wird der Platzhalter als display_name gespeichert, wenn das
  // Profil noch nicht geladen ist.
  const autoName = profile?.display_name?.trim() || profile?.username?.trim() || user?.email?.split('@')[0]?.trim() || ''

  // Profil lädt asynchron nach: solange das Namensfeld noch leer oder nur
  // der generische Platzhalter ist, auf den echten Namen nachziehen.
  useEffect(() => {
    if (!autoName) return
    setJoinName(prev => (!prev || prev === t('dash.default.name') ? autoName : prev))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoName])

  // ── Aktive Lobby wiederfinden ──────────────────────────────
  // Falls die App geschlossen/neu geöffnet wurde, während man noch
  // Mitglied einer laufenden Lobby ist, wird das hier erkannt und
  // ein Banner zum direkten Zurückkehren angezeigt.
  const [showSettings, setShowSettings] = useState(false)
  const [activeLobby,  setActiveLobby]  = useState(null)
  const [stats,        setStats]        = useState(null)
  useEffect(() => {
    if (!user) return
    async function checkActiveLobby() {
      const { data: membership } = await supabase
        .from('lobby_players').select('lobby_id, id').eq('user_id', user.id)
      if (!membership?.length) return
      const lobbyIds = membership.map(m => m.lobby_id)
      const { data: lobbies } = await supabase
        .from('lobbies').select('*').in('id', lobbyIds).in('status', ['waiting', 'active'])
        .order('updated_at', { ascending: false }).limit(1)
      if (!lobbies?.[0]) return
      const lobby = lobbies[0]
      // Zombie-Check: Lobby darf nicht älter als 12h sein.
      // Ältere 'active'-Lobbys sind höchstwahrscheinlich abgestürzte Spiele
      // die nie ordentlich beendet wurden – diese nicht anzeigen.
      const ageHours = (Date.now() - new Date(lobby.updated_at).getTime()) / 3600000
      if (ageHours > 12) return
      setActiveLobby(lobby)
      // Rejoin: sofort als online markieren, damit man in der Spielerliste
      // nicht mehr als "Offline" angezeigt wird, bevor man die Lobby betritt.
      const myRow = membership.find(m => m.lobby_id === lobby.id)
      if (myRow) supabase.from('lobby_players').update({ is_online: true }).eq('id', myRow.id)
    }
    checkActiveLobby()
  }, [user])

  // Einstellungen-Sheet per Escape schließen (Desktop – Nutzer nie einsperren)
  useEffect(() => {
    if (!showSettings) return
    const onKey = e => { if (e.key === 'Escape') setShowSettings(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showSettings])

  // ── Eigene Statistik ─────────────────────────────────────────
  // Spiele/Siege/Fänge/Gefangen aus abgeschlossenen Lobbys + Events.
  // actor_id/target_id in game_events sind lobby_players-Zeilen-IDs,
  // deshalb werden die eigenen Zeilen-IDs zum Zuordnen gesammelt.
  useEffect(() => {
    if (!user) return
    let cancelled = false
    async function loadStats() {
      try {
        const { data: myRows } = await supabase
          .from('lobby_players').select('id, lobby_id, role').eq('user_id', user.id)
        if (cancelled) return
        if (!myRows?.length) { setStats({ games: 0, wins: 0, catches: 0, caught: 0 }); return }

        const lobbyIds   = [...new Set(myRows.map(r => r.lobby_id))]
        const myRowIds   = new Set(myRows.map(r => r.id))
        const roleByLobby = {}
        myRows.forEach(r => { if (!(r.lobby_id in roleByLobby)) roleByLobby[r.lobby_id] = r.role })

        const [lobRes, evRes] = await Promise.all([
          supabase.from('lobbies').select('id').in('id', lobbyIds).eq('status', 'finished'),
          supabase.from('game_events')
            .select('lobby_id, event_type, actor_id, target_id, metadata')
            .in('lobby_id', lobbyIds),
        ])
        if (cancelled) return

        const finishedIds = new Set((lobRes.data || []).map(l => l.id))
        const reasonByLobby = {}
        ;(evRes.data || []).forEach(ev => {
          if (ev.event_type === 'game_ended' && finishedIds.has(ev.lobby_id)) {
            reasonByLobby[ev.lobby_id] = ev.metadata?.reason
          }
        })

        let wins = 0
        finishedIds.forEach(id => {
          const role   = roleByLobby[id]
          const reason = reasonByLobby[id]
          if ((role === 'hunter' && reason === 'all_caught') || (role === 'runner' && reason === 'time_limit')) wins++
        })

        const catches = (evRes.data || []).filter(ev => ev.event_type === 'player_caught' && finishedIds.has(ev.lobby_id) && myRowIds.has(ev.actor_id)).length
        const caught  = (evRes.data || []).filter(ev => ev.event_type === 'player_caught' && finishedIds.has(ev.lobby_id) && myRowIds.has(ev.target_id)).length

        setStats({ games: finishedIds.size, wins, catches, caught })
      } catch {
        if (!cancelled) setStats({ games: 0, wins: 0, catches: 0, caught: 0 })
      }
    }
    loadStats()
    return () => { cancelled = true }
  }, [user])

  // QR-Scanner via useEffect – startet NACH dem Render des Video-Elements
  useEffect(() => {
    if (!showQR) return
    let cancelled = false

    async function setup() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        if (!('BarcodeDetector' in window)) {
          setQrError(t('dash.qr.unsupported'))
          return
        }
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] })
        scanRef.current = setInterval(async () => {
          if (!videoRef.current || videoRef.current.readyState < 2) return
          try {
            const codes = await detector.detect(videoRef.current)
            if (!codes.length) return
            const raw = codes[0].rawValue
            const m = raw.match(/\/join\/([A-Z0-9]{6})/i) || raw.match(/^([A-Z0-9]{6})$/i)
            const code = (m?.[1] || '').toUpperCase()
            if (code.length === 6) {
              closeScanner()
              setJoinCode(code)
              setJoinName(autoName)
              setView('join')
            }
          } catch {}
        }, 400)
      } catch {
        if (!cancelled) {
          setQrError(t('dash.qr.denied'))
          setShowQR(false)
        }
      }
    }

    setup()
    return () => {
      cancelled = true
      if (scanRef.current) { clearInterval(scanRef.current); scanRef.current = null }
      if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null }
    }
  }, [showQR])

  function closeScanner() {
    setShowQR(false)
    setQrError('')
  }

  // QR-Code-Beitritt aus URL
  useEffect(() => {
    const pending = localStorage.getItem(PENDING_JOIN_KEY)
    if (pending) {
      localStorage.removeItem(PENDING_JOIN_KEY)
      setJoinCode(pending)
      setJoinName(autoName)
      setView('join')
    }
  }, [])

  async function saveName() {
    const n = newName.trim()
    const handle = newUsername.trim().replace(/^@/, '')
    if (!n || n.length < 2 || n.length > 40 || handle.length < 3 || handle.length > 20 || !/^[A-Za-z0-9_]+$/.test(handle)) {
      setNameError(t('settings.profile.invalid'))
      return
    }
    setNameLoading(true); setNameError('')
    const { error } = await updateProfile({ display_name: n, username: handle })
    if (error) setNameError(error.code === '23505' ? t('settings.profile.taken') : error.code === 'PROFILE_NOT_UPDATED' ? t('settings.profile.update.fail') : error.message)
    else { setShowNameEdit(false); setNewName(n); setNewUsername(handle) }
    setNameLoading(false)
  }

  async function createLobby() {
    const name = myName.trim() || username
    if (!user) { setError(t('dash.err.not.logged')); return }
    setLoading(true); setError('')
    let createdLobbyId = null
    try {
      let code = null
      for (let i = 0; i < 10; i++) {
        const c = generateCode()
        const { data } = await supabase.from('lobbies').select('id').eq('code', c).maybeSingle()
        if (!data) { code = c; break }
      }
      if (!code) throw new Error(t('dash.err.no.code'))
      const { data: lobby, error: e1 } = await supabase
        .from('lobbies')
        .insert({ code, name: `${name}s Lobby`, host_id: user.id, status: 'waiting' })
        .select().single()
      if (e1) throw e1
      createdLobbyId = lobby.id
      const { error: settingsError } = await supabase.from('lobby_settings').insert({ lobby_id: lobby.id })
      if (settingsError) throw settingsError
      const { error: e2 } = await supabase.from('lobby_players').insert({
        lobby_id: lobby.id, user_id: user.id,
        display_name: name, role: 'hunter', status: 'active', is_online: true,
        device_id: getDeviceId(),
      })
      if (e2) throw e2
      // Spielmodus in Settings speichern
      if (createMode === 'short_range') {
        const { data: modeRow, error: modeError } = await supabase.from('lobby_settings').update({
          game_mode: 'short_range',
          gps_interval: 10,
          runner_gps_interval: 10,
        }).eq('lobby_id', lobby.id).select('lobby_id').maybeSingle()
        if (modeError) throw modeError
        if (!modeRow) throw new Error(t('lobby.settings.save.failed', { msg: 'no row updated' }))
      }
      createdLobbyId = null
      navigate(`/lobby/${lobby.id}`)
    } catch (e) {
      if (createdLobbyId) {
        try {
          await supabase.from('lobby_players').delete().eq('lobby_id', createdLobbyId).eq('user_id', user.id)
          await supabase.from('lobby_settings').delete().eq('lobby_id', createdLobbyId)
          await supabase.from('lobbies').delete().eq('id', createdLobbyId)
        } catch {}
      }
      setError(e.message)
    }
    finally { setLoading(false) }
  }

  async function joinLobby() {
    const code = joinCode.trim().toUpperCase()
    const name = joinName.trim()
    if (!code || !name) { setError(t('dash.err.join.required')); return }
    setLoading(true); setError('')
    const did = getDeviceId()
    try {
      const { data: lobby } = await supabase
        .from('lobbies').select('*').eq('code', code).eq('status', 'waiting').maybeSingle()
      if (!lobby) throw new Error(t('dash.err.join.notfound'))
      const { data: existing } = await supabase.from('lobby_players')
        .select('id, device_id').eq('lobby_id', lobby.id).eq('user_id', user.id).maybeSingle()
      if (existing) {
        // Bereits Mitglied: nur hinein, wenn die Zeile diesem Gerät gehört –
        // eine Zeile ohne device_id (Legacy) übernimmt dieses Gerät.
        if (existing.device_id && existing.device_id !== did) {
          setError(t('common.device.other'))
          return
        }
        if (!existing.device_id) {
          const { error } = await supabase.from('lobby_players').update({ device_id: did }).eq('id', existing.id)
          if (error) throw error
        }
        navigate(`/lobby/${lobby.id}`)
        return
      }
      const { error: e } = await supabase.from('lobby_players').insert({
        lobby_id: lobby.id, user_id: user.id,
        display_name: name, role: 'runner', status: 'active', is_online: true,
        device_id: did,
      })
      if (e) throw e
      navigate(`/lobby/${lobby.id}`)
    } catch (e) {
      // 23505 = doppelter Eintrag (gleicher Account in derselben Lobby, z.B.
      // durch einen Race zwischen zwei Geräten) → nur hinein, wenn die Zeile
      // diesem Gerät gehört, sonst gilt die Geräte-Sperre.
      if (e?.code === '23505' && joinCode) {
        const { data: l } = await supabase.from('lobbies')
          .select('id').eq('code', joinCode.trim().toUpperCase()).maybeSingle()
        if (l) {
          const { data: existing } = await supabase.from('lobby_players')
            .select('id, device_id').eq('lobby_id', l.id).eq('user_id', user.id).maybeSingle()
          const ok = existing && (!existing.device_id || existing.device_id === did)
          if (ok) {
            if (existing && !existing.device_id) {
              const { error: deviceError } = await supabase.from('lobby_players').update({ device_id: did }).eq('id', existing.id)
              if (deviceError) { setError(deviceError.message); return }
            }
            navigate(`/lobby/${l.id}`)
            return
          }
        }
      }
      setError(e.message)
    }
    finally { setLoading(false) }
  }

  // ── Join-Ansicht ──────────────────────────────────────────
  // ── Freundesliste ──────────────────────────────────────────
  if (view === 'friends') return (
    <div className="min-h-screen anim-view" style={{ background: 'var(--md-background)' }}>
      {/* Top Bar */}
      <div className="m3-top-bar">
        <button onClick={() => setView('home')}
          className="w-10 h-10 flex items-center justify-center rounded-full hover-tint transition-colors">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface)" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <h1 className="flex-1 text-center m3-title-large" style={{ color: 'var(--md-on-surface)' }}>
          {t('dash.friends.title')}
        </h1>
        <div className="w-10 flex justify-end">
          {inbox.friendRequests > 0 && <span className="rounded-full px-2.5 py-1 m3-label-small tabular-nums"
            style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}>
            {inbox.friendRequests}
          </span>}
        </div>
      </div>

      <div className="px-4 py-5 space-y-5 max-w-lg mx-auto">
        <FriendsPanel />
      </div>
    </div>
  )

  if (view === 'leaderboard') return <Leaderboard onBack={() => setView('home')} />

  if (view === 'join') return (
    <div className="min-h-screen anim-view" style={{ background: 'var(--md-background)' }}>
      {/* Top Bar */}
      <div className="m3-top-bar">
        <button onClick={() => { setView('home'); setError('') }}
          className="w-10 h-10 flex items-center justify-center rounded-full hover-tint transition-colors">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface)" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <h1 className="flex-1 text-center m3-title-large" style={{ color: 'var(--md-on-surface)' }}>
          {t('dash.join.title')}
        </h1>
        <div className="w-10" />
      </div>

      <div className="px-4 py-6 space-y-4 max-w-sm mx-auto">

        {/* QR Scanner Button */}
        <button onClick={() => { setShowQR(true); setQrError('') }}
          className="m3-btn m3-btn-tonal w-full py-3.5 gap-3">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 16v.01M8 12H4m4 0v4m0-4V8m0 0H4m4 0V4m0 4h4M4 8V4h4M4 16v4h4v-4H4zm12-8h4v4h-4V8zm0 8h4v-2h-4v2z" />
          </svg>
          {t('dash.qr.scan')}
        </button>

        {qrError && (
          <div className="rounded-xl px-4 py-3 m3-body-small"
               style={{ background: 'var(--md-error-container)', color: 'var(--md-on-error-container)' }}>
            {qrError}
          </div>
        )}

        <div className="flex items-center gap-3">
          <div className="flex-1 h-px" style={{ background: 'var(--md-outline-variant)' }} />
          <span className="m3-label-medium" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.qr.or')}</span>
          <div className="flex-1 h-px" style={{ background: 'var(--md-outline-variant)' }} />
        </div>

        {/* Code-Eingabe */}
        <div className="rounded-[28px] p-5 space-y-3"
             style={{ background: 'var(--md-surface-container-low)' }}>
          <input type="text" value={joinCode}
            onChange={e => setJoinCode(e.target.value.toUpperCase())}
            maxLength={6} placeholder={t('dash.code.hint')}
            className="w-full text-center text-3xl font-mono tracking-widest py-4 rounded-2xl outline-none border-2 transition-colors font-bold"
            style={{
              background: 'var(--md-surface)',
              borderColor: joinCode.length === 6 ? 'var(--md-primary)' : 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          />
          <input type="text" value={joinName}
            onChange={e => setJoinName(e.target.value)}
            placeholder={t('dash.name.hint')}
            className="w-full py-3.5 px-4 rounded-2xl outline-none border transition-colors m3-body-large"
            style={{
              background: 'var(--md-surface)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          />
        </div>

        {error && (
          <div className="rounded-2xl px-4 py-3 m3-body-small"
               style={{ background: 'var(--md-error-container)', color: 'var(--md-on-error-container)' }}>
            {error}
          </div>
        )}

        <button onClick={joinLobby}
          disabled={loading || joinCode.length !== 6 || !joinName.trim()}
          className="m3-btn m3-btn-filled w-full py-4 text-base">
          {loading
            ? <span className="flex items-center gap-2"><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />{t('dash.join.loading')}</span>
            : t('dash.join.btn')}
        </button>
      </div>

      {/* QR Scanner Modal */}
      {showQR && (
        <div className="fixed inset-0 bg-black z-50 flex flex-col pt-safe anim-fade">
          <div className="flex items-center justify-between px-4 py-4">
            <span className="text-white font-semibold">{t('dash.qr.scan')}</span>
            <button onClick={closeScanner}
              className="w-9 h-9 bg-white/20 rounded-full flex items-center justify-center text-white">✕</button>
          </div>
          <div className="flex-1 relative">
            <video ref={videoRef} className="w-full h-full object-cover" playsInline muted />
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="w-60 h-60 relative">
                {['top-0 left-0 border-t-4 border-l-4 rounded-tl-2xl',
                  'top-0 right-0 border-t-4 border-r-4 rounded-tr-2xl',
                  'bottom-0 left-0 border-b-4 border-l-4 rounded-bl-2xl',
                  'bottom-0 right-0 border-b-4 border-r-4 rounded-br-2xl'].map((c, i) => (
                  <div key={i} className={`absolute w-10 h-10 border-white ${c}`} />
                ))}
              </div>
            </div>
          </div>
          <div className="px-6 py-6 pb-safe text-center">
            <p className="text-white/60 text-sm">{qrError || t('dash.qr.aim')}</p>
          </div>
        </div>
      )}
    </div>
  )

  // ── Home-Ansicht ──────────────────────────────────────────
  return (
    <div className="min-h-screen pb-8 anim-view" style={{ background: 'var(--md-background)' }}>

      {/* Top App Bar */}
      <div className="pt-safe px-4 pb-4 flex items-center justify-between"
           style={{ background: 'var(--md-surface)' }}>
        <div className="pt-3 flex-1 min-w-0">
          <p className="m3-label-medium" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.welcome')}</p>
          <button onClick={() => { setNewName(profile?.display_name || username); setNewUsername(profile?.username || ''); setNameError(''); setShowNameEdit(true) }}
            className="flex items-center gap-2 min-w-0 mt-0.5">
            <span className="m3-headline-small truncate" style={{ color: 'var(--md-on-surface)' }}>{username}</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2"
              className="flex-shrink-0">
              <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </button>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <div className="relative">
            <button onClick={() => setView('friends')} aria-label={t('dash.friends.title')}
              className="w-12 h-12 rounded-full flex items-center justify-center transition-transform active:scale-95 hover-tint"
              style={{ background: 'var(--md-surface-container)', boxShadow: '0 1px 2px rgba(0,0,0,.08)' }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"/>
              </svg>
            </button>
            {(inbox.friendRequests + inbox.inviteCount) > 0 && (
              <span aria-label={t('dash.friends.badge')}
                className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center text-[10px] font-black border-2"
                style={{ background: 'var(--md-error)', color: '#fff', borderColor: 'var(--md-surface)' }}>
                {Math.min(inbox.friendRequests + inbox.inviteCount, 9)}{(inbox.friendRequests + inbox.inviteCount) > 9 ? '+' : ''}
              </span>
            )}
          </div>
          <button onClick={() => setShowSettings(true)} aria-label={t('dash.settings')}
            className="w-12 h-12 rounded-full flex items-center justify-center transition-transform active:scale-95 hover-tint"
            style={{ background: 'var(--md-surface-container)', boxShadow: '0 1px 2px rgba(0,0,0,.08)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
            </svg>
          </button>
          <button onClick={signOut} aria-label={t('dash.logout')}
            className="w-12 h-12 rounded-full flex items-center justify-center transition-transform active:scale-95 hover-tint"
            style={{ background: 'var(--md-surface-container)', boxShadow: '0 1px 2px rgba(0,0,0,.08)' }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
            </svg>
          </button>
        </div>
      </div>

      <div className="px-4 pt-6 space-y-3 max-w-sm mx-auto">

        {/* Aktive Lobby wiederfinden */}
        {activeLobby && (
          <button onClick={() => navigate(activeLobby.status === 'active' ? `/game/${activeLobby.id}` : `/lobby/${activeLobby.id}`)}
            className="w-full rounded-[28px] p-4 flex items-center gap-3.5 text-left transition-transform active:scale-[0.98] anim-pop"
            style={{
              background: 'var(--md-surface)',
              border: '1px solid var(--md-outline-variant)',
              boxShadow: '0 1px 3px rgba(0,0,0,.06)',
            }}>
            <div className="w-11 h-11 rounded-2xl flex items-center justify-center flex-shrink-0"
                 style={{ background: activeLobby.status === 'active' ? 'var(--md-runner-container)' : 'var(--md-surface-container)' }}>
              {activeLobby.status === 'active' ? (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--md-runner)" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 5v14l11-7z" />
                </svg>
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                {activeLobby.status === 'active' && (
                  <span className="w-2 h-2 rounded-full flex-shrink-0 anim-alert-pulse"
                        style={{ background: 'var(--md-runner)' }} />
                )}
                <p className="m3-title-small truncate" style={{ color: 'var(--md-on-surface)' }}>
                  {activeLobby.status === 'active' ? t('dash.rejoin.active') : t('dash.rejoin.waiting')}
                </p>
              </div>
              <p className="m3-body-small truncate mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                {activeLobby.name} · {t('dash.code.label')} {activeLobby.code}
              </p>
            </div>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2" className="flex-shrink-0">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {/* Lobby erstellen */}
        <div className="rounded-[28px] p-5" style={{ background: 'var(--md-surface-container-low)' }}>
          <div className="flex items-center gap-3 mb-4">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center"
                 style={{ background: 'var(--md-primary-container)' }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-primary-container)" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
            </div>
            <div>
              <p className="m3-title-medium" style={{ color: 'var(--md-on-surface)' }}>{t('dash.create.title')}</p>
              <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.create.sub')}</p>
            </div>
          </div>
          {/* Modus-Auswahl – Segmented Control */}
          <div className="flex rounded-2xl p-1 mb-4" style={{background:'var(--md-surface-container)'}}>
            {[
              {id:'standard',    icon:'🗺️', label:t('dash.mode.standard')},
              {id:'short_range', icon:'📡', label:t('dash.mode.radar')},
            ].map(m => (
              <button key={m.id} onClick={()=>setCreateMode(m.id)}
                className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl transition-all text-sm font-medium"
                style={{
                  background: createMode===m.id ? 'var(--md-surface)' : 'transparent',
                  color: createMode===m.id ? 'var(--md-primary)' : 'var(--md-on-surface-variant)',
                  boxShadow: createMode===m.id ? '0 1px 3px rgba(0,0,0,.1)' : 'none',
                }}>
                <span>{m.icon}</span>
                <span>{m.label}</span>
              </button>
            ))}
          </div>
          <input type="text" value={myName} onChange={e => setMyName(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && createLobby()}
            placeholder={t('dash.create.name', { name: username })}
            className="w-full px-4 py-3.5 rounded-2xl mb-3 m3-body-large outline-none border transition-colors"
            style={{
              background: 'var(--md-surface)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          />
          {error && view === 'home' && (
            <div className="rounded-2xl px-4 py-3 mb-3 m3-body-small"
                 style={{ background: 'var(--md-error-container)', color: 'var(--md-on-error-container)' }}>
              {error}
            </div>
          )}
          <button onClick={createLobby} disabled={loading}
            className="m3-btn m3-btn-filled w-full py-3.5 text-base">
            {loading
              ? <span className="flex items-center gap-2"><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />{t('dash.create.loading')}</span>
              : t('dash.create.btn')}
          </button>
        </div>

        {/* Divider */}
        <div className="flex items-center gap-3 py-1">
          <div className="flex-1 h-px" style={{ background: 'var(--md-outline-variant)' }} />
          <span className="m3-label-medium" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.or')}</span>
          <div className="flex-1 h-px" style={{ background: 'var(--md-outline-variant)' }} />
        </div>

        {/* Lobby beitreten */}
        <button
          onClick={() => { setView('join'); setError(''); setJoinName(autoName) }}
          className="w-full rounded-[28px] p-5 flex items-center gap-4 text-left active:scale-[0.98] transition-transform"
          style={{ background: 'var(--md-surface-container-low)' }}>
          <div className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0"
               style={{ background: 'var(--md-secondary-container)' }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-secondary-container)" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1" />
            </svg>
          </div>
          <div className="flex-1">
            <p className="m3-title-medium" style={{ color: 'var(--md-on-surface)' }}>{t('dash.join.title')}</p>
            <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.join.sub')}</p>
          </div>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>

        {/* Meine Statistik */}
        {stats && (
          <div className="rounded-[28px] p-5 anim-view"
               style={{ background: 'var(--md-surface-container-low)', animationDelay: '80ms', animationFillMode: 'both' }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="m3-title-medium" style={{ color: 'var(--md-on-surface)' }}>{t('dash.stats.title')}</h3>
              {stats.games > 0 && (
                <span className="m3-label-small px-2.5 py-1 rounded-full font-medium tabular-nums"
                      style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}>
                  {Math.round((stats.wins / stats.games) * 100)}%
                </span>
              )}
            </div>
            {stats.games === 0 ? (
              <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.stats.none')}</p>
            ) : (
              <div className="grid grid-cols-4 gap-2">
                {[
                  { icon: '🎮', val: stats.games,   label: t('dash.stats.games') },
                  { icon: '🏆', val: stats.wins,    label: t('dash.stats.wins') },
                  { icon: '🎯', val: stats.catches, label: t('dash.stats.catches') },
                  { icon: '💀', val: stats.caught,  label: t('dash.stats.caught') },
                ].map(({ icon, val, label }) => (
                  <div key={label} className="rounded-2xl p-2.5 text-center" style={{ background: 'var(--md-surface)' }}>
                    <p className="text-lg leading-none mb-1">{icon}</p>
                    <p className="m3-title-small leading-none" style={{ color: 'var(--md-on-surface)' }}>{val}</p>
                    <p className="m3-label-small mt-1 leading-tight" style={{ color: 'var(--md-on-surface-variant)' }}>{label}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <button type="button" onClick={() => setView('leaderboard')}
          className="w-full rounded-[24px] p-4 flex items-center justify-between text-left transition-transform active:scale-[0.99]"
          style={{ background: 'var(--md-surface-container-low)' }}>
          <span>
            <span className="block m3-title-small" style={{ color: 'var(--md-on-surface)' }}>{t('dash.leaderboard.title')}</span>
            <span className="block mt-1 text-sm" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.leaderboard.teaser')}</span>
          </span>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface-variant)" strokeWidth="2" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>

      </div>

      {/* Name bearbeiten – eigenes Modal statt Inline-Formular in der Top-Bar */}
      {showNameEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 anim-fade"
             style={{ background: 'rgba(0,0,0,0.5)' }}
             onClick={() => { setShowNameEdit(false); setNameError('') }}>
          <div className="w-full max-w-sm rounded-[28px] p-6 anim-pop shadow-2xl"
               style={{ background: 'var(--md-surface-container-low)' }}
               onClick={e => e.stopPropagation()}>
            <h2 className="m3-title-large mb-1" style={{ color: 'var(--md-on-surface)' }}>{t('dash.edit.name')}</h2>
            <p className="m3-body-small mb-4" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.edit.name.sub')}</p>
            <label className="mb-3 block">
              <span className="m3-label-large mb-1.5 block" style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.displayName')}</span>
              <input autoFocus value={newName} onChange={e => setNewName(e.target.value)} maxLength={40}
                placeholder={username} className="w-full px-4 py-3 rounded-2xl m3-body-large outline-none border-2 transition-colors"
                style={{ background: 'var(--md-surface)', borderColor: nameError ? 'var(--md-error)' : 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }} />
            </label>
            <label className="block">
              <span className="m3-label-large mb-1.5 block" style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.friendUsername')}</span>
              <input value={newUsername} onChange={e => setNewUsername(e.target.value.replace(/^@/, ''))} maxLength={20}
                placeholder={t('auth.friendUsername.hint')} autoComplete="username"
                className="w-full px-4 py-3 rounded-2xl m3-body-large outline-none border-2 transition-colors"
                style={{ background: 'var(--md-surface)', borderColor: nameError ? 'var(--md-error)' : 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }} />
              <span className="mt-1 block text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.friendUsername.note')}</span>
            </label>
            {nameError && <p className="m3-body-small mt-2" style={{ color: 'var(--md-error)' }}>{nameError}</p>}
            <div className="mt-5 flex gap-3">
              <button onClick={() => { setShowNameEdit(false); setNameError('') }}
                className="m3-btn m3-btn-outlined flex-1 py-3">{t('dash.edit.cancel')}</button>
              <button onClick={saveName} disabled={nameLoading}
                className="m3-btn m3-btn-filled flex-1 py-3">
                {nameLoading ? '…' : t('dash.edit.save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Einstellungen – auf der Website wie in der App; in der App mit App-Sektion */}
      {showSettings && <Settings onClose={() => setShowSettings(false)} />}
    </div>
  )
}
