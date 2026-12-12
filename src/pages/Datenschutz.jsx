import { useNavigate } from 'react-router-dom'
import { useTranslation } from '../lib/i18n'

function LangToggle({ lang, setLang }) {
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label="Language">
      {['de', 'en'].map(l => (
        <button key={l} onClick={() => setLang(l)}
          className="w-8 h-8 rounded-full text-xs font-bold uppercase flex items-center justify-center transition-colors"
          style={{
            color: lang === l ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
            background: lang === l ? 'var(--md-primary-container)' : 'transparent',
          }}>
          {l}
        </button>
      ))}
    </div>
  )
}

export default function Datenschutz() {
  const navigate = useNavigate()
  const { t, lang, setLang } = useTranslation()
  const de = lang === 'de'

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--md-background)' }}>
      <div className="pt-safe border-b" style={{ background: 'var(--md-surface)', borderColor: 'var(--md-outline-variant)' }}>
        <div className="m3-top-bar">
          <button onClick={() => navigate(-1)} aria-label={t('common.back')}
            className="w-10 h-10 flex items-center justify-center rounded-full hover-tint transition-colors">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface)" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="flex-1 text-center m3-title-large" style={{ color: 'var(--md-on-surface)' }}>{t('legal.privacy')}</h1>
          <LangToggle lang={lang} setLang={setLang} />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-6">
        <div className="max-w-prose mx-auto space-y-4 m3-body-medium" style={{ color: 'var(--md-on-surface)' }}>
          {de ? (
            <>
              <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>
                Dieses Angebot wird als rein privates, nicht-kommerzielles Freizeitprojekt ohne
                Gewinnerzielungsabsicht betrieben. Es werden keine personenbezogenen Daten zu
                Werbe-, Vermarktungs- oder Profiling-Zwecken verarbeitet.
              </p>

              <h2 className="m3-title-medium pt-2">1. Verantwortlicher</h2>
              <p>
                Verantwortlich für dieses Angebot ist der Anbieter von <strong>ShadowPing</strong>,
                ein privates, nicht-kommerzielles Hobby-Projekt. Der Anbieter veröffentlicht
                bewusst keine personenbezogenen Angaben; das Projekt selbst dient als Ansprechstelle.
              </p>

              <h2 className="m3-title-medium pt-2">2. Verarbeitete Daten</h2>
              <p>Um die App bereitzustellen, werden folgende Daten verarbeitet:</p>
              <ul className="list-disc list-inside space-y-1">
                <li>Kontoangaben (E-Mail-Adresse und Username) zur Anmeldung sowie dein Anzeigename zur Darstellung für andere Spieler.</li>
                <li>Spieldaten wie Lobby, Spitzname, Rolle, Team, Ereignisse und Ergebnis zur Durchführung und Auswertung der Spiele.</li>
                <li>Standortdaten während eines aktiven Spiels für Karte und Entfernungsberechnung. Die aktuelle Position wird überschrieben; zusätzliche GPS-Punkte werden als Standortverlauf für die Ergebnis-/Replay-Ansicht gespeichert. Im App-Code ist keine automatische Löschung dieses Verlaufs eingerichtet.</li>
                <li>Freundesliste und Username, damit du Freunde finden, hinzufügen und einladen kannst.</li>
                <li>Lobby-Einladungen und Ereignisse sowie Online-Status (letzter Aktivitätszeitpunkt), damit Einladungen und Spielstatus funktionieren und Freunde deinen Online-Status sehen.</li>
                <li>Eine zufällig erzeugte Installations-ID zur Gerätebegrenzung pro Lobby sowie während des Spiels optional Akkustand und Ladezustand.</li>
                <li>Technische Zugriffsdaten (IP-Adresse, User-Agent) durch den Hosting-Anbieter.</li>
              </ul>

              <h2 className="m3-title-medium pt-2">3. Rechtsgrundlagen</h2>
              <p>
                Soweit die Datenschutz-Grundverordnung (DSGVO) Anwendung findet, erfolgt die
                Verarbeitung auf Grundlage von Art. 6 Abs. 1 lit. b DSGVO (Vertragserfüllung),
                Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse an einem funktionierenden
                Angebot) sowie Art. 6 Abs. 1 lit. a DSGVO (Einwilligung, z. B. beim Zugriff auf
                den Standort).
              </p>

              <h2 className="m3-title-medium pt-2">4. Dienste und Empfänger</h2>
              <ul className="list-disc list-inside space-y-1">
                <li><strong>Hosting:</strong> Cloudflare Pages (Cloudflare, Inc.) – Auslieferung der Website.</li>
                <li><strong>Backend &amp; Datenbank:</strong> Supabase (Supabase, Inc.) – Nutzerkonten, Spieldaten, Realtime-Verbindungen.</li>
                <li><strong>Karten:</strong> OpenFreeMap / MapLibre – Kartendaten und Anzeige der Karte.</li>
                <li><strong>Ortssuche:</strong> Nominatim – verarbeitet die eingegebene Suchanfrage für einen Spielbereich.</li>
                <li><strong>Anmeldung:</strong> Bei Nutzung eines Social-Logins (z. B. Google) wird das Konto über den jeweiligen Anbieter authentifiziert.</li>
              </ul>
              <p>
                Die Verarbeitung durch diese Anbieter kann auch außerhalb der EU erfolgen
                (insbesondere in den USA). Soweit erforderlich, sind die Anbieter unter dem
                EU-US Data Privacy Framework zertifiziert oder bieten sonstige Garantien nach
                Art. 44 ff. DSGVO.
              </p>

              <h2 className="m3-title-medium pt-2">5. Speicherdauer</h2>
              <p>
                Die aktuelle Position wird während des Spiels überschrieben. Zusätzliche
                Standortverlaufspunkte werden für die Ergebnis-/Replay-Ansicht gespeichert; der
                App-Code legt dafür keine automatische Aufbewahrungsfrist fest. Auch die konkrete
                Aufbewahrung anderer Spiel- und Kontodaten hängt von der aktiven Datenbankkonfiguration
                ab. Der Online-Status wird anhand des letzten Aktivitätszeitpunkts nach etwa 90
                Sekunden als offline angezeigt. Eine Kontolöschung kann per E-Mail an
                gps.shadowping@gmail.com angefragt werden; eine automatische Löschung aus der App
                ist derzeit nicht implementiert. Das Löschen lokaler App-Daten entfernt keine
                Serverdaten.
              </p>

              <h2 className="m3-title-medium pt-2">6. Deine Rechte</h2>
              <p>
                Für Anfragen zu Auskunft, Berichtigung oder Löschung wende dich an
                gps.shadowping@gmail.com. Schreibe an diese Adresse eine Mail das du deine Daten löschen möchtest. Deine Daten werden dann so schnell wie möglich von all unseren Servern entfernt. Die Einstellungen löschen lokale Browserdaten; eine
                Kontolöschung und serverseitige Datenlöschung werden dadurch nicht ausgelöst.
              </p>
              <p>
                Wenn du der Ansicht bist, dass die Verarbeitung rechtswidrig ist, kannst du dich
                an eine Datenschutz-Aufsichtsbehörde wenden.
              </p>

              <h2 className="m3-title-medium pt-2">7. Kontakt</h2>
              <p>
                Für Anfragen zum Datenschutz wende dich an den Anbieter von <strong>ShadowPing</strong> –
                als Ansprechstelle dient das Projekt selbst und .
              </p>
            </>
          ) : (
            <>
              <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>
                This offer is operated as a purely private, non-commercial leisure project without
                profit motive. No personal data is processed for advertising, marketing or profiling
                purposes.
              </p>

              <h2 className="m3-title-medium pt-2">1. Responsible Party</h2>
              <p>
                The provider of <strong>ShadowPing</strong>, a private, non-commercial hobby project,
                is responsible for this offer. The provider deliberately does not publish any personal
                details; the project itself serves as the point of contact.
              </p>

              <h2 className="m3-title-medium pt-2">2. Data Processed</h2>
              <p>To provide the app, the following data is processed:</p>
              <ul className="list-disc list-inside space-y-1">
                <li>Account details (email address and username) for signing in, plus your display name shown to other players.</li>
                <li>Game data such as lobby, nickname, role, team, events and results to run and review matches.</li>
                <li>Location data during an active match for the map and distance calculation. The current position is overwritten; additional GPS samples are stored as location history for the results/replay view. The app source does not define automatic deletion of this history.</li>
                <li>Friends list and username, so you can find, add and invite friends in the app.</li>
                <li>Lobby invitations and events, plus last activity time, so invitations and match status work and friends can see your online status.</li>
                <li>A randomly generated installation ID for the one-device-per-lobby limit, and optionally battery level/charging state during a match.</li>
                <li>Technical access data (IP address, user agent) by the hosting provider.</li>
              </ul>

              <h2 className="m3-title-medium pt-2">3. Legal Bases</h2>
              <p>
                To the extent the General Data Protection Regulation (GDPR) applies, processing is
                based on Art. 6(1)(b) GDPR (performance of a contract), Art. 6(1)(f) GDPR
                (legitimate interest in a functioning offer) and Art. 6(1)(a) GDPR (consent, e.g.
                when accessing your location).
              </p>

              <h2 className="m3-title-medium pt-2">4. Services and Recipients</h2>
              <ul className="list-disc list-inside space-y-1">
                <li><strong>Hosting:</strong> Cloudflare Pages (Cloudflare, Inc.) – delivering the website.</li>
                <li><strong>Backend &amp; database:</strong> Supabase (Supabase, Inc.) – user accounts, game data, realtime connections.</li>
                <li><strong>Maps:</strong> OpenFreeMap / MapLibre – map data and map display.</li>
                <li><strong>Place search:</strong> Nominatim – processes the search text entered for a play area.</li>
                <li><strong>Sign-in:</strong> If you use a social login (e.g. Google), your account is authenticated via the respective provider.</li>
              </ul>
              <p>
                Processing by these providers may also take place outside the EU (in particular in
                the USA). Where required, the providers are certified under the EU-US Data Privacy
                Framework or offer other safeguards in accordance with Art. 44 et seqq. GDPR.
              </p>

              <h2 className="m3-title-medium pt-2">5. Retention Period</h2>
              <p>
                The current position is overwritten during a match. Additional location-history
                samples are stored for the results/replay view; the app source defines no automatic
                retention period for them. Retention of other account and game data also depends on
                the active database configuration. Online status is shown as offline after about 90
                seconds without activity. Account deletion can be requested by email at
                gps.shadowping@gmail.com; automatic account or server-data deletion is not
                implemented in the app. Clearing local app data does not delete server data.
              </p>

              <h2 className="m3-title-medium pt-2">6. Your Rights</h2>
              <p>
                For access, correction or deletion requests, contact gps.shadowping@gmail.com.
                Clearing local browser data in Settings does not delete the account or server data.
              </p>
              <p>
                If you believe that the processing is unlawful, you can contact a data protection
                supervisory authority.
              </p>

              <h2 className="m3-title-medium pt-2">7. Contact</h2>
              <p>
                For privacy enquiries, contact the provider of <strong>ShadowPing</strong> – the
                project itself serves as the point of contact.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
