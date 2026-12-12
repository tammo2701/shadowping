import { useState, useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'

// Keep this list aligned with the authenticated column grants on profiles.
const PROFILE_COLUMNS = 'id, username, display_name, last_seen'

export default function useAuth() {
  const [user, setUser] = useState(undefined)
  const [profile, setProfile] = useState(null)
  const profileRequest = useRef(0)

  useEffect(() => {
    let authChanged = false

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      authChanged = true
      setUser(session?.user ?? null)
      if (session?.user) { setProfile(null); loadProfile(session.user.id, session.user) }
      else { profileRequest.current++; setProfile(null) }
    })

    supabase.auth.getSession().then(({ data: { session } }) => {
      // An auth event can arrive before getSession resolves. Do not let this
      // older snapshot overwrite a newer sign-in or sign-out event.
      if (authChanged) return
      setUser(session?.user ?? null)
      if (session?.user) { setProfile(null); loadProfile(session.user.id, session.user) }
      else { profileRequest.current++; setProfile(null) }
    }).catch(() => {
      if (!authChanged) { setUser(null); setProfile(null) }
    })

    return () => { profileRequest.current++; subscription.unsubscribe() }
  }, [])

  async function loadProfile(userId, authUser) {
    const requestId = ++profileRequest.current
    let data
    try {
      const result = await supabase.from('profiles').select(PROFILE_COLUMNS).eq('id', userId).single()
      if (result.error) throw result.error
      data = result.data
    } catch (error) {
      console.error('[Auth] Profil konnte nicht geladen werden:', error.message)
      if (requestId === profileRequest.current) setProfile(null)
      return
    }
    if (requestId !== profileRequest.current) return
    if (data && !data.display_name) {
      const displayName = authUser?.user_metadata?.display_name?.trim() || data.username || ''
      if (displayName) {
        const { data: updated } = await supabase.from('profiles').update({ display_name: displayName })
          .eq('id', userId).select(PROFILE_COLUMNS).maybeSingle()
        if (requestId === profileRequest.current) setProfile(updated || { ...data, display_name: displayName })
        return
      }
    }
    if (requestId === profileRequest.current) setProfile(data)
  }

  async function updateProfile(changes) {
    const requestId = ++profileRequest.current
    const { data, error } = await supabase.from('profiles').update(changes)
      .eq('id', user?.id).select(PROFILE_COLUMNS).maybeSingle()
    if (error) return { data: null, error }
    if (!data) return { data: null, error: { code: 'PROFILE_NOT_UPDATED', message: 'Profile update returned no row.' } }
    if (requestId === profileRequest.current) setProfile(data)
    return { data, error: null }
  }

  async function signOut() {
    await supabase.auth.signOut()
  }

  return { user, profile, updateProfile, signOut, loading: user === undefined }
}
