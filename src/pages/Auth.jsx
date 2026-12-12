import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { PERMISSIONS_KEY } from '../lib/constants'
import { useTranslation } from '../lib/i18n'

const HTTPS_AUTH_URL = 'https://shadowping.twils.de/auth'
const APP_AUTH_URL = 'shadowping://auth-callback'

function getOAuthRedirectUrl() {
  try {
    if (window?.AndroidShadowPing?.isNativeWrapper?.()) return APP_AUTH_URL
  } catch {}
  return HTTPS_AUTH_URL
}

export default function Auth() {
  const { t } = useTranslation()
  const [mode,         setMode]         = useState('login')
  const [identifier,   setIdentifier]   = useState('')
  const [password,     setPassword]     = useState('')
  const [displayName,  setDisplayName]  = useState('')
  const [username,     setUsername]     = useState('')
  const [loading,      setLoading]      = useState(false)
  const [oauthLoading, setOauthLoading] = useState(null)
  const [showMore,     setShowMore]     = useState(false)
  const [sent,         setSent]         = useState(false)
  const [error,        setError]        = useState('')
  const navigate = useNavigate()

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) return
      const done = localStorage.getItem(PERMISSIONS_KEY)
      navigate(done ? '/dashboard' : '/permissions', { replace: true })
    })
  }, [])

  useEffect(() => {
    const check = async () => {
      if (!oauthLoading) return
      if (new URLSearchParams(window.location.search).has('code')) return
      const { data: { session } } = await supabase.auth.getSession()
      if (session) return
      setOauthLoading(null)
      setError(t('auth.oauth.cancelled'))
    }
    const onShow = () => { if (document.visibilityState === 'visible') check() }
    const onPageshow = e => { if (e.persisted) onShow() }
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('focus', onShow)
    window.addEventListener('pageshow', onPageshow)
    return () => {
      document.removeEventListener('visibilitychange', onShow)
      window.removeEventListener('focus', onShow)
      window.removeEventListener('pageshow', onPageshow)
    }
  }, [oauthLoading, t])

  async function handleSubmit(e) {
    e.preventDefault()
    setError(''); setSent(false); setLoading(true)
    try {
      if (mode === 'register') {
        const { error: e1 } = await supabase.auth.signUp({
          email: identifier.trim(),
          password,
          options: {
            data: { username: username.trim().replace(/^@/, ''), display_name: displayName.trim() },
            emailRedirectTo: getOAuthRedirectUrl(),
          },
        })
        if (e1) throw e1
        setSent(true); setError(t('auth.sent'))
        setLoading(false); return
      }
      if (identifier.trim().includes('@')) {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email: identifier.trim(), password })
        if (signInError) throw signInError
      } else {
        const { data, error: lookupError } = await supabase.functions.invoke('username-login', {
          body: { username: identifier.trim().replace(/^@/, ''), password },
        })
        if (lookupError) throw new Error(t('auth.login.failed'))
        if (!data?.access_token || !data?.refresh_token) throw new Error(t('auth.login.failed'))
        const { error: sessionError } = await supabase.auth.setSession({ access_token: data.access_token, refresh_token: data.refresh_token })
        if (sessionError) throw sessionError
      }
      const done = localStorage.getItem(PERMISSIONS_KEY)
      navigate(done ? '/dashboard' : '/permissions', { replace: true })
    } catch (err) {
      setError(err.message)
    }
    setLoading(false)
  }

  async function handleOAuth(provider) {
    setError(''); setOauthLoading(provider)
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: getOAuthRedirectUrl() },
    })
    if (error) { setError(error.message); setOauthLoading(null) }
  }

  return (
    <div className="auth-page">

      {/* Logo */}
      <div className="auth-brand mb-8 text-center">
        <div className="w-20 h-20 rounded-[28px] flex items-center justify-center mx-auto mb-4 shadow-lg"
             style={{ background: 'var(--md-primary-container)' }}>
          <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
            <circle cx="20" cy="20" r="18" stroke="var(--md-primary)" strokeWidth="2.5"/>
            <circle cx="20" cy="20" r="6" fill="var(--md-primary)"/>
            <circle cx="20" cy="20" r="12" stroke="var(--md-primary)" strokeWidth="1.5" strokeDasharray="4 3"/>
          </svg>
        </div>
        <h1 className="m3-headline-medium" style={{ color: 'var(--md-on-background)' }}>{t('auth.title')}</h1>
        <p className="m3-body-medium mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('auth.subtitle')}
        </p>
      </div>

      <section className="auth-card" aria-label={t('auth.title')}>
      {/* Tab Switch */}
      <div className="auth-tabs flex rounded-full p-1 mb-6 w-full max-w-sm" role="tablist" aria-label={t('auth.title')}>
        {[['login', t('auth.login')], ['register', t('auth.register')]].map(([m, label]) => (
          <button type="button" role="tab" aria-selected={mode === m} key={m} onClick={() => { setMode(m); setError(''); setSent(false) }}
            className="flex-1 py-2.5 rounded-full text-sm font-medium transition-all"
            style={{
              background: mode === m ? 'var(--md-surface)' : 'transparent',
              color: mode === m ? 'var(--md-primary)' : 'var(--md-on-surface-variant)',
              boxShadow: mode === m ? '0 1px 3px rgba(0,0,0,.12)' : 'none',
            }}>
            {label}
          </button>
        ))}
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} className="auth-form w-full max-w-sm space-y-4">
        {mode === 'register' && (
          <>
            <div>
              <label className="auth-label m3-label-large block mb-1.5" style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.displayName')}</label>
              <input type="text" autoComplete="name" value={displayName} onChange={e => setDisplayName(e.target.value)}
                placeholder={t('auth.displayName.hint')} required minLength={2} maxLength={40}
                className="auth-input m3-text-field-outlined w-full rounded-[4px]" style={{ borderRadius: '4px' }} />
            </div>
            <div>
              <label className="auth-label m3-label-large block mb-1.5" style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.friendUsername')}</label>
              <input type="text" autoComplete="username" value={username} onChange={e => setUsername(e.target.value.replace(/^@/, ''))}
                placeholder={t('auth.friendUsername.hint')} required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]+"
                className="auth-input m3-text-field-outlined w-full rounded-[4px]" style={{ borderRadius: '4px' }} />
              <p className="mt-1 text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.friendUsername.note')}</p>
            </div>
          </>
        )}

        <div>
          <label className="auth-label m3-label-large block mb-1.5"
                 style={{ color: 'var(--md-on-surface-variant)' }}>{mode === 'login' ? t('auth.identifier') : t('auth.email')}</label>
          <input
            type={mode === 'login' ? 'text' : 'email'} autoComplete={mode === 'login' ? 'username' : 'email'} autoCapitalize="none" spellCheck="false" value={identifier} onChange={e => setIdentifier(e.target.value)}
            placeholder={mode === 'login' ? t('auth.identifier.hint') : t('auth.email.hint')}
            required
            className="auth-input m3-text-field-outlined w-full"
            style={{ borderRadius: '4px' }}
          />
        </div>

        <div>
          <label className="auth-label m3-label-large block mb-1.5"
                 style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.password')}</label>
          <input
            type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)}
            placeholder={t('auth.password.hint')}
            required minLength={6}
            className="auth-input m3-text-field-outlined w-full"
            style={{ borderRadius: '4px' }}
          />
        </div>

        {error && (
          <div role={sent ? 'status' : 'alert'} className="auth-message rounded-xl px-4 py-3 m3-body-small"
               style={{
                 background: sent ? 'var(--md-primary-container)' : 'var(--md-error-container)',
                 color: sent ? 'var(--md-on-primary-container)' : 'var(--md-on-error-container)',
               }}>
            {error}
          </div>
        )}

        <button type="submit" disabled={loading} className="auth-submit m3-btn m3-btn-filled w-full py-3.5">
          {loading ? (
            <span className="flex items-center gap-2">
              <div className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
              {t('auth.loading')}
            </span>
          ) : mode === 'login' ? t('auth.login') : t('auth.submit.register')}
        </button>
      </form>

      {/* Divider */}
      <div className="auth-divider flex items-center gap-3 w-full max-w-sm my-5">
        <div className="flex-1 h-px" style={{ background: 'var(--md-outline-variant)' }} />
        <span className="m3-label-medium" style={{ color: 'var(--md-on-surface-variant)' }}>{t('auth.or')}</span>
        <div className="flex-1 h-px" style={{ background: 'var(--md-outline-variant)' }} />
      </div>

      {/* OAuth */}
      <div className="auth-oauth w-full max-w-sm space-y-2.5">

        {/* Google immer sichtbar */}
        <OAuthBtn provider="google" label={t('auth.google')}
          loading={oauthLoading === 'google'} disabled={!!oauthLoading}
          onClick={() => handleOAuth('google')}
          icon={
            <svg className="w-5 h-5" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
            </svg>
          }
        />

        {/* Mehr anzeigen */}
        <button onClick={() => setShowMore(v => !v)}
          className="w-full py-2.5 m3-label-large flex items-center justify-center gap-1.5 transition-colors"
          style={{ color: 'var(--md-primary)' }}>
          {showMore ? t('auth.less') : t('auth.more')}
        </button>

        {showMore && (
          <div className="space-y-2.5 anim-scale-top">
            <OAuthBtn provider="discord" label={t('auth.discord')}
              loading={oauthLoading === 'discord'} disabled={!!oauthLoading}
              onClick={() => handleOAuth('discord')} style={{ background: '#5865F2', color: '#fff' }}
              icon={<svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.79 19.79 0 00-4.885-1.515c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25c-.029-.027-.07-.04-.108-.04A19.74 19.74 0 003.68 4.37a.07.07 0 00-.032.027C.53 9.05-.32 13.58.1 18.06a.08.08 0 00.03.06 19.9 19.9 0 006 3.03c.03.007.06-.006.08-.03.46-.63.87-1.3.92-2.01a.08.08 0 00-.04-.1 13.1 13.1 0 01-1.87-.89c-.01-.02-.01-.04-.01-.06 10.2 10.2 0 00.37-.29.07.07 0 01.08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 01.08.01c.12.1.25.2.37.29a.08.08 0 01-.01.06 12.3 12.3 0 01-1.87.89.08.08 0 00-.04.1c.35.7.76 1.36 1.22 1.99a.08.08 0 00.08.03 19.84 19.84 0 006-3.03.08.08 0 00.03-.05c.5-5.18-.84-9.67-3.55-13.66a.06.06 0 00-.03-.03z"/></svg>}
            />
            <OAuthBtn provider="github" label={t('auth.github')}
              loading={oauthLoading === 'github'} disabled={!!oauthLoading}
              onClick={() => handleOAuth('github')} style={{ background: '#24292e', color: '#fff' }}
              icon={<svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>}
            />
            <OAuthBtn provider="twitch" label={t('auth.twitch')}
              loading={oauthLoading === 'twitch'} disabled={!!oauthLoading}
              onClick={() => handleOAuth('twitch')} style={{ background: '#9146FF', color: '#fff' }}
              icon={<svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714z"/></svg>}
            />
            <OAuthBtn provider="x" label={t('auth.x')}
              loading={oauthLoading === 'x'} disabled={!!oauthLoading}
              onClick={() => handleOAuth('x')} style={{ background: '#000', color: '#fff' }}
              icon={<svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>}
            />
            <OAuthBtn provider="spotify" label={t('auth.spotify')}
              loading={oauthLoading === 'spotify'} disabled={!!oauthLoading}
              onClick={() => handleOAuth('spotify')} style={{ background: '#1DB954', color: '#fff' }}
              icon={<svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>}
            />
            <OAuthBtn provider="facebook" label={t('auth.facebook')}
              loading={oauthLoading === 'facebook'} disabled={!!oauthLoading}
              onClick={() => handleOAuth('facebook')} style={{ background: '#1877F2', color: '#fff' }}
              icon={<svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>}
            />
          </div>
        )}
      </div>

      </section>

      {/* Footer: Impressum & Datenschutz – auch ohne Anmeldung erreichbar */}
      <div className="auth-legal mt-10 flex items-center gap-4 m3-label-medium"
           style={{ color: 'var(--md-on-surface-variant)' }}>
        <Link to="/impressum" className="hover-tint rounded-lg px-1 py-0.5">{t('legal.impressum')}</Link>
        <span aria-hidden="true">·</span>
        <Link to="/datenschutz" className="hover-tint rounded-lg px-1 py-0.5">{t('legal.privacy')}</Link>
      </div>
    </div>
  )
}

function OAuthBtn({ label, icon, loading, disabled, onClick, style = {} }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled || loading}
      className="auth-oauth-button w-full py-3 rounded-full flex items-center justify-center gap-3 font-medium text-sm transition-opacity disabled:opacity-50"
      style={{
        border: '1px solid var(--md-outline-variant)',
        ...style,
      }}>
      {loading
        ? <div className="w-5 h-5 border-2 border-current/30 border-t-current rounded-full animate-spin" />
        : icon}
      {label}
    </button>
  )
}
