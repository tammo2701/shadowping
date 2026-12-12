// Stabile, persistente Geräte-ID pro Browser/App-Installation.
// Grundlage der Sperre „ein Account = ein Gerät pro Lobby":
// lobby_players.device_id wird beim Beitritt gesetzt, und ein fremdes
// Gerät (abweichende device_id an derselben Lobby) wird blockiert.
const KEY = 'shadowping.device_id'

export function getDeviceId() {
  try {
    let id = localStorage.getItem(KEY)
    if (!id) {
      id = crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      localStorage.setItem(KEY, id)
    }
    return id
  } catch {
    return 'anonymous'
  }
}
