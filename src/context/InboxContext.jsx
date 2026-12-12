import { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import useAuth from '../hooks/useAuth'
import useFriends from '../hooks/useFriends'
import { getDeviceId } from '../lib/device'
import { notify } from '../lib/notify'
import { useTranslation } from '../lib/i18n'

// Globaler "Posteingang": bündelt die Freunde-Daten (Freundes-Liste, damit
// Badge + FriendsPanel DIESELBE Instanz/Subscription nutzen) und die
// Lobby-Einladungen. Liefert Badge-Zähler, send/accept/decline und das
// globale Annehmen/Ablehnen-Popup für echte Lobby-Einladungen.
const InboxContext = createContext(null)

export function useInbox() {
  const v = useContext(InboxContext)
  if (!v) throw new Error('useInbox must be used within InboxProvider')
  return v
}

export function InboxProvider({ children }) {
  const { user, profile } = useAuth()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const friends = useFriends() // EINE Instanz – Badge + FriendsPanel teilen sie sich

  // ── Lobby-Einladungen ─────────────────────────────────────
  const [invites, setInvites] = useState([])      // ausstehende Einladungen (hydrated)
  const [activeInvite, setActiveInvite] = useState(null) // das aktuell angezeigte Popup
  const [inviteActionBusy, setInviteActionBusy] = useState(false)
  const [inviteActionError, setInviteActionError] = useState('')
  const invitesRef = useRef([])
  useEffect(() => { invitesRef.current = invites }, [invites])
  const seenInviteIdsRef = useRef(new Set())
  // t aus dem Context ist bei JEDEM Render eine neue Funktion – darf deshalb
  // nicht in Effect-Deps landen (sonst Endlosschleife). Immer übers Ref lesen.
  const tRef = useRef(t)
  useEffect(() => { tRef.current = t })

  const hydrate = useCallback(async (row) => {
    const [lRes, fRes] = await Promise.all([
      supabase.from('lobbies').select('code, name, status, host_id').eq('id', row.lobby_id).maybeSingle(),
      supabase.from('profiles').select('username, display_name').eq('id', row.from_user_id).maybeSingle(),
    ])
    return {
      ...row,
      lobbyCode: lRes.data?.code,
      lobbyName: lRes.data?.name || '…',
      lobbyStatus: lRes.data?.status,
      fromName: fRes.data?.display_name || fRes.data?.username || '…',
    }
  }, [])

  // Erstladen + Realtime für eingehende Einladungen
  useEffect(() => {
    if (!user) {
      invitesRef.current = []
      seenInviteIdsRef.current = new Set()
      setInvites([])
      setActiveInvite(null)
      return
    }
    let cancelled = false
    let initialized = false
    invitesRef.current = []
    seenInviteIdsRef.current = new Set()
    setInvites([])
    setActiveInvite(null)
    setInviteActionError('')

    const announce = inv => notify(
      tRef.current('invite.notif.title'),
      tRef.current('invite.notif.body', { name: inv.fromName }),
      { tag: `lobby-invite-${inv.id}`, url: `/lobby/${inv.lobby_id}` },
    )

    async function load() {
      const { data, error } = await supabase.from('lobby_invites')
        .select('id, lobby_id, from_user_id, status, created_at')
        .eq('to_user_id', user.id).eq('status', 'pending').order('created_at', { ascending: false })
      if (cancelled || error) return
      const rows = data || []
      const h = await Promise.all(rows.map(hydrate))
      if (cancelled) return
      const added = initialized ? h.filter(inv => !seenInviteIdsRef.current.has(inv.id)) : []
      h.forEach(inv => seenInviteIdsRef.current.add(inv.id))
      invitesRef.current = h
      setInvites(h)
      setActiveInvite(previous => h.find(inv => inv.id === previous?.id) || added[0] || h[0] || null)
      // Beim ersten Laden bestehende Einladungen nur anzeigen. Bei später
      // nachgeladenen Einladungen dient der Poll als Realtime-Fallback.
      added.forEach(announce)
      initialized = true
    }

    async function receive(row) {
      if (row.status !== 'pending' || seenInviteIdsRef.current.has(row.id)) return
      // Vor dem await markieren, damit Realtime und der Poll dieselbe Zeile
      // nicht gleichzeitig doppelt anzeigen oder melden.
      seenInviteIdsRef.current.add(row.id)
      const inv = await hydrate(row)
      if (cancelled) return
      const next = [inv, ...invitesRef.current.filter(item => item.id !== inv.id)]
      invitesRef.current = next
      setInvites(next)
      setActiveInvite(inv)
      if (initialized) announce(inv)
    }

    load()

    const ch = supabase.channel(`invites-${user.id}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'lobby_invites',
        filter: `to_user_id=eq.${user.id}`,
      }, ({ new: row }) => receive(row))
      .subscribe()

    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, 20000)
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      clearInterval(poll)
      window.removeEventListener('focus', onFocus)
      supabase.removeChannel(ch)
    }
  }, [user?.id, hydrate])

  // ── Aktionen ──────────────────────────────────────────────
  const sendLobbyInvite = useCallback(async (lobbyId, toUserId) => {
    if (!user) return { ok: false, error: 'no-user' }
    const { error } = await supabase.from('lobby_invites')
      .insert({ lobby_id: lobbyId, from_user_id: user.id, to_user_id: toUserId })
    return { ok: !error, error }
  }, [user])

  const acceptInvite = useCallback(async (inv) => {
    if (!user || inviteActionBusy) return
    setInviteActionBusy(true)
    setInviteActionError('')
    try {
      const { data: lobby, error: lobbyError } = await supabase.from('lobbies')
        .select('status').eq('id', inv.lobby_id).maybeSingle()
      if (lobbyError) throw lobbyError
      if (!lobby || lobby.status === 'finished') throw new Error(tRef.current('invite.popup.closed'))

      const { data: existing, error: lookupError } = await supabase.from('lobby_players')
        .select('id, device_id').eq('lobby_id', inv.lobby_id).eq('user_id', user.id).maybeSingle()
      if (lookupError) throw lookupError
      const deviceId = getDeviceId()
      if (existing?.device_id && existing.device_id !== deviceId) {
        throw new Error(tRef.current('common.device.other'))
      }
      if (!existing) {
        const name = profile?.display_name?.trim() || profile?.username?.trim() || user.email?.split('@')[0]?.trim() || ''
        const { error: joinError } = await supabase.from('lobby_players').insert({
          lobby_id: inv.lobby_id, user_id: user.id,
          display_name: name, role: 'runner', status: 'active', is_online: true,
          device_id: deviceId,
        })
        if (joinError && joinError.code !== '23505') throw joinError
        if (joinError?.code === '23505') {
          const { data: raced, error: raceError } = await supabase.from('lobby_players')
            .select('id, device_id').eq('lobby_id', inv.lobby_id).eq('user_id', user.id).maybeSingle()
          if (raceError) throw raceError
          if (!raced || (raced.device_id && raced.device_id !== deviceId)) throw joinError
        }
      }

      const { error: responseError } = await supabase.from('lobby_invites')
        .update({ status: 'accepted', responded_at: new Date().toISOString() })
        .eq('id', inv.id).eq('to_user_id', user.id).eq('status', 'pending')
      if (responseError) throw responseError

      const remaining = invitesRef.current.filter(item => item.id !== inv.id)
      invitesRef.current = remaining
      setInvites(remaining)
      setActiveInvite(remaining[0] || null)
      navigate(`/lobby/${inv.lobby_id}`)
    } catch (error) {
      setInviteActionError(error.message || tRef.current('dash.friends.invite.fail'))
    } finally { setInviteActionBusy(false) }
  }, [user, profile, navigate, inviteActionBusy])

  const declineInvite = useCallback(async (inv) => {
    if (!user || inviteActionBusy) return
    setInviteActionBusy(true)
    setInviteActionError('')
    try {
      const { error } = await supabase.from('lobby_invites')
        .update({ status: 'declined', responded_at: new Date().toISOString() })
        .eq('id', inv.id).eq('to_user_id', user.id).eq('status', 'pending')
      if (error) throw error
      const remaining = invitesRef.current.filter(item => item.id !== inv.id)
      invitesRef.current = remaining
      setInvites(remaining)
      setActiveInvite(remaining[0] || null)
    } catch (error) {
      setInviteActionError(error.message || tRef.current('dash.friends.invite.fail'))
    } finally { setInviteActionBusy(false) }
  }, [user, inviteActionBusy])

  const value = {
    ...friends,
    invites,
    activeInvite,
    friendRequests: friends.friends.incoming.length,
    inviteCount: invites.length,
    sendLobbyInvite,
    acceptInvite,
    declineInvite,
  }

  return (
    <InboxContext.Provider value={value}>
      {children}

      {/* Globales Annehmen/Ablehnen-Popup für Lobby-Einladungen */}
      {activeInvite && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-4 sm:p-6 anim-fade"
             style={{ background: 'rgba(0,0,0,0.5)' }}>
          <div className="w-full max-w-md rounded-t-[28px] sm:rounded-[28px] p-5 shadow-2xl anim-pop"
               style={{ background: 'var(--md-surface-container-low)', marginBottom: 'env(safe-area-inset-bottom, 0px)' }}>
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <p className="m3-label-medium" style={{ color: 'var(--md-primary)' }}>{t('invite.popup.title')}</p>
                <h3 className="m3-title-large mt-1" style={{ color: 'var(--md-on-surface)' }}>{activeInvite.lobbyName}</h3>
              </div>
              {invites.length > 1 && <span className="rounded-full px-2.5 py-1 m3-label-small font-medium" style={{ background: 'var(--md-surface-container)', color: 'var(--md-on-surface-variant)' }}>{invites.length}</span>}
            </div>
            <p className="m3-body-medium" style={{ color: 'var(--md-on-surface-variant)' }}>
              {t('invite.popup.msg', { name: activeInvite.fromName, lobby: activeInvite.lobbyName })}
            </p>
            {inviteActionError && <p role="alert" className="mt-3 m3-body-small" style={{ color: 'var(--md-error)' }}>{inviteActionError}</p>}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[20px] px-4 py-3" style={{ background: 'var(--md-surface-container)' }}>
              <div>
                <p className="m3-label-small" style={{ color: 'var(--md-on-surface-variant)' }}>{t('invite.popup.code')}</p>
                <p className="mt-0.5 font-mono text-lg font-bold tracking-wider" style={{ color: 'var(--md-on-surface)' }}>{activeInvite.lobbyCode || '—'}</p>
              </div>
              <span className="m3-label-medium" style={{ color: activeInvite.lobbyStatus === 'finished' ? 'var(--md-error)' : 'var(--md-primary)' }}>
                {activeInvite.lobbyStatus === 'waiting' ? t('invite.popup.waiting') : activeInvite.lobbyStatus === 'active' ? t('invite.popup.active') : activeInvite.lobbyStatus === 'finished' ? t('invite.popup.closed') : t('invite.popup.sub')}
              </span>
            </div>
            <div className="mt-5 flex gap-3">
              <button onClick={() => declineInvite(activeInvite)} disabled={inviteActionBusy} className="m3-btn m3-btn-outlined min-h-12 flex-1 py-3 font-medium disabled:opacity-50">{t('invite.popup.decline')}</button>
              {activeInvite.lobbyStatus !== 'finished' && <button onClick={() => acceptInvite(activeInvite)} disabled={inviteActionBusy}
                className="m3-btn m3-btn-filled min-h-12 flex-1 py-3 font-semibold disabled:opacity-50">{inviteActionBusy ? '…' : t('invite.popup.accept')}</button>}
            </div>
          </div>
        </div>
      )}
    </InboxContext.Provider>
  )
}
