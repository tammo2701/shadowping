// MapLibre-CSS bewusst NICHT hier importieren: ein statischer Import in der
// Einstiegs-Datei würde MapLibre (210 KB) per modulepreload auf JEDE Seite laden,
// auch auf der Auth-Seite. Die CSS liegt stattdessen bei den Karten-Seiten
// (Game/Lobby/Results), die lazy geladen werden.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { LanguageProvider } from './lib/i18n'
import { applyTheme, getTheme, initThemeListener } from './lib/theme'

// Service Worker für Hintergrund-Benachrichtigungen
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .catch(err => console.warn('[SW] Registrierung fehlgeschlagen:', err))
  })
}

// Theme vor dem ersten Render anwenden, damit kein weißer Blitz
// im Dark Mode entsteht und die Wahl einen Reload übersteht.
applyTheme(getTheme())
// Global auf System-Theme-Wechsel hören (auch außerhalb des Settings-Screens).
initThemeListener()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </StrictMode>
)
