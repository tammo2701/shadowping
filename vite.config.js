import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// WICHTIG: Kein VitePWA-Plugin!
// Das Plugin erzeugt beim Build einen Workbox-Service-Worker, der
// public/sw.js überschreibt (self.skipWaiting() + clientsClaim()).
// Dadurch würde die App bei jedem Update mitten im Spiel neu laden
// und die NOTIFY-Nachrichten des eigenen Service Workers wären tot.
// Der eigene Service Worker (public/sw.js) wird stattdessen 1:1
// in den dist-Ordner kopiert und von main.jsx registriert.
export default defineConfig({
  plugins: [
    react(),
  ],
  build: {
    // Modernes ES2022-Target: vermeidet unnötige Legacy-Transpilierung
    // (audit "Veraltetes JavaScript"). Die PWA läuft in modernen Browsern
    // und im (stets aktuellen) Android-System-WebView – es2022 ist sicher.
    target: 'es2022',
    // Kein manualChunks für MapLibre: die Objekt-Form erzeugt für den
    // gebündelten Chunk ein <link rel="modulepreload"> in der Einstiegs-HTML
    // → MapLibre würde auf JEDER Seite (auch Auth) heruntergeladen.
    // Vite splitter den von mehreren lazy-Seiten (Game/Lobby/Results)
    // geteilten maplibre-gl-Chunk automatisch und lädt ihn erst dort.
  },
})
