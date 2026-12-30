// app/mein-konto/page.tsx
import { formatEventDate, isArchived } from '../lib/event-date'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { getCurrentGuestUser } from '../lib/guest-auth'
import { getCurrentUser } from '../lib/auth'
import { hideAccountInvite, logoutGuestUser, saveAnswerToAccount, updateGuestProfile } from './actions'
import { buttonClass, inputClass, Notice, type NoticeTone } from '../ui/kit'
import AccountPushToggle from './account-push-toggle'
import { accountToolLinks, type AccountToolLink } from '../lib/account-tools'
import { answerState, loadAccountEvents, type AnswerState } from '../lib/account-events'
import { loadOpenPolls } from '../lib/poll-status'
import { savableByEmail, type SavableAnswer, type SaveResult } from '../lib/save-answer'
import { Suspense } from 'react'
import { loadToolOverviews } from '../lib/tool-overview'


/**
 * Persönliches Dashboard eines eingeloggten Nutzer-Kontos: Reihen & Termine mit
 * Antwortstatus stehen bewusst ganz oben, da das der eigentliche Zweck des Bereichs ist
 * (Feedback nach dem ersten Rollout: Konto-Verwaltung wirkte hier zu dominant). Antworten
 * funktionieren über die bestehende Termin-Seite ganz ohne Token in der URL, da die
 * Identität dort über die Gast-Session aufgelöst wird. Passwort/E-Mail/Löschen leben in
 * einer eigenen Unterseite (/mein-konto/account, hinter einem einzelnen Button), "Deine
 * Angaben" ist zwar weiterhin hier (nicht in der Unterseite, da es Reihen-Antworten direkt
 * beeinflusst), aber bewusst ganz unten - beides ist nur beim ersten Einrichten oder
 * gelegentlich relevant, nicht bei jedem Besuch.
 */
export default async function MeinKontoPage({ searchParams }: { searchParams: Promise<{ answer?: string | string[] }> }) {
  const guestUser = await getCurrentGuestUser()
  if (!guestUser) redirect('/mein-konto/login')

  // Nur relevant, falls DIESES Konto auch gerade in der Verwaltung eingeloggt ist (eigenes
  // Cookie, siehe app/lib/auth.ts) - z.B. ein Moderator, der bei einer fremden Reihe auch
  // ganz normal als Nutzer teilnimmt. Bekommt dann einen direkten Wechsel-Link zurück,
  // ohne sich manuell zum Dashboard durchklicken zu müssen (wichtig v.a. in der
  // installierten PWA).
  const user = await getCurrentUser()

  const { memberships, participantBySeriesId, rsvpByEvent, participantByEvent, inviteByEvent, otherEvents } = await loadAccountEvents(guestUser.id)
  const polls = await loadOpenPolls([
    ...memberships.flatMap(({ series }) => series.events.filter(event => !isArchived(event)).map(event => ({
      event: { ...event, series }, rsvp: participantBySeriesId.get(series.id)?.rsvps.find(r => r.eventId === event.id)
    }))),
    ...otherEvents.map(event => ({ event, rsvp: rsvpByEvent.get(event.id) }))
  ], guestUser)

  const { answer } = await searchParams
  const saveResult = typeof answer === 'string' && Object.hasOwn(SAVE_RESULTS, answer) ? SAVE_RESULTS[answer as SaveResult] : null
  const savable = await savableByEmail(guestUser)

  return (
    <main className="min-h-screen bg-gray-100 dark:bg-gray-900 py-12 px-4">
      <div className="max-w-2xl mx-auto space-y-8">

        <div className="flex justify-between items-center bg-white dark:bg-gray-800 p-6 rounded-lg shadow flex-wrap gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Mein Konto</h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">{guestUser.email}</p>
          </div>
          <div className="flex gap-2 flex-wrap items-center">
            {user && (
              <Link href="/admin" className="bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 px-4 py-2 rounded hover:bg-emerald-200 dark:hover:bg-emerald-900 transition text-sm font-medium flex items-center">
                🔀 Verwaltung ({user.email})
              </Link>
            )}
            <AccountPushToggle vapidPublicKey={process.env.VAPID_PUBLIC_KEY || null} />
            <Link href="/mein-konto/account" className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 px-4 py-2 rounded hover:bg-gray-200 dark:hover:bg-gray-600 transition text-sm font-medium flex items-center">
              ⚙️ Konto-Einstellungen
            </Link>
            <form action={logoutGuestUser}>
              <button type="submit" className="bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-100 px-4 py-2 rounded hover:bg-gray-300 dark:hover:bg-gray-600 transition text-sm font-medium">
                Abmelden
              </button>
            </form>
          </div>
        </div>

        {saveResult && <Notice tone={saveResult[0]} testId="save-result">{saveResult[1]}</Notice>}

        {savable.length > 0 && <SavableAnswers answers={savable} />}

        {/* Aus anderen Tools (Idee Q15): z.B. der eigene Stand in Gruppenkassen - lädt nach, ohne die Seite aufzuhalten */}
        <Suspense fallback={null}>
          <ToolOverviews guestUserId={guestUser.id} />
        </Suspense>

        {otherEvents.length > 0 && (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-4" data-testid="other-events">
            <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">Weitere Termine</h2>
            <div className="space-y-2">
              {otherEvents.map(event => {
                const inviteId = inviteByEvent.get(event.id)
                const participant = participantByEvent.get(event.id)
                const tools = participant ? accountToolLinks(event, rsvpByEvent.get(event.id), participant, undefined, polls.get(event.id)) : []
                return (
                  <div key={event.id} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Link
                      href={event.series ? `/reihe/${event.series.slug}/${event.slug}` : `/${event.slug}`}
                      className="flex flex-1 justify-between items-center p-3 rounded border border-gray-200 dark:border-gray-700 hover:border-blue-400 dark:hover:border-blue-800 hover:bg-blue-50 dark:hover:bg-blue-950 transition"
                    >
                      <div>
                        <p className="font-medium text-gray-900 dark:text-gray-100">{event.title}</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400">📅 {formatEventDate(event, 'short')}{event.series ? ` · ${event.series.title}` : ''}</p>
                      </div>
                      <AnswerBadge rsvp={rsvpByEvent.get(event.id)} />
                    </Link>
                    {inviteId && (
                      <form action={hideAccountInvite}>
                        <input type="hidden" name="inviteId" value={inviteId} />
                        <button type="submit" title="Ausblenden" aria-label={`${event.title} ausblenden`} className="p-2 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">✕</button>
                      </form>
                    )}
                  </div>
                  <ToolLinks title={event.title} links={tools} />
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {memberships.length === 0 ? (otherEvents.length > 0 ? null :
          <p className="text-center text-gray-500 dark:text-gray-400 italic bg-white dark:bg-gray-800 p-6 rounded-lg shadow">Noch keine Termine. Hier erscheinen die Termine deiner Reihen, Termine, zu denen du eingeladen wirst, und Events, auf die du mit diesem Konto antwortest.</p>
        ) : (
          memberships.map(m => {
            const participant = participantBySeriesId.get(m.series.id)
            const rsvpByEventId = new Map((participant?.rsvps || []).map(r => [r.eventId, r]))
            // Vergangene Termine (48 h nach Beginn) blenden wir aus, siehe isArchived.
            const events = m.series.events.filter(event => !isArchived(event))

            return (
              <div key={m.id} className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-4">
                <div>
                  <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">{m.series.title}</h2>
                  {m.series.description && <p className="text-sm text-gray-600 dark:text-gray-400">{m.series.description}</p>}
                </div>

                {events.length === 0 ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400 italic">Für diese Reihe stehen aktuell keine Termine an.</p>
                ) : (
                  <div className="space-y-2">
                    {events.map(event => {
                      const rsvp = rsvpByEventId.get(event.id)
                      const formattedDate = formatEventDate(event, 'short')
                      const tools = participant ? accountToolLinks({ ...event, series: m.series }, rsvp, participant, undefined, polls.get(event.id)) : []

                      return (
                        <div key={event.id} className="space-y-1">
                        <Link
                          href={`/reihe/${m.series.slug}/${event.slug}`}
                          className="flex justify-between items-center p-3 rounded border border-gray-200 dark:border-gray-700 hover:border-blue-400 dark:hover:border-blue-800 hover:bg-blue-50 dark:hover:bg-blue-950 transition"
                        >
                          <div>
                            <p className="font-medium text-gray-900 dark:text-gray-100">{event.title}</p>
                            <p className="text-xs text-gray-500 dark:text-gray-400">📅 {formattedDate}</p>
                          </div>
                          <AnswerBadge rsvp={rsvp} />
                        </Link>
                        <ToolLinks title={event.title} links={tools} />
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })
        )}

        <details className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow group">
          <summary className="cursor-pointer font-bold text-gray-900 dark:text-gray-100 list-none flex items-center justify-between">
            <span>Deine Angaben</span>
            <span className="text-gray-500 dark:text-gray-400 text-sm font-normal group-open:hidden">Anzeigen ▾</span>
            <span className="text-gray-500 dark:text-gray-400 text-sm font-normal hidden group-open:inline">Verbergen ▴</span>
          </summary>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 mb-4">Gilt automatisch für alle Termine all deiner Reihen - einmal ändern, überall aktuell.</p>
          <form action={updateGuestProfile} className="space-y-3">
            <div>
              <label htmlFor="name" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Name</label>
              <input id="name" type="text" name="name" defaultValue={guestUser.name} required className={inputClass} />
            </div>
            <div>
              <label htmlFor="phone" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Handynummer</label>
              <input id="phone" type="tel" name="phone" defaultValue={guestUser.phone || ''} className={inputClass} />
            </div>
            <div>
              <label htmlFor="dietaryOption" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Essenswunsch</label>
              <select id="dietaryOption" name="dietaryOption" defaultValue={guestUser.dietaryOption || ''} className={inputClass}>
                <option value="">Keine Angabe</option>
                <option value="Allesesser">Ich esse alles (Fleisch/Fisch)</option>
                <option value="Vegetarisch">Vegetarisch</option>
                <option value="Vegan">Vegan</option>
              </select>
            </div>
            <div>
              <label htmlFor="allergies" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Allergien</label>
              <input id="allergies" type="text" name="allergies" defaultValue={guestUser.allergies || ''} className={inputClass} placeholder="z.B. Laktose, Nüsse, Gluten..." />
            </div>
            <button type="submit" className="bg-blue-600 text-white font-bold py-2 px-4 rounded hover:bg-blue-700 transition text-sm">
              Speichern
            </button>
          </form>
        </details>

      </div>
    </main>
  )
}

const SAVE_RESULTS: Record<SaveResult, [tone: NoticeTone, text: string]> = {
  saved: ['success', 'Gespeichert! Die Antwort gehört jetzt zu deinem Konto. Der bisherige persönliche Link gilt nicht mehr.'],
  'saved-push': ['success', 'Gespeichert! Die Antwort gehört jetzt zu deinem Konto. Der bisherige persönliche Link und die darüber eingeschalteten Push-Nachrichten gelten nicht mehr - du kannst sie hier oben neu einschalten.'],
  exists: ['info', 'Zu diesem Termin oder seiner Reihe hast du mit deinem Konto schon geantwortet. Die andere Antwort bleibt unverändert.'],
  failed: ['error', 'Das hat nicht geklappt. Die Antwort gibt es nicht mehr, oder sie gehört schon zu einem Konto.']
}

/**
 * Antworten ohne Konto mit der Adresse dieses Kontos (app/lib/save-answer.ts). Der Name steht dabei, weil sich mehrere
 * Personen eine Adresse teilen können.
 */
function SavableAnswers({ answers }: { answers: SavableAnswer[] }) {
  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-4" data-testid="savable-answers" aria-labelledby="savable-answers-title">
      <div>
        <h2 id="savable-answers-title" className="text-lg font-bold text-gray-900 dark:text-gray-100">Ohne Anmeldung geantwortet</h2>
        <p className="text-sm text-gray-600 dark:text-gray-400">Diese Antworten tragen deine E-Mail-Adresse, gehören aber noch zu keinem Konto. Stammen sie von dir, kannst du sie hier speichern. Der bisherige persönliche Link gilt danach nicht mehr.</p>
      </div>
      <ul className="space-y-2">
        {answers.map(answer => (
          <li key={answer.participantId} className="flex flex-wrap justify-between items-center gap-3 p-3 rounded border border-gray-200 dark:border-gray-700">
            <div className="min-w-0 space-y-1">
              {answer.rsvps.map(rsvp => (
                <div key={rsvp.id} className="flex flex-wrap items-center gap-2">
                  <p className="font-medium text-gray-900 dark:text-gray-100">{rsvp.event.title}</p>
                  <AnswerBadge rsvp={rsvp} />
                  <p className="w-full text-xs text-gray-500 dark:text-gray-400">📅 {formatEventDate(rsvp.event, 'short')}{answer.seriesTitle ? ` · ${answer.seriesTitle}` : ''}</p>
                </div>
              ))}
              <p className="text-xs text-gray-500 dark:text-gray-400">Antwort von {answer.name}</p>
            </div>
            <form action={saveAnswerToAccount}>
              <input type="hidden" name="participantId" value={answer.participantId} />
              <button type="submit" className={buttonClass('primary')} aria-label={`Antwort von ${answer.name} zu ${answer.rsvps.map(r => r.event.title).join(', ')} speichern`}>Speichern</button>
            </form>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Abschnitt „Aus anderen Tools“: nur Tools mit Freigabe und mindestens einem Eintrag, sonst nichts. */
async function ToolOverviews({ guestUserId }: { guestUserId: string }) {
  const overviews = await loadToolOverviews(guestUserId)
  if (overviews.length === 0) return null
  const tone = { positive: 'text-green-700 dark:text-green-300', negative: 'text-red-700 dark:text-red-300', neutral: 'text-gray-600 dark:text-gray-400' } as const
  return (
    <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-4" data-testid="tool-overviews">
      <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">Aus anderen Tools</h2>
      {overviews.map(overview => (
        <div key={overview.app} className="space-y-2">
          <p className="text-xs text-gray-500 dark:text-gray-400">{overview.host}</p>
          {overview.items.map(item => (
            <a key={item.url} href={item.url} rel="noreferrer"
              className="flex justify-between items-center gap-3 p-3 rounded border border-gray-200 dark:border-gray-700 hover:border-blue-400 dark:hover:border-blue-800 hover:bg-blue-50 dark:hover:bg-blue-950 transition">
              <div className="min-w-0">
                <p className="font-medium text-gray-900 dark:text-gray-100">{item.title}</p>
                {item.detail && <p className={`text-sm ${tone[item.tone ?? 'neutral']}`}>{item.detail}</p>}
              </div>
              {item.badge && <span className="text-xs px-2 py-1 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 whitespace-nowrap">{item.badge}</span>}
            </a>
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * Verknüpfte Tools eines Termins (Idee Q15, app/lib/account-tools.ts): normale <a>, kein <Link> - die Sprünge leiten
 * auf fremde Domains weiter.
 */
function ToolLinks({ title, links }: { title: string; links: AccountToolLink[] }) {
  if (links.length === 0) return null
  return (
    <nav aria-label={`Tools zu ${title}`} className="flex flex-wrap gap-2 pl-3" data-testid="account-tools">
      {links.map(link => (
        <a key={link.key} href={link.href} rel="noreferrer"
          className="text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition">
          {link.label}
        </a>
      ))}
    </nav>
  )
}

/** Antwortstatus eines Termins (Reihen und weitere Termine gleich). */
function AnswerBadge({ rsvp }: { rsvp?: { isAttending: boolean; isOnWaitlist: boolean; isMaybe: boolean } }) {
  const [color, label] = ANSWER_BADGES[answerState(rsvp)]
  return <span className={`${color} text-xs px-2 py-1 rounded-full font-bold whitespace-nowrap`}>{label}</span>
}

const ANSWER_BADGES: Record<AnswerState, [color: string, label: string]> = {
  open: ['bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-200', 'Jetzt antworten'],
  maybe: ['bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-200', 'Vielleicht'],
  declined: ['bg-red-100 dark:bg-red-950 text-red-800 dark:text-red-200', 'Abgesagt'],
  waitlist: ['bg-orange-100 dark:bg-orange-950 text-orange-800 dark:text-orange-200', 'Warteliste'],
  attending: ['bg-green-100 dark:bg-green-950 text-green-800 dark:text-green-200', 'Zugesagt']
}
