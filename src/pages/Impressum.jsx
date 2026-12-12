import { useNavigate } from 'react-router-dom'
import { useTranslation } from '../lib/i18n'

// Öffentliche Seite (ohne Login) – kein Personenname, bewusst privates
// nicht-kommerzielles Hobby-Projekt. Zweisprachig (DE/EN), Umschalter
// setzt die globale App-Sprache.
function LangToggle({ lang, setLang }) {
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label="Language">
      {['de', 'en'].map(l => (
        <button key={l} onClick={() => setLang(l)}
          className="w-8 h-8 rounded-full text-xs font-bold uppercase flex items-center justify-center transition-colors"
          style={{
            background: lang === l ? 'var(--md-primary-container)' : 'transparent',
            color: lang === l ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
          }}>
          {l}
        </button>
      ))}
    </div>
  )
}

export default function Impressum() {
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
          <h1 className="flex-1 text-center m3-title-large" style={{ color: 'var(--md-on-surface)' }}>{t('legal.impressum')}</h1>
          <LangToggle lang={lang} setLang={setLang} />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-6">
        <div className="max-w-prose mx-auto space-y-4 m3-body-medium" style={{ color: 'var(--md-on-surface)' }}>
          {de ? (
            <>
              <p className="m3-body-large font-semibold">Angaben gemäß § 5 DDG</p>

              <p>
                <strong>Anbieter dieses Angebots:</strong><br />
                ShadowPing<br />
                Privates, nicht-kommerzielles Hobby-Projekt
              </p>

              <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>
                Dieses Angebot wird als rein privates, nicht-kommerzielles Freizeitprojekt ohne
                Gewinnerzielungsabsicht betrieben. Für private, nicht-gewerbliche Angebote besteht
                keine gesetzliche Impressumspflicht nach § 5 DDG. Der Anbieter veröffentlicht daher
                bewusst keine personenbezogenen Angaben und nennt das Projekt selbst als Ansprechstelle.
              </p>

              <h2 className="m3-title-medium pt-2">Haftung für Inhalte</h2>
              <p>
                Die Inhalte dieser Website werden mit größter Sorgfalt erstellt. Für Richtigkeit,
                Vollständigkeit und Aktualität der Inhalte wird jedoch keine Gewähr übernommen.
              </p>

              <h2 className="m3-title-medium pt-2">Haftung für Links</h2>
              <p>
                Dieses Angebot enthält Verweise auf externe Websites Dritter, auf deren Inhalte kein
                Einfluss besteht. Für die Inhalte der verlinkten Seiten ist stets der jeweilige Anbieter
                oder Betreiber verantwortlich.
              </p>

              <h2 className="m3-title-medium pt-2">Urheberrecht</h2>
              <p>
                Die durch den Anbieter erstellten Inhalte und Werke auf diesen Seiten unterliegen dem
                deutschen Urheberrecht. Vervielfältigung, Bearbeitung, Verbreitung und jede Art der
                Verwertung außerhalb der Grenzen des Urheberrechts bedürfen der Zustimmung des
                jeweiligen Autors bzw. Erstellers.
              </p>

              <h2 className="m3-title-medium pt-2">Kontakt</h2>
              <p>
                Für Fragen oder Löschungsanfragen kannst du uns per E-Mail erreichen:
                <br />
                <a href="mailto:gps.shadowping@gmail.com" className="hover-tint" style={{ color: 'var(--md-primary)' }}>
                  gps.shadowping@gmail.com
                </a>
              </p>

              <h2 className="m3-title-medium pt-2">Soziale Medien</h2>
              <p>
                Folge uns auf X (Twitter):
                <br />
                <a href="https://x.com/gpsshadowping" target="_blank" rel="noopener noreferrer" className="hover-tint" style={{ color: 'var(--md-primary)' }}>
                  x.com/gpsshadowping
                </a>
              </p>

              <h2 className="m3-title-medium pt-2">Kontakt & Support</h2>
              <p>
                Für Fragen, Feedback oder Löschungsanfragen:
                <br />
                <a href="mailto:gps.shadowping@gmail.com" className="hover-tint" style={{ color: 'var(--md-primary)' }}>
                  gps.shadowping@gmail.com
                </a>
              </p>

              <h2 className="m3-title-medium pt-2">Datenschutz</h2>
              <p>
                Informationen zur Verarbeitung personenbezogener Daten findest du in der{' '}
                <span className="font-semibold">{t('legal.privacy')}</span>.
              </p>
            </>
          ) : (
            <>
              <p className="m3-body-large font-semibold">Information pursuant to § 5 DDG</p>

              <p>
                <strong>Provider of this offer:</strong><br />
                ShadowPing<br />
                Private, non-commercial hobby project
              </p>

              <p className="m3-body-small" style={{ color: 'var(--md-on-surface-variant)' }}>
                This offer is operated as a purely private, non-commercial leisure project without
                profit motive. Private, non-commercial offers are not subject to a legal imprint
                obligation under § 5 DDG. The provider therefore deliberately does not publish any
                personal data and names the project itself as the point of contact.
              </p>

              <h2 className="m3-title-medium pt-2">Liability for Content</h2>
              <p>
                The content of this website is compiled with the greatest care. However, no liability
                is assumed for the accuracy, completeness and timeliness of the content.
              </p>

              <h2 className="m3-title-medium pt-2">Liability for Links</h2>
              <p>
                This offer contains links to external third-party websites over whose content we have
                no influence. The respective provider or operator of the linked pages is always
                responsible for their content.
              </p>

              <h2 className="m3-title-medium pt-2">Copyright</h2>
              <p>
                The content and works created by the provider on these pages are subject to German
                copyright law. Duplication, processing, distribution and any form of exploitation
                beyond the limits of copyright law require the written consent of the respective
                author or creator.
              </p>

              <h2 className="m3-title-medium pt-2">Contact</h2>
              <p>
                For questions or deletion requests, you can reach us via email:
                <br />
                <a href="mailto:gps.shadowping@gmail.com" className="hover-tint" style={{ color: 'var(--md-primary)' }}>
                  gps.shadowping@gmail.com
                </a>
              </p>

              <h2 className="m3-title-medium pt-2">Social Media</h2>
              <p>
                Follow us on X (Twitter):
                <br />
                <a href="https://x.com/gpsshadowping" target="_blank" rel="noopener noreferrer" className="hover-tint" style={{ color: 'var(--md-primary)' }}>
                  x.com/gpsshadowping
                </a>
              </p>

              <h2 className="m3-title-medium pt-2">Contact & Support</h2>
              <p>
                For questions, feedback, or deletion requests:
                <br />
                <a href="mailto:gps.shadowping@gmail.com" className="hover-tint" style={{ color: 'var(--md-primary)' }}>
                  gps.shadowping@gmail.com
                </a>
              </p>

              <h2 className="m3-title-medium pt-2">Privacy</h2>
              <p>
                For information on how personal data is processed, see the{' '}
                <span className="font-semibold">{t('legal.privacy')}</span>.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
