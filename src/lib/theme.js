// Theme-Handling: localStorage + data-theme-Attribut auf <html>.
// Wird beim App-Start (main.jsx) und in den Einstellungen genutzt,
// damit das gewählte Theme einen Reload übersteht.

export function getTheme() {
  return localStorage.getItem('shadowping-theme') || 'system'
}

export function applyTheme(theme) {
  const root = document.documentElement
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const isDark = theme === 'dark' || (theme === 'system' && mq.matches)
  const prev = root.getAttribute('data-theme')
  root.setAttribute('data-theme', isDark ? 'dark' : 'light')
  localStorage.setItem('shadowping-theme', theme)
  try { window.AndroidShadowPing?.setTheme?.(isDark) } catch {}
  // Browser-Statusleiste / iOS-Statusbar an das Theme angleichen.
  // Wert entspricht exakt --md-background, damit keine sichtbare Naht entsteht.
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', isDark ? '#111418' : '#F8FAFE')
  // Geändertes Theme ankündigen → z.B. die Map wechselt den Style live
  if (prev !== root.getAttribute('data-theme')) {
    window.dispatchEvent(new CustomEvent('shadowping-theme', { detail: isDark ? 'dark' : 'light' }))
  }
}

// Global auf System-Theme-Wechsel hören (funktioniert auch auf Seiten,
// auf denen kein Settings-Screen offen ist, z.B. im Spiel). Setzt im
// 'system'-Modus das Theme automatisch nach.
export function initThemeListener() {
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => { if (getTheme() === 'system') applyTheme('system') }
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}

export function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark'
}

// Map-Style passend zum aktuellen Theme. OpenFreeMap liefert für 'dark'
// einen dunklen, für 'positron' einen hellen Basis-Style. Der zweite
// Eintrag ist der Fallback, falls der erste Style-Server Fehler liefert.
const MAP_STYLES_LIGHT = [
  'https://tiles.openfreemap.org/styles/positron',
  'https://demotiles.maplibre.org/style.json',
]
const MAP_STYLES_DARK = [
  'https://tiles.openfreemap.org/styles/dark',
  'https://demotiles.maplibre.org/style.json',
]
export function getMapStyles() {
  return isDarkTheme() ? MAP_STYLES_DARK : MAP_STYLES_LIGHT
}
