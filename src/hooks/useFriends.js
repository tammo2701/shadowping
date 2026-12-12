import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../lib/supabase'
import useAuth from './useAuth'
import { useTranslation } from '../lib/i18n'
import { notify } from '../lib/notify'

// Ein Freund gilt als "online", wenn sein letzter Herzschlag (profiles.last_seen)
// nicht älter als ~90s ist.
const ONLINE_MS = 90000

function sameFriendLists(a, b) {
  return ['accepted', 'incoming', 'outgoing'].every(key => {
    const left = a[key]
    const right = b[key]
    return left.length === right.length && left.every((friend, index) => {
      const next = right[index]
      return friend.id === next.id && friend.uid === next.uid &&
        friend.name === next.name && friend.username === next.username && friend.online === next.online
    })
  })
}

// Zentrale Freundes-Logik. Wird vom Dashboard-Screen und vom Lobby-Einladen-Picker
// gemeinsam genutzt. Online-Status wird via last_seen live (30s-Poll) aktualisiert.
export default function useFriends() {
  const { t } = useTranslation()
  const tRef = useRef(t); tRef.current = t
  const { user } = useAuth()
  const [friends, setFriends] = useState({ accepted: [], incoming: [], outgoing: [] })
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [msgError, setMsgError] = useState(false)
  const searchRequestRef = useRef(0)

  // Bereits gemeldete eingehende Anfragen (je Nutzer) – nur NEUE → Benachrichtigung.
  const notifSeeded = useRef(false)
  const notifSet = useRef(null)

  // InboxProvider stays mounted across sign-out/sign-in. Reset the per-user
  // notification snapshot when the account changes so IDs never leak between users.
  useEffect(() => {
    notifSeeded.current = false
    notifSet.current = null
    searchRequestRef.current += 1
    setQuery('')
    setResults([])
    setSearching(false)
  }, [user?.id])

  const flash = useCallback((m, isErr) => { setMsg(m); setMsgError(!!isErr) }, [])

  const loadFriends = useCallback(async () => {
    if (!user) return
    let data
    try {
      const res = await supabase.from('friends')
        .select('*').or(`user_id.eq.${user.id},friend_id.eq.${user.id}`)
      data = res.data
    } catch { return } // Tabelle fehlt noch → still ignorieren
    if (!data) return
    const accepted = [], incoming = [], outgoing = []
    const otherIds = new Set()
    data.forEach(f => {
      const other = f.user_id === user.id ? f.friend_id : f.user_id
      if (f.status === 'accepted') { accepted.push({ id: f.id, uid: other }); otherIds.add(other) }
      else if (f.status === 'pending') {
        if (f.friend_id === user.id) { incoming.push({ id: f.id, uid: f.user_id }); otherIds.add(f.user_id) }
        else { outgoing.push({ id: f.id, uid: f.friend_id }); otherIds.add(f.friend_id) }
      }
    })
    let nameMap = {}
    if (otherIds.size) {
      try {
        const { data: profs } = await supabase.from('profiles')
          .select('id, username, display_name, last_seen').in('id', [...otherIds])
        profs?.forEach(p => { nameMap[p.id] = p })
      } catch {}
    }
    // Eingehende Freundschaftsanfragen melden – aber nur echte NEUE, und nicht
    // schon beim allerersten Laden (sonst klingeln beim App-Start alle alten).
    const key = `shadowping-friend-notified-${user.id}`
    let set = notifSet.current
    if (!set) {
      try { set = new Set(JSON.parse(localStorage.getItem(key) || '[]')) } catch { set = new Set() }
      notifSet.current = set
    }
    if (!notifSeeded.current) {
      const seeded = [...set, ...incoming.map(i => i.id)].slice(-300)
      notifSet.current = new Set(seeded)
      try { localStorage.setItem(key, JSON.stringify(seeded)) } catch {}
      notifSeeded.current = true
    } else {
      const fresh = incoming.filter(i => !set.has(i.id))
      if (fresh.length) {
        fresh.forEach(i => {
          const p = nameMap[i.uid]
          notify(tRef.current('friend.notif.title'), tRef.current('friend.notif.body', { name: p?.display_name || p?.username || '…' }), {
            tag: `friend-request-${i.id}`, url: '/dashboard', sound: { freq: 620, count: 2 },
          })
        })
        const ids = [...set, ...fresh.map(i => i.id)].slice(-300)
        notifSet.current = new Set(ids)
        try { localStorage.setItem(key, JSON.stringify(ids)) } catch {}
      }
    }
    const decorate = arr => arr.map(a => {
      const p = nameMap[a.uid]
      return {
        ...a,
        name: p?.display_name || p?.username || '…',
        username: p?.username || '',
        online: !!(p?.last_seen && (Date.now() - new Date(p.last_seen).getTime()) < ONLINE_MS),
      }
    })
    const nextFriends = {
      accepted: decorate(accepted),
      incoming: decorate(incoming),
      outgoing: decorate(outgoing),
    }
    // Der 30-Sekunden-Poll aktualisiert häufig dieselben Daten. Den State
    // stabil halten, damit Dashboard und globaler Inbox-Context nicht ohne
    // sichtbare Änderung erneut rendern.
    setFriends(previous => sameFriendLists(previous, nextFriends) ? previous : nextFriends)
  }, [user])

  // Erstladen + Realtime (Anfragen) + Fokus + 30s-Poll für den Online-Status
  useEffect(() => {
    if (!user) return
    loadFriends()
    const ch = supabase.channel(`friends-${user.id}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'friends',
        filter: `user_id=eq.${user.id}`,
      }, () => loadFriends())
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'friends',
        filter: `friend_id=eq.${user.id}`,
      }, () => loadFriends())
      .subscribe()
    const onFocus = () => loadFriends()
    window.addEventListener('focus', onFocus)
    const iv = setInterval(() => loadFriends(), 30000)
    return () => { supabase.removeChannel(ch); window.removeEventListener('focus', onFocus); clearInterval(iv) }
  }, [user, loadFriends])

  const search = useCallback(async (q) => {
    const requestId = ++searchRequestRef.current
    const term = q.trim()
    setQuery(q)
    if (term.length < 2 || !user) { setResults([]); setSearching(false); return }
    setSearching(true)
    try {
      const handle = term.replace(/^@/, '')
      const { data, error } = await supabase.from('profiles')
        .select('id, username, display_name').ilike('username', `%${handle}%`).neq('id', user.id).limit(8)
      if (error) throw error
      if (requestId === searchRequestRef.current) setResults(data || [])
    } catch {
      if (requestId === searchRequestRef.current) setResults([])
    } finally {
      if (requestId === searchRequestRef.current) setSearching(false)
    }
  }, [user?.id])

  const sendRequest = useCallback(async (targetId) => {
    if (!user || busy) return
    setBusy(targetId); setMsg('')
    try {
      // Umgekehrte Anfrage vorhanden? Dann direkt annehmen (mutual add).
      const { data: rev, error: lookupError } = await supabase.from('friends')
        .select('id, status').eq('user_id', targetId).eq('friend_id', user.id).maybeSingle()
      if (lookupError) throw lookupError
      if (rev) {
        if (rev.status === 'pending') {
          const { error } = await supabase.from('friends').update({ status: 'accepted', responded_at: new Date().toISOString() }).eq('id', rev.id)
          if (error) flash(error.message, true)
          else flash(t('dash.friends.mutual'))
        } else flash(t('dash.friends.already'))
      } else {
        const { error } = await supabase.from('friends').insert({ user_id: user.id, friend_id: targetId, status: 'pending' })
        if (error) flash(error.code === '23505' ? t('dash.friends.already') : error.message, true)
        else flash(t('dash.friends.sent'))
      }
      setQuery(''); setResults([])
    } catch (e) { flash(e.message, true) }
    setBusy('')
    loadFriends()
  }, [user, busy, flash, loadFriends, t])

  const respond = useCallback(async (req, accept) => {
    if (busy) return
    setBusy(req.id); setMsg('')
    try {
      const { error } = await supabase.from('friends')
        .update({ status: accept ? 'accepted' : 'declined', responded_at: new Date().toISOString() })
        .eq('id', req.id)
      if (error) flash(error.message, true)
    } catch (error) { flash(error.message || String(error), true) }
    finally { setBusy(''); loadFriends() }
  }, [busy, flash, loadFriends])

  const remove = useCallback(async (f) => {
    if (!confirm(t('dash.friends.remove.confirm', { name: f.name }))) return
    setBusy(f.id); setMsg('')
    try {
      const { error } = await supabase.from('friends').delete().eq('id', f.id)
      if (error) flash(error.message, true)
    } catch (error) { flash(error.message || String(error), true) }
    finally { setBusy(''); loadFriends() }
  }, [busy, flash, loadFriends, t])

  const knownUids = new Set([...friends.accepted, ...friends.incoming, ...friends.outgoing].map(f => f.uid))

  return { friends, query, results, searching, busy, msg, msgError, knownUids, search, sendRequest, respond, remove, refresh: loadFriends, flash }
}
