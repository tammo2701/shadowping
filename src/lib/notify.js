// ============================================================
//  ShadowPing – Notification Helper
//
//  Vordergrund: sichtbare, stille Notification mit direktem Ton/Haptik.
//  Hintergrund: Service-Worker- bzw. native Notification mit System-Feedback.
// ============================================================

let swRegistration = null
let audioCtx = null
let locationSentToastTimer = null

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.ready
    .then(reg => { swRegistration = reg })
    .catch(() => {})
}

// ── Vibration ────────────────────────────────────────────────
function vibrate(pattern = [200, 100, 200]) {
  try {
    if ('vibrate' in navigator) navigator.vibrate(pattern)
  } catch {}
}

// ── Ton (Web Audio, kein Audio-File nötig) ──────────────────
function getAudioCtx() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return null
    audioCtx = new Ctx()
  }
  // Manche Browser pausieren den Context bis zur ersten Nutzerinteraktion
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
  return audioCtx
}

function beep({ freq = 880, duration = 0.15, count = 1, gap = 0.12 } = {}) {
  const ctx = getAudioCtx()
  if (!ctx) return
  try {
    for (let i = 0; i < count; i++) {
      const start = ctx.currentTime + i * (duration + gap)
      const osc  = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, start)
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.35, start + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(start)
      osc.stop(start + duration)
    }
  } catch {}
}

/**
 * Zeigt eine Notification mit passendem Feedback für Vorder- und Hintergrund.
 */
export async function notify(title, body, opts = {}) {
  // In der App ausschließlich die native System-Notification nutzen –
  // keine Web-Notification, sonst käme alles doppelt. Die Website dient
  // in der App nur als UI, die eigentliche Benachrichtigung kommt vom Smartphone.
  // Hinweis: Schon die bloße ANWESENHEIT der Bridge genügt – nicht nur
  // isNativeWrapper(). Ältere/abweichende Native-Builds liefern die Methode
  // sonst nicht und wir würden zusätzlich eine Web-Notification auslösen.
  let bridge = null
  try { bridge = window.AndroidShadowPing || null } catch {}
  let isNativeApp = !!bridge
  try {
    if (typeof bridge?.isNativeWrapper === 'function') isNativeApp = !!bridge.isNativeWrapper()
  } catch {}
  if (isNativeApp && typeof bridge?.showNotification === 'function') {
    try {
      // Android returns false when OS notification permission is unavailable.
      // Do not swallow that failure; the in-app/web fallback below can still run.
      if (bridge.showNotification(title, body, opts.tag || 'shadowping-alert') !== false) return
    } catch {}
  }

  // Visible pages use in-app sound and haptics plus a silent visual notice.
  // Background pages rely on the notification channel for sound and vibration.
  // This avoids playing the same alert twice.
  const isVisible = document.visibilityState === 'visible'
  if (isVisible) {
    vibrate(opts.vibrate || [250, 100, 250])
    beep(opts.sound || {})
  }

  // Ältere iOS-Safari-Versionen stellen die Web-Notification-API nicht bereit.
  // Ein fehlendes globales Notification darf Spielabläufe nicht abbrechen.
  if (!('Notification' in window) || Notification.permission !== 'granted') return

  if ('serviceWorker' in navigator) {
    try {
      const registration = swRegistration || await navigator.serviceWorker.ready
      swRegistration = registration
      await registration.showNotification(title, {
        body,
        icon:     '/icon.svg',
        badge:    '/icon.svg',
        vibrate:  isVisible ? [] : (opts.vibrate || [250, 100, 250]),
        tag:      opts.tag || 'shadowping-alert',
        renotify: true,
        silent:   isVisible,
        data:     { url: opts.url || '/' },
      })
      return
    } catch {}
  }

  if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({
      type: 'NOTIFY', title, body, tag: opts.tag || 'shadowping-alert',
      vibrate: isVisible ? [] : (opts.vibrate || [250, 100, 250]),
      silent: isVisible, url: opts.url || '/',
    })
    return
  }

  try {
    new Notification(title, { body, icon: '/icon.svg', silent: isVisible })
  } catch {}
}

function showLocationSentToast(title, body) {
  if (typeof document === 'undefined' || !document.body) return false

  let toast = document.getElementById('shadowping-location-sent-toast')
  if (!toast) {
    toast = document.createElement('div')
    toast.id = 'shadowping-location-sent-toast'
    toast.setAttribute('role', 'status')
    toast.setAttribute('aria-live', 'polite')
    Object.assign(toast.style, {
      position: 'fixed',
      left: '50%',
      bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
      transform: 'translateX(-50%)',
      zIndex: '2147483000',
      maxWidth: 'calc(100vw - 32px)',
      padding: '10px 16px',
      borderRadius: '999px',
      background: 'var(--md-inverse-surface, #303030)',
      color: 'var(--md-inverse-on-surface, #f5f5f5)',
      boxShadow: '0 4px 16px rgba(0,0,0,.24)',
      font: '500 14px/1.35 system-ui, sans-serif',
      textAlign: 'center',
      pointerEvents: 'none',
      opacity: '0',
      transition: 'opacity 160ms ease',
    })
    document.body.appendChild(toast)
  }

  toast.textContent = `${title} · ${body}`
  requestAnimationFrame(() => { toast.style.opacity = '1' })
  if (locationSentToastTimer) clearTimeout(locationSentToastTimer)
  locationSentToastTimer = setTimeout(() => {
    toast.style.opacity = '0'
    setTimeout(() => toast.remove(), 180)
    locationSentToastTimer = null
  }, 2200)
  return true
}

/**
 * Confirms a local location-send notice. Call this only after the sender's
 * player_positions upsert has succeeded; it never subscribes to remote pings.
 * A single quiet notification is reused to avoid one alert per GPS interval.
 */
export async function notifyLocationSent({
  upsertConfirmed = false,
  title = 'Standort gesendet',
  body = 'Dein Standort wurde erfolgreich aktualisiert.',
} = {}) {
  if (upsertConfirmed !== true) return false

  let bridge = null
  try { bridge = window.AndroidShadowPing || null } catch {}
  let isNativeApp = !!bridge
  try {
    if (typeof bridge?.isNativeWrapper === 'function') isNativeApp = !!bridge.isNativeWrapper()
  } catch {}

  if (isNativeApp && typeof bridge?.showLocationSentNotification === 'function') {
    try {
      if (bridge.showLocationSentNotification(title, body) !== false) return true
    } catch {}
  }

  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    return showLocationSentToast(title, body)
  }

  // Background web/PWA fallback: one silent, replaceable notification only.
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return false
  try {
    const registration = swRegistration || await navigator.serviceWorker.ready
    swRegistration = registration
    await registration.showNotification(title, {
      body,
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: 'shadowping-location-sent',
      renotify: false,
      silent: true,
      vibrate: [],
      data: { url: '/' },
    })
    return true
  } catch {
    return false
  }
}

// Vordefinierte Notification-Typen mit individuellem Vibrations-/Ton-Muster.
// Titel + Body kommen übersetzt von den Aufrufern (i18n t()).
export const Notifs = {
  locationSent: (options = {}) => notifyLocationSent(options),
  hunterNearby: (title, body, tag = 'proximity') => notify(title, body, { tag, vibrate: [300, 100, 300, 100, 300], sound: { freq: 720, count: 2 } }),
  gameStarted: (title, body) => notify(title, body, { tag: 'game-start', sound: { freq: 660, count: 1 } }),
  gameEnded: (title, body) => notify(title, body || '', { tag: 'game-end', sound: { freq: 520, count: 2 } }),
  caught: (title, body, tag = 'caught') => notify(title, body, { tag, sound: { freq: 600, count: 1 } }),
  youAreCaught: (title, body) => notify(title, body, { tag: 'you-caught', vibrate: [400, 150, 400], sound: { freq: 440, count: 2 } }),
  targeted: (title, body) => notify(title, body, { tag: 'targeted', sound: { freq: 700, count: 1 } }),
  zoneExit: (title, body) => notify(title, body, { tag: 'zone-exit', vibrate: [400, 100, 400, 100, 400], sound: { freq: 500, count: 3 } }),
}
