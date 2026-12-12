import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '../lib/i18n'
import { applyTheme, getTheme } from '../lib/theme'

const native = window.AndroidShadowPing || null
const isNativeApp = !!native?.isNativeWrapper?.()

function getAppStatus() {
  if (!native?.getAppStatus) return null
  try {
    const value = native.getAppStatus()
    return typeof value === 'string' ? JSON.parse(value) : value
  } catch { return null }
}

function getNotificationStatus() {
  if (native?.getNotificationPermission) {
    try { return native.getNotificationPermission() } catch {}
  }
  return 'Notification' in window ? Notification.permission : 'unsupported'
}

function getLang() { return localStorage.getItem('shadowping-lang') || 'auto' }
function cleanLabel(value) { return String(value).replace(/^[^\p{L}\p{N}]+/u, '') }

export default function Settings({ onClose }) {
  const { setLang: setProviderLang, t } = useTranslation()
  const [theme, setTheme] = useState(getTheme)
  const [lang, setLang] = useState(getLang)
  const [appStatus, setAppStatus] = useState(null)
  const [notifStatus, setNotifStatus] = useState('checking')
  const [gpsStatus, setGpsStatus] = useState('checking')
  const [camStatus, setCamStatus] = useState('checking')
  const appRef = useRef(null)

  async function queryPermission(name) {
    if (!navigator.permissions?.query) return 'unknown'
    try { return (await navigator.permissions.query({ name })).state } catch { return 'unknown' }
  }

  function refreshAll() {
    setAppStatus(getAppStatus())
    setNotifStatus(getNotificationStatus())
    queryPermission('geolocation').then(setGpsStatus)
    queryPermission('camera').then(setCamStatus)
  }

  useEffect(() => {
    refreshAll()
    window.addEventListener('focus', refreshAll)
    document.addEventListener('visibilitychange', refreshAll)
    return () => {
      window.removeEventListener('focus', refreshAll)
      document.removeEventListener('visibilitychange', refreshAll)
    }
  }, [])

  function requestLocation() {
    navigator.geolocation?.getCurrentPosition(
      () => { setGpsStatus('granted'); refreshAll() },
      () => { setGpsStatus('denied'); refreshAll() },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  async function requestCamera() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      stream.getTracks().forEach(track => track.stop())
      refreshAll()
    } catch { setCamStatus('denied'); refreshAll() }
  }

  function fixHint() {
    const ua = navigator.userAgent || ''
    if (/iPhone|iPad|iPod/i.test(ua)) return t('settings.perm.hint.ios')
    if (/Android/i.test(ua) && !isNativeApp) return t('settings.perm.hint.android')
    return t('settings.perm.hint.desktop')
  }

  function changeTheme(value) {
    setTheme(value)
    applyTheme(value)
  }

  function changeLang(value) {
    setLang(value)
    setProviderLang(value)
  }

  async function requestNotifications() {
    if (native?.requestNotificationPermission) {
      try {
        const granted = await new Promise(resolve => {
          let settled = false
          const finish = value => {
            if (settled) return
            settled = true
            clearTimeout(timeout)
            window.removeEventListener('shadowping-notification-permission', onResult)
            resolve(value)
          }
          const onResult = event => finish(event.detail?.granted === true)
          const timeout = setTimeout(() => finish(null), 60000)
          window.addEventListener('shadowping-notification-permission', onResult)
          if (native.requestNotificationPermission() === true) finish(true)
        })
        setNotifStatus(granted === true || getNotificationStatus() === 'granted' ? 'granted' : granted === false ? 'denied' : getNotificationStatus())
        return
      } catch {}
    }
    if (!('Notification' in window)) {
      alert(t('settings.notif.unsupported.alert'))
      return
    }
    const result = await Notification.requestPermission()
    setNotifStatus(result)
    if (result !== 'granted') alert(t('settings.notif.denied.alert'))
  }

  function openAndroidSettings(type) {
    try {
      if ((type === 'location' || type === 'background') && native?.openLocationSettings) {
        native.openLocationSettings()
        return
      }
      if (type === 'battery' && native?.requestBatteryOptimizationExemption) {
        native.requestBatteryOptimizationExemption()
        return
      }
      native?.openSettings?.(type)
    } catch {}
  }

  function openAppOrDownload() {
    window.location.href = 'shadowping://check-app'
    setTimeout(() => {
      if (document.visibilityState !== 'visible') return
      const link = document.createElement('a')
      link.href = '/shadowping.apk'
      link.download = 'Shadowping.apk'
      document.body.appendChild(link)
      link.click()
      link.remove()
    }, 800)
  }

  function clearLocalData() {
    if (!confirm(t('settings.local.clear.confirm'))) return
    localStorage.clear()
    window.location.href = '/auth'
  }

  function handleAccountDeletion() {
    window.location.href = 'mailto:gps.shadowping@gmail.com?subject=Account%20L%C3%B6schungsanfrage%20-%20ShadowPing&body=Hallo%20ShadowPing-Team%2C%0A%0Aich%20m%C3%B6chte%20meinen%20Account%20und%20alle%20zugeh%C3%B6rigen%20Daten%20l%C3%B6schen%20lassen.%0A%0AMein%20Benutzername%3A%20%0AMeine%20E-Mail%3A%20%0A%0AMit%20freundlichen%20Gr%C3%BC%C3%9Fen'
  }

  const themeOptions = [
    ['light', t('settings.theme.light'), t('settings.theme.light.sub')],
    ['dark', t('settings.theme.dark'), t('settings.theme.dark.sub')],
    ['system', t('settings.theme.system'), t('settings.theme.system.sub')],
  ]

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 md:items-center" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="flex w-full max-w-lg flex-col overflow-hidden shadow-2xl sheet-settings rounded-t-[28px] md:rounded-[28px]"
        style={{ background: 'var(--md-surface-container-low)' }}
        onClick={event => event.stopPropagation()}
      >
        <header className="flex flex-shrink-0 items-center justify-between border-b px-5 pb-3 pt-safe-16"
          style={{ borderColor: 'var(--md-outline-variant)' }}>
          <div className="min-w-0">
            <h2 id="settings-title" className="m3-title-large truncate" style={{ color: 'var(--md-on-surface)' }}>{t('settings.title')}</h2>
            {isNativeApp && <p className="m3-body-small mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>{t('settings.app.badge')}</p>}
          </div>
          <button type="button" onClick={onClose} className="m3-btn m3-btn-tonal min-h-11 flex-shrink-0 px-4"
            aria-label={lang === 'en' ? 'Close settings' : 'Einstellungen schließen'}>
            {lang === 'en' ? 'Done' : 'Fertig'}
          </button>
        </header>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4 pb-safe-16">
          <SettingsSection title={t('settings.section.appearance')}>
            <div className="grid grid-cols-3 gap-2">
              {themeOptions.map(([value, label, description]) => (
                <button key={value} type="button" aria-pressed={theme === value} onClick={() => changeTheme(value)}
                  className="min-h-[64px] rounded-xl px-2 py-2 text-center transition-colors"
                  style={{ background: theme === value ? 'var(--md-secondary-container)' : 'var(--md-surface)', color: theme === value ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)', outline: theme === value ? '2px solid var(--md-primary)' : '1px solid var(--md-outline-variant)', outlineOffset: '-2px' }}>
                  <span className="block text-sm font-semibold">{label}</span>
                  <span className="mt-0.5 block text-[10px] leading-tight">{description}</span>
                </button>
              ))}
            </div>
          </SettingsSection>

          <SettingsSection title={t('settings.lang.title')}>
            <div className="grid grid-cols-3 gap-2">
              {[
                ['auto', cleanLabel(t('settings.lang.auto'))],
                ['de', 'Deutsch'],
                ['en', 'English'],
              ].map(([value, label]) => <button key={value} type="button" aria-pressed={lang === value}
                onClick={() => changeLang(value)} className="m3-btn min-h-11 px-2 text-xs sm:text-sm"
                style={{ background: lang === value ? 'var(--md-primary)' : 'var(--md-surface)', color: lang === value ? 'var(--md-on-primary)' : 'var(--md-on-surface)', border: lang === value ? 'none' : '1px solid var(--md-outline-variant)' }}>
                {label}
              </button>)}
            </div>
          </SettingsSection>

          <SettingsSection title={t('settings.notif.title')}>
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="m3-title-small" style={{ color: 'var(--md-on-surface)' }}>{t('settings.notif.allow')}</p>
                <p className="m3-body-small mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>{isNativeApp ? t('settings.notif.source.native') : t('settings.notif.source.web')}</p>
                <p className="m3-label-small mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                {notifStatus === 'granted' ? t('settings.gps.status.granted') : notifStatus === 'denied' ? t('settings.gps.status.denied') : notifStatus === 'unsupported' ? 'Unsupported' : t('settings.gps.status.prompt')}
                </p>
              </div>
              <button type="button" onClick={requestNotifications} disabled={notifStatus === 'granted' || notifStatus === 'unsupported'}
                className={`m3-switch ${notifStatus === 'granted' ? 'on' : 'off'} disabled:opacity-40`} aria-pressed={notifStatus === 'granted'} aria-label={t('settings.notif.allow')}>
                <span className="m3-switch-thumb" />
              </button>
            </div>
            {notifStatus === 'denied' && <p className="m3-body-small mt-3" style={{ color: 'var(--md-error)' }}>{t('settings.notif.denied.hint')}</p>}
          </SettingsSection>

          <SettingsSection title={t('settings.section.privacy')}>
            {isNativeApp ? (
              <SettingLine title={t('settings.gps.title')} detail={t('settings.perm.native.hint')}>
                <ActionButton onClick={() => appRef.current?.scrollIntoView({ behavior: 'smooth' })}>{t('settings.perm.native.open')}</ActionButton>
              </SettingLine>
            ) : (
              <PermissionLine title={t('settings.gps.title')} detail={t('settings.gps.desc')} status={gpsStatus}
                onRequest={requestLocation} hint={gpsStatus === 'denied' ? fixHint() : null} t={t} />
            )}
            {!isNativeApp && <PermissionLine title={t('settings.camera.title')} detail={t('settings.camera.desc')}
              status={camStatus} onRequest={requestCamera} hint={camStatus === 'denied' ? fixHint() : null} t={t} />}
            <SettingLine title={t('settings.local.title')} detail={t('settings.local.desc')}>
              <ActionButton danger onClick={clearLocalData}>{t('settings.local.clear')}</ActionButton>
            </SettingLine>
            <SettingLine title={t('settings.account.delete.title')} detail={t('settings.account.delete.desc')}>
              <ActionButton danger onClick={handleAccountDeletion}>{t('settings.account.delete.btn')}</ActionButton>
            </SettingLine>
          </SettingsSection>

          {isNativeApp && <div ref={appRef}>
            <SettingsSection title={t('settings.section.app')}>
              {appStatus ? <>
                <StatusLine title={t('settings.app.location.title')} detail={t('settings.app.location.game.hint')} status={appStatus.locationPermission} t={t} />
                {appStatus.locationPermission !== 'always' && <ActionButton onClick={() => openAndroidSettings('location')}>{t('settings.app.android.open')}</ActionButton>}
                <StatusLine title={t('settings.app.background.title')} detail={t('settings.app.background.desc')} status={appStatus.backgroundLocationPermission ? 'always' : 'denied'} t={t} />
                {!appStatus.backgroundLocationPermission && <ActionButton onClick={() => openAndroidSettings('background')}>{t('settings.app.android.open')}</ActionButton>}
                <StatusLine title={t('settings.app.camera.title')} detail={t('settings.app.camera.hint')} status={appStatus.cameraPermission} t={t} />
                {appStatus.cameraPermission !== 'granted' && <ActionButton onClick={() => openAndroidSettings('camera')}>{t('settings.app.android.open')}</ActionButton>}
                <StatusLine title={t('settings.app.battery.title')} detail={t('settings.app.battery.desc')} status={appStatus.batteryOptimizationIgnored ? 'granted' : 'denied'} t={t} />
                {!appStatus.batteryOptimizationIgnored && <ActionButton onClick={() => openAndroidSettings('battery')}>{t('settings.app.battery.disable')}</ActionButton>}
              </> : <p className="m3-body-small py-2" style={{ color: 'var(--md-on-surface-variant)' }}>{t('settings.app.status.fail')}</p>}
            </SettingsSection>
          </div>}

          <SettingsSection title={t('settings.section.about')}>
            <SettingLine title="ShadowPing" detail="1.2" />
            <SettingLine title={t('settings.about.platform')} detail={isNativeApp ? cleanLabel(t('settings.about.platform.android')) : cleanLabel(t('settings.about.platform.web'))} />
            <SettingLine title={t('settings.about.developer')} detail="tammo2701" />
          </SettingsSection>

          {!isNativeApp && <SettingsSection title={t('settings.about.native.title')}>
            <SettingLine title={t('settings.about.native.desc')}>
              <ActionButton onClick={openAppOrDownload}>{t('settings.about.native.btn')}</ActionButton>
            </SettingLine>
          </SettingsSection>}
          <p className="m3-label-small py-6 text-center" style={{ color: 'var(--md-on-surface-variant)' }}>ShadowPing · 1.2</p>
        </div>
      </section>
    </div>
  )
}

function SettingsSection({ title, children }) {
  return <section className="rounded-[28px] p-5" style={{ background: 'var(--md-surface-container-low)' }}>
    <h3 className="m3-title-small mb-3" style={{ color: 'var(--md-on-surface)' }}>{title}</h3>
    {children}
  </section>
}

function SettingLine({ title, detail, children }) {
  return <div className="settings-line">
    <div className="min-w-0 py-2">
      <p className="m3-title-small" style={{ color: 'var(--md-on-surface)' }}>{title}</p>
      {detail && <p className="m3-body-small mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>{detail}</p>}
    </div>
    {children}
  </div>
}

function PermissionLine({ title, detail, status, onRequest, hint, t }) {
  const granted = status === 'granted'
  const denied = status === 'denied'
  const label = granted ? t('settings.gps.status.granted') : denied ? t('settings.gps.status.denied') : status === 'prompt' ? t('settings.gps.status.prompt') : t('settings.gps.status.unknown')
  return <div className="settings-line settings-line-column">
    <div className="flex w-full items-baseline justify-between gap-3">
      <p className="m3-title-small" style={{ color: 'var(--md-on-surface)' }}>{title}</p>
      <span className="m3-label-small" style={{ color: denied ? 'var(--md-error)' : 'var(--md-on-surface-variant)' }}>{label}</span>
    </div>
    {detail && <p className="w-full m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>{detail}</p>}
    {!granted && !denied && <ActionButton onClick={onRequest}>{t('perm.allow')}</ActionButton>}
    {denied && hint && <p className="w-full m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>{hint}</p>}
  </div>
}

function StatusLine({ title, detail, status, t }) {
  let label = status || '…'
  if (status === 'granted' || status === 'always') label = cleanLabel(t('settings.perm.always'))
  else if (status === 'while-in-use') label = cleanLabel(t('settings.perm.while-in-use'))
  else if (status === 'denied') label = cleanLabel(t('perm.denied'))
  return <SettingLine title={title} detail={detail}>
    <span className="m3-label-small flex-shrink-0" style={{ color: status === 'denied' ? 'var(--md-error)' : 'var(--md-on-surface-variant)' }}>{label}</span>
  </SettingLine>
}

function ActionButton({ onClick, children, danger = false, disabled = false }) {
  return <button type="button" onClick={onClick} disabled={disabled}
    className={`m3-btn min-h-11 flex-shrink-0 px-4 disabled:opacity-50 ${danger ? 'm3-btn-outlined' : 'm3-btn-tonal'}`}
    style={danger ? { color: 'var(--md-error)', borderColor: 'var(--md-error)' } : undefined}>
    {children}
  </button>
}
