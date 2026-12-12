import { useState, useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { useTranslation } from '../lib/i18n'
import { Notifs } from '../lib/notify'

export default function useLocation({ lobbyId, playerId, intervalSeconds = 30, enabled = false }) {
  const { t, lang } = useTranslation()
  const [position,   setPosition]   = useState(null)
  const [error,      setError]      = useState(null)
  const [permission, setPermission] = useState('unknown')
  const [lastReceivedAt, setLastReceivedAt] = useState(undefined)

  const watchRef        = useRef(null)
  const lastPositionRef = useRef(null)
  const lastUploadRef   = useRef(0)   // Timestamp des letzten Uploads
  const uploadingRef    = useRef(false)
  // Ref statt direkter t-Nutzung: der GPS-Watch darf bei einem Sprachwechsel
  // nicht neu gestartet werden (sonst kurzer Upload-Ausfall).
  const tRef           = useRef(t); tRef.current = t
  const langRef        = useRef(lang); langRef.current = lang

  useEffect(() => {
    setLastReceivedAt(undefined)
  }, [lobbyId, playerId])

  useEffect(() => {
    if (!enabled || !lobbyId || !playerId) return

    let active = true

    // Beim (Neu-)Start des Effects den Upload-Timer zurücksetzen.
    // Sonst wartet z.B. nach einem Rollenwechsel (Runner → Hunter)
    // der erste Positions-Upload bis zum vollen Intervall – der
    // Spieler ist in der Zwischenzeit für andere unsichtbar.
    lastUploadRef.current = 0

    const options = {
      enableHighAccuracy: true,
      timeout:            15000,
      maximumAge:         0,
    }

    async function uploadPosition() {
      if (!active || uploadingRef.current || !lastPositionRef.current) return
      uploadingRef.current = true
      const { latitude, longitude, accuracy, heading, speed, timestamp } = lastPositionRef.current
      try {
        // player_positions: immer nur eine Zeile pro Spieler (upsert)
        const recordedAt = new Date(timestamp || Date.now()).toISOString()
        const { data: upsertRow, error: upsertErr } = await supabase
          .from('player_positions')
          .upsert(
            { lobby_id: lobbyId, player_id: playerId,
              latitude, longitude, accuracy, heading, speed,
              recorded_at: recordedAt },
            { onConflict: 'player_id' }
          )
          .select('last_received_at')
          .single()
        if (upsertErr) throw upsertErr
        lastUploadRef.current = Date.now()
        const receivedAt = upsertRow?.last_received_at ?? null
        if (active) setLastReceivedAt(receivedAt)
        void Notifs.locationSent({
          upsertConfirmed: true,
          title: langRef.current === 'en' ? 'Location sent' : 'Standort gesendet',
          body: langRef.current === 'en'
            ? 'Your location was successfully updated.'
            : 'Dein Standort wurde erfolgreich aktualisiert.',
        })
        if (!active) return

        // History für Replay/Heatmap
        const { error: historyErr } = await supabase.from('location_history').insert({
          lobby_id: lobbyId, player_id: playerId,
          latitude, longitude, accuracy, heading, speed,
          recorded_at: recordedAt,
        })
        if (historyErr) console.error('[useLocation] History fehlgeschlagen:', historyErr.message)
      } catch (err) {
        console.error('[useLocation] Positions-Upload fehlgeschlagen:', err.message)
      } finally {
        uploadingRef.current = false
      }
    }

    function handlePosition(coords) {
        if (!active) return
        if (coords.timestamp && Date.now() - coords.timestamp > Math.max(intervalSeconds * 2000, 60000)) return
        setPosition(coords)
        setPermission('granted')
        setError(null)
        lastPositionRef.current = coords

        const now = Date.now()
        const elapsed = now - lastUploadRef.current

        // Beim ersten GPS-Fix sofort hochladen; danach nur wenn
        // das konfigurierte Intervall verstrichen ist.
        //
        // WICHTIG: Kein setInterval! setInterval wird vom Browser
        // gedrosselt wenn der Bildschirm aus ist (Android).
        // Stattdessen prüfen wir die Zeit im watchPosition-Callback,
        // der auch im Hintergrund zuverlässig feuert.
        if (!uploadingRef.current && (lastUploadRef.current === 0 || elapsed >= intervalSeconds * 1000)) {
          uploadPosition()
        }
    }

    const nativeBridge = window.AndroidShadowPing
    if (nativeBridge?.isNativeWrapper?.() && typeof nativeBridge.setGameTracking === 'function') {
      const onNativeLocation = (event) => handlePosition(event.detail)
      window.addEventListener('shadowping-native-location', onNativeLocation)
      const started = nativeBridge.setGameTracking(true, intervalSeconds)
      if (started) {
        return () => {
          active = false
          window.removeEventListener('shadowping-native-location', onNativeLocation)
        }
      }
      window.removeEventListener('shadowping-native-location', onNativeLocation)
    }

    if (!navigator.geolocation) {
      setError(tRef.current('hook.gps.unsupported'))
      return
    }

    watchRef.current = navigator.geolocation.watchPosition(
      (pos) => handlePosition({
        latitude:  pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy:  pos.coords.accuracy,
        heading:   pos.coords.heading,
        speed:     pos.coords.speed,
        timestamp: pos.timestamp,
      }),
      (err) => {
        if (!active) return
        // Nur PERMISSION_DENIED ist tatsächlich eine verweigerte Berechtigung.
        // TIMEOUT und POSITION_UNAVAILABLE sind bei GPS oft vorübergehend.
        if (err.code === 1) setPermission('denied')
        setError(err.message || tRef.current('hook.gps.unsupported'))
        console.error('[useLocation] GPS-Fehler:', err.code, err.message)
      },
      options
    )

    return () => {
      active = false
      if (watchRef.current != null) {
        navigator.geolocation.clearWatch(watchRef.current)
        watchRef.current = null
      }
    }
  }, [enabled, lobbyId, playerId, intervalSeconds])

  useEffect(() => {
    const nativeBridge = window.AndroidShadowPing
    if (!enabled || !lobbyId || !playerId || !nativeBridge?.isNativeWrapper?.() || typeof nativeBridge.setGameTracking !== 'function') return
    return () => nativeBridge.setGameTracking(false, intervalSeconds)
  }, [enabled, lobbyId, playerId])

  return { position, error, permission, lastReceivedAt }
}
