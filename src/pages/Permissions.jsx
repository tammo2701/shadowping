import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { PERMISSIONS_KEY } from '../lib/constants'
import { useTranslation } from '../lib/i18n'

const STATUS = { idle: 'idle', asking: 'asking', granted: 'granted', denied: 'denied', unavailable: 'unavailable' }

function getAndroidBridge() {
  try {
    return window.AndroidShadowPing || null
  } catch {
    return null
  }
}

export default function Permissions() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const bridge = getAndroidBridge()

  const [location,      setLocation]      = useState(STATUS.idle)
  const [notifications, setNotifications] = useState(STATUS.idle)
  const [camera,        setCamera]        = useState(STATUS.idle)

  useEffect(() => { checkExisting() }, [])

  async function checkExisting() {
    if (navigator.permissions) {
      try {
        const geo = await navigator.permissions.query({ name: 'geolocation' })
        if (geo.state === 'granted') setLocation(STATUS.granted)
        if (geo.state === 'denied')  setLocation(STATUS.denied)
      } catch {}
    }
    if (bridge?.isNativeWrapper?.()) {
      const nativeStatus = bridge.getNotificationPermission?.()
      if (nativeStatus === 'granted') setNotifications(STATUS.granted)
      else if (nativeStatus === 'denied') setNotifications(STATUS.denied)
      else setNotifications(STATUS.unavailable)
    } else if ('Notification' in window) {
      if (Notification.permission === 'granted') setNotifications(STATUS.granted)
      if (Notification.permission === 'denied')  setNotifications(STATUS.denied)
    } else { setNotifications(STATUS.unavailable) }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera(STATUS.unavailable)
    } else {
      try {
        const cam = await navigator.permissions.query({ name: 'camera' })
        if (cam.state === 'granted') setCamera(STATUS.granted)
        if (cam.state === 'denied')  setCamera(STATUS.denied)
      } catch {}
    }
  }

  async function requestLocation() {
    setLocation(STATUS.asking)
    try {
      await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 10000 }))
      setLocation(STATUS.granted)
    } catch { setLocation(STATUS.denied) }
  }

  async function requestNotifications() {
    setNotifications(STATUS.asking)
    try {
      let nativeWrapper = false
      try { nativeWrapper = !!bridge?.isNativeWrapper?.() } catch {}
      if (nativeWrapper && typeof bridge.requestNotificationPermission === 'function') {
        const result = await new Promise(resolve => {
          let settled = false
          const finish = granted => {
            if (settled) return
            settled = true
            clearTimeout(timeout)
            window.removeEventListener('shadowping-notification-permission', onResult)
            resolve(granted)
          }
          const onResult = event => finish(event.detail?.granted === true)
          const timeout = setTimeout(() => finish(null), 60000)
          window.addEventListener('shadowping-notification-permission', onResult)
          try {
            if (bridge.requestNotificationPermission() === true) finish(true)
          } catch { finish(false) }
        })
        let nativeStatus = null
        try { nativeStatus = bridge.getNotificationPermission?.() } catch {}
        setNotifications(result === true || nativeStatus === 'granted' ? STATUS.granted : result === false || nativeStatus === 'denied' ? STATUS.denied : STATUS.unavailable)
        return
      }
      if (!('Notification' in window)) { setNotifications(STATUS.unavailable); return }
      const r = await Notification.requestPermission()
      setNotifications(r === 'granted' ? STATUS.granted : STATUS.denied)
    } catch { setNotifications(STATUS.denied) }
  }

  async function requestCamera() {
    setCamera(STATUS.asking)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      stream.getTracks().forEach(t => t.stop())
      setCamera(STATUS.granted)
    } catch { setCamera(STATUS.denied) }
  }

  function finish() {
    localStorage.setItem(PERMISSIONS_KEY, JSON.stringify({ askedAt: Date.now(), location, notifications }))
    navigate('/dashboard', { replace: true })
  }

  const locationDone      = location      !== STATUS.idle && location      !== STATUS.asking
  const notificationsDone = notifications !== STATUS.idle && notifications !== STATUS.asking
  const cameraDone        = camera        !== STATUS.idle && camera        !== STATUS.asking
  const requiredGranted   = location === STATUS.granted && notifications === STATUS.granted
  const allDone           = locationDone && notificationsDone && cameraDone

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--md-background)' }}>

      {/* Header */}
      <div className="px-5 text-center" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 48px)', paddingBottom: '24px' }}>
        <div className="w-20 h-20 rounded-[28px] flex items-center justify-center mx-auto mb-5"
             style={{ background: 'var(--md-primary-container)' }}>
          <svg width="40" height="40" viewBox="0 0 40 40" fill="none">
            <circle cx="20" cy="20" r="16" stroke="var(--md-primary)" strokeWidth="2.5"/>
            <circle cx="20" cy="20" r="6" fill="var(--md-primary)"/>
            <circle cx="20" cy="20" r="11" stroke="var(--md-primary)" strokeWidth="1.5" strokeDasharray="3 3"/>
          </svg>
        </div>
        <h1 className="m3-headline-medium mb-2" style={{ color: 'var(--md-on-background)' }}>
          {t('perm.title')}
        </h1>
        <p className="m3-body-medium" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('perm.subtitle')}
        </p>
      </div>

      {/* Cards */}
      <div className="flex-1 px-4 space-y-3">
        <PermCard
          id="location" icon="📍" title={t('perm.location.title')} required
          subtitle={t('perm.location.sub')}
          status={location} onRequest={requestLocation}
        />
        <PermCard
          id="notifications" icon="🔔" title={t('perm.notif.title')} required
          subtitle={t('perm.notif.sub')}
          status={notifications} onRequest={requestNotifications}
        />
        <PermCard
          id="camera" icon="📷" title={t('perm.camera.title')}
          subtitle={t('perm.camera.sub')}
          status={camera} onRequest={requestCamera}
        />
      </div>

      {/* Footer */}
      <div className="px-4 pt-6" style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 32px)' }}>
        {requiredGranted && (
          <p className="text-center m3-label-large mb-4" style={{ color: 'var(--md-primary)' }}>
            {t('perm.ready')}
          </p>
        )}
        <button onClick={finish}
          disabled={!locationDone || !notificationsDone}
          className="m3-btn m3-btn-filled w-full py-4 text-base disabled:opacity-40">
          {requiredGranted ? t('perm.continue') : allDone ? t('perm.continue.warn') : t('perm.continue.wait')}
        </button>
        {(!locationDone || !notificationsDone) && (
          <button onClick={finish}
            className="w-full text-center py-3 mt-2 m3-label-large"
            style={{ color: 'var(--md-on-surface-variant)' }}>
            {t('perm.skip')}
          </button>
        )}
      </div>
    </div>
  )
}

function PermCard({ id, icon, title, subtitle, required, status, onRequest }) {
  const { t } = useTranslation()
  const isGranted     = status === STATUS.granted
  const isDenied      = status === STATUS.denied
  const isAsking      = status === STATUS.asking
  const isUnavailable = status === STATUS.unavailable
  const isIdle        = status === STATUS.idle

  const bg = isGranted ? 'var(--md-primary-container)'
    : isDenied ? 'var(--md-error-container)'
    : 'var(--md-surface-container-low)'

  return (
    <div className="rounded-[20px] p-4 transition-all" style={{ background: bg }}>
      <div className="flex items-start gap-4">
        <span className="text-2xl mt-0.5 flex-shrink-0">{icon}</span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-0.5">
            <h3 className="m3-title-small" style={{ color: 'var(--md-on-surface)' }}>{title}</h3>
            {required && (
              <span className="m3-label-small px-2 py-0.5 rounded-full"
                    style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}>
                {t('perm.required')}
              </span>
            )}
          </div>
          <p className="m3-body-small mb-3" style={{ color: 'var(--md-on-surface-variant)' }}>{subtitle}</p>

          {isIdle && !isUnavailable && (
            <button onClick={onRequest} className="m3-btn m3-btn-filled py-2 px-5 text-sm">
              {t('perm.allow')}
            </button>
          )}
          {isAsking && (
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 border-2 border-t-transparent rounded-full animate-spin"
                   style={{ borderColor: 'var(--md-primary)' }} />
              <span className="m3-label-medium" style={{ color: 'var(--md-on-surface-variant)' }}>{t('perm.waiting')}</span>
            </div>
          )}
          {isGranted && (
            <div className="flex items-center gap-2">
              <div className="w-5 h-5 rounded-full flex items-center justify-center"
                   style={{ background: 'var(--md-primary)' }}>
                <svg className="w-3 h-3" fill="none" stroke="var(--md-on-primary)" viewBox="0 0 24 24" strokeWidth="3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <span className="m3-label-medium" style={{ color: 'var(--md-primary)' }}>{t('perm.granted')}</span>
            </div>
          )}
          {isDenied && (
            <div>
              <div className="flex items-center gap-2 mb-1">
                <div className="w-5 h-5 rounded-full flex items-center justify-center"
                     style={{ background: 'var(--md-error)' }}>
                  <svg className="w-3 h-3" fill="none" stroke="var(--md-on-error)" viewBox="0 0 24 24" strokeWidth="3">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </div>
                <span className="m3-label-medium" style={{ color: 'var(--md-error)' }}>{t('perm.denied')}</span>
              </div>
              <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('perm.denied.hint')}
              </p>
            </div>
          )}
          {isUnavailable && (
            <span className="m3-label-small" style={{ color: 'var(--md-on-surface-variant)' }}>
              {bridge?.isNativeWrapper?.() && id === 'notifications'
                ? t('perm.notif.native')
                : t('perm.unavailable')}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
