import { BrowserRouter, Routes, Route, Navigate, useParams, useNavigate, useLocation } from 'react-router-dom'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import useAuth from './hooks/useAuth'
import { supabase } from './lib/supabase'
import { PENDING_JOIN_KEY, PERMISSIONS_KEY } from './lib/constants'
import { InboxProvider } from './context/InboxContext'
import { useTranslation } from './lib/i18n'

const PUBLIC_PAGE_META = {
  de: {
    app: {
      title: 'ShadowPing – GPS-Fangspiel mit Freunden',
      description: 'ShadowPing ist das kostenlose GPS-Fangspiel für Android und Web. Spiele mit Freunden in Echtzeit: Verfolge den Runner als Hunter oder entkomme der Jagd.',
    },
    impressum: {
      title: 'Impressum | ShadowPing',
      description: 'Impressum und Kontakt zum privaten, nicht-kommerziellen GPS-Fangspiel ShadowPing.',
    },
    datenschutz: {
      title: 'Datenschutzerklärung | ShadowPing',
      description: 'Erfahre, welche Konto-, Spiel- und Standortdaten ShadowPing während eines aktiven Spiels verarbeitet.',
    },
  },
  en: {
    app: {
      title: 'ShadowPing – GPS tag game with friends',
      description: 'ShadowPing is a free GPS tag game for Android and web. Play with friends in real time: chase the runner as a hunter or escape the hunt.',
    },
    impressum: {
      title: 'Imprint | ShadowPing',
      description: 'Imprint and contact information for ShadowPing, a private, non-commercial GPS tag game.',
    },
    datenschutz: {
      title: 'Privacy policy | ShadowPing',
      description: 'Learn which account, gameplay and location data ShadowPing processes during an active game.',
    },
  },
}

function PageMetadata() {
  const location = useLocation()
  const { lang } = useTranslation()

  useEffect(() => {
    const path = location.pathname
    const page = path === '/impressum'
      ? 'impressum'
      : path === '/datenschutz'
        ? 'datenschutz'
        : 'app'
    const meta = PUBLIC_PAGE_META[lang]?.[page] || PUBLIC_PAGE_META.de[page]
    const canonicalPath = page === 'app' ? '/' : path
    document.title = meta.title
    document.documentElement.lang = lang

    const description = document.querySelector('meta[name="description"]')
    if (description) description.setAttribute('content', meta.description)

    const canonical = document.querySelector('link[rel="canonical"]')
    if (canonical) canonical.setAttribute('href', `https://shadowping.pages.dev${canonicalPath}`)

    const robots = document.querySelector('meta[name="robots"]')
    if (robots) robots.setAttribute('content', page === 'app' && (path === '/' || path === '/auth')
      ? 'index, follow'
      : page === 'app' ? 'noindex, nofollow' : 'index, follow')

    const socialTitle = document.querySelector('meta[property="og:title"]')
    if (socialTitle) socialTitle.setAttribute('content', meta.title)
    const socialDescription = document.querySelector('meta[property="og:description"]')
    if (socialDescription) socialDescription.setAttribute('content', meta.description)
    const socialUrl = document.querySelector('meta[property="og:url"]')
    if (socialUrl) socialUrl.setAttribute('content', `https://shadowping.pages.dev${canonicalPath}`)
    const twitterTitle = document.querySelector('meta[name="twitter:title"]')
    if (twitterTitle) twitterTitle.setAttribute('content', meta.title)
    const twitterDescription = document.querySelector('meta[name="twitter:description"]')
    if (twitterDescription) twitterDescription.setAttribute('content', meta.description)
  }, [location.pathname, lang])

  return null
}

// Code-Splitting: jede Seite wird erst beim Öffnen geladen. So lädt die
// Auth-Seite nicht mehr MapLibre/Lobby/Game/Results mit – initiales JS
// sinkt von ~365 KiB auf ~100 KiB (LCP/FCP deutlich schneller).
const Auth        = lazy(() => import('./pages/Auth'))
const Permissions = lazy(() => import('./pages/Permissions'))
const Dashboard   = lazy(() => import('./pages/Dashboard'))
const Lobby       = lazy(() => import('./pages/Lobby'))
const Game        = lazy(() => import('./pages/Game'))
const Results     = lazy(() => import('./pages/Results'))
const Impressum   = lazy(() => import('./pages/Impressum'))
const Datenschutz = lazy(() => import('./pages/Datenschutz'))

// Globaler "Online"-Herzschlag: hält profiles.last_seen für eingeloggte
// Nutzer aktuell, damit die Freundesliste (und das Einladen) sehen kann,
// wer gerade in der App online ist. Läuft auf jeder Seite.
function OnlineHeartbeat() {
  const { user } = useAuth()
  useEffect(() => {
    if (!user) return
    const beat = () => {
      supabase.from('profiles').update({ last_seen: new Date().toISOString() })
        .eq('id', user.id).then(() => {}).catch(() => {})
    }
    beat()
    const iv = setInterval(beat, 30000)
    return () => clearInterval(iv)
  }, [user?.id])
  return null
}

function Spinner() {
  return (
    <div className="min-h-screen flex items-center justify-center" style={{background:'var(--md-background)'}}>
      <div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin" style={{borderColor:'var(--md-on-background)'}} />
    </div>
  )
}

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth()
  if (loading) return <Spinner />
  if (!user) return <Navigate to="/auth" replace />

  // Berechtigungen noch nicht angefragt → erst Permissions-Screen
  const askedBefore = localStorage.getItem(PERMISSIONS_KEY)
  if (!askedBefore) return <Navigate to="/permissions" replace />

  return children
}

function AuthRoute({ children }) {
  const { user, loading } = useAuth()
  if (loading) return <Spinner />
  if (!user) return children

  // Eingeloggt: Permissions-Screen oder Dashboard
  const askedBefore = localStorage.getItem(PERMISSIONS_KEY)
  return <Navigate to={askedBefore ? '/dashboard' : '/permissions'} replace />
}

export default function App() {
  const [updateReady, setUpdateReady] = useState(false)
  const [waitingSW,   setWaitingSW]   = useState(null)
  // Ref-Spiegel von waitingSW für den controllerchange-Handler
  const waitingSWRef  = useRef(null)
  useEffect(() => { waitingSWRef.current = waitingSW }, [waitingSW])

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    let updateInterval = null
    let registration = null
    let installingWorker = null
    let disposed = false

    // Auf wartenden SW lauschen – entweder sofort vorhanden
    // oder er kommt während der Session an
    function checkWaiting(reg) {
      if (reg.waiting) {
        setWaitingSW(reg.waiting)
        setUpdateReady(true)
      }
    }

    function onUpdateFound() {
      const newSW = registration?.installing
      if (!newSW) return
      installingWorker = newSW
      newSW.addEventListener('statechange', onStateChange)
    }

    function onStateChange() {
      if (installingWorker?.state === 'installed' && navigator.serviceWorker.controller) {
        // Neue Version wartet auf Aktivierung
        setWaitingSW(installingWorker)
        setUpdateReady(true)
      }
    }

    function onControllerChange() {
      if (refreshing || !waitingSWRef.current) return
      refreshing = true
      window.location.reload()
    }

    let refreshing = false
    navigator.serviceWorker.ready.then(reg => {
      if (disposed) return
      registration = reg
      checkWaiting(reg)
      // Wenn ein neuer SW in den waiting-State geht während die App läuft
      reg.addEventListener('updatefound', onUpdateFound)

      // Im Hintergrund alle 30 Minuten auf Updates prüfen
      updateInterval = setInterval(() => reg.update(), 30 * 60 * 1000)
    })

    // Wenn SW sich aktiviert (nach skipWaiting) → Seite neu laden.
    // Nur wenn ein wartender SW bekannt ist (Nutzer hat "Aktualisieren"
    // gewählt bzw. der SW wartete bereits). Beim allerersten Laden
    // übernimmt der SW via clients.claim() – das ist KEIN Update,
    // dafür darf die Seite nicht neu laden.
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

    return () => {
      disposed = true
      if (updateInterval) clearInterval(updateInterval)
      registration?.removeEventListener('updatefound', onUpdateFound)
      installingWorker?.removeEventListener('statechange', onStateChange)
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    }
  }, [])

  function applyUpdate() {
    if (!waitingSW) return
    // SW mitteilen: jetzt aktivieren
    waitingSW.postMessage({ type: 'SKIP_WAITING' })
    setUpdateReady(false)
  }

  return (
    <BrowserRouter>
      <PageMetadata />
      <OnlineHeartbeat />
      {/* Globaler Posteingang: Freundes-Badge + Lobby-Einladungen mit
          Annehmen/Ablehnen-Popup – läuft auf jeder Seite */}
      <InboxProvider>
      {/* Update-Banner – erscheint sobald eine neue Version bereit ist */}
      {updateReady && (
        <div className="fixed top-0 left-0 right-0 z-[9999] px-4"
             style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}>
          <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between gap-3 shadow-lg anim-banner">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-lg flex-shrink-0">🔄</span>
              <p className="text-sm font-semibold leading-tight">
                Neue Version verfügbar!
              </p>
            </div>
            <button
              onClick={applyUpdate}
              className="flex-shrink-0 bg-white text-slate-900 text-xs font-black px-3 py-1.5 rounded-lg active:scale-95 transition-all">
              Jetzt aktualisieren
            </button>
          </div>
        </div>
      )}
      {/* <main>-Landmark für Screenreader; Suspense zeigt den Spinner, solange
          eine lazy-geladene Seite (Code-Splitting) noch heruntergeladen wird. */}
      <Suspense fallback={<Spinner />}>
        <main>
          <Routes>
            <Route path="/auth" element={<AuthRoute><Auth /></AuthRoute>} />

            {/* Permissions – nur für eingeloggte Nutzer */}
            <Route path="/permissions" element={<PermissionsRoute />} />

            <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
            <Route path="/lobby/:id"  element={<ProtectedRoute><Lobby /></ProtectedRoute>} />
            <Route path="/game/:id"   element={<ProtectedRoute><Game /></ProtectedRoute>} />
            <Route path="/results/:id" element={<ProtectedRoute><Results /></ProtectedRoute>} />

            {/* QR-Code-Beitritt: Code zwischenspeichern, dann zum Dashboard.
                Funktioniert egal ob schon eingeloggt oder nicht – ProtectedRoute
                kümmert sich danach selbst um den Auth-Umweg. */}
            <Route path="/join/:code" element={<JoinRedirect />} />

            {/* Öffentliche Rechtsseiten – auch ohne Login erreichbar */}
            <Route path="/impressum" element={<Impressum />} />
            <Route path="/datenschutz" element={<Datenschutz />} />

            <Route path="*" element={<Navigate to="/auth" replace />} />
          </Routes>
        </main>
      </Suspense>
      </InboxProvider>
    </BrowserRouter>
  )
}

function JoinRedirect() {
  const { code }  = useParams()
  const navigate  = useNavigate()
  useEffect(() => {
    if (code) localStorage.setItem(PENDING_JOIN_KEY, code.toUpperCase())
    navigate('/dashboard', { replace: true })
  }, [code])
  return <Spinner />
}

// Permissions-Route: nur wenn eingeloggt, sonst → /auth
function PermissionsRoute() {
  const { user, loading } = useAuth()
  if (loading) return <Spinner />
  if (!user) return <Navigate to="/auth" replace />
  return <Permissions />
}
