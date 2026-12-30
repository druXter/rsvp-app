// app/lib/account-overview.ts
import { MAX_OVERVIEW_ITEMS, MAX_OVERVIEW_LINKS, OVERVIEW_LIMITS, type OverviewItem } from 'suite-kit'
import { canAnswerByAccount } from './account-answer'
import { accountDetails } from './account-details'
import { answerState, loadAccountEvents, type AnswerState } from './account-events'
import { accountLink, eventPath } from './account-link'
import { accountToolLinks } from './account-tools'
import { DATE_PENDING_TEXT, isArchived } from './event-date'
import { showsGuestsToAccount } from './guest-list'
import { loadOpenPolls, pollDeadlineText } from './poll-status'
import { prisma } from './prisma'
import { deadlinePassed, formatDeadline } from './rsvp-deadline'
import { savableByEmail } from './save-answer'

/**
 * Die Termine eines Teilnehmendenkontos für die Übersicht im Tool "Konto" (/api/suite/overview): Titel, Reihe, Beginn,
 * eigene Antwort und die Knöpfe der verknüpften Tools, dazu offene Abstimmungen als eigene Aufgabe (app/lib/poll-status.ts) -
 * keine anderen Personen, keine Angaben aus dem Formular. Links: siehe app/lib/account-link.ts. Mit `details` (Terminseite der App) kommen Ort, eigene Angaben und Einlass-Code dazu, siehe
 * app/lib/account-details.ts.
 */

const BADGE: Record<AnswerState, { badge?: string; tone?: OverviewItem['tone'] }> = {
  // "Offen" zeigt Konto selbst, sobald `todo` gesetzt ist
  open: {},
  maybe: { badge: 'Vielleicht', tone: 'neutral' },
  declined: { badge: 'Abgesagt', tone: 'negative' },
  waitlist: { badge: 'Warteliste', tone: 'neutral' },
  attending: { badge: 'Zugesagt', tone: 'positive' }
}

export async function accountOverview(guestUserId: string, input: { origin: string; issuer: string; now?: Date; details?: boolean }): Promise<OverviewItem[]> {
  const now = input.now ?? new Date()
  const { memberships, participantBySeriesId, rsvpByEvent, participantByEvent, otherEvents } = await loadAccountEvents(guestUserId)
  const open = (path: string) => accountLink(input, path)

  const entries = [
    ...memberships.flatMap(({ series }) => {
      const participant = participantBySeriesId.get(series.id)
      return series.events.filter(event => !isArchived(event, now)).map(event => ({
        event: { ...event, series }, participant, rsvp: participant?.rsvps.find(r => r.eventId === event.id)
      }))
    }),
    ...otherEvents.map(event => ({ event, participant: participantByEvent.get(event.id), rsvp: rsvpByEvent.get(event.id) }))
  ]
    // Nächste zuerst, Termine ohne festes Datum am Ende (ihr `date` ist nur ein Platzhalter)
    .sort((a, b) => Number(a.event.datePending) - Number(b.event.datePending) || a.event.date.getTime() - b.event.date.getTime())

  const items: OverviewItem[] = []
  // Antworten ohne Konto mit dieser Adresse (app/lib/save-answer.ts): ein Hinweis für alle, gespeichert wird hier
  const guestUser = await prisma.guestUser.findUnique({ where: { id: guestUserId } })
  const savable = guestUser ? await savableByEmail(guestUser, now) : []
  if (savable.length > 0) {
    items.push({
      title: savable.length === 1 ? 'Eine Antwort ohne Anmeldung' : `${savable.length} Antworten ohne Anmeldung`,
      url: open('/mein-konto'),
      detail: 'In „Mein Konto“ speichern',
      todo: true
    })
  }
  // Noch nicht abgestimmt: eine eigene Aufgabe, solange der Termin bevorsteht. Ohne `at`, denn das Ende der Abstimmung ist
  // kein Termin - es stünde sonst unter „Als Nächstes“ und im Kalender-Abo.
  const polls = guestUser ? await loadOpenPolls(entries, guestUser) : new Map<string, never>()
  for (const { event } of entries) {
    const poll = polls.get(event.id)
    if (poll?.voted !== false || !(event.datePending || event.date > now)) continue
    items.push({ title: `${poll.label} – ${event.title}`, url: open(poll.href), detail: pollDeadlineText(poll.closesAt), todo: true })
  }
  const rsvpIds = input.details ? entries.flatMap(({ rsvp }) => (rsvp ? [rsvp.id] : [])) : []
  const detailed = new Map((rsvpIds.length === 0 ? [] : await prisma.rsvp.findMany({
    where: { id: { in: rsvpIds } }, include: { persons: true, ticketCategory: { select: { label: true } } }
  })).map(row => [row.id, row]))
  for (const { event, participant, rsvp } of entries) {
    const url = open(eventPath(event))
    // Konto verwirft Einträge mit zu langem Link - dann soll er auch keinen der höchstens 20 Plätze belegen.
    if (url.length > OVERVIEW_LIMITS.url) continue
    const state = answerState(rsvp)
    const todo = state === 'open' && !deadlinePassed(event, now) && (event.datePending || event.date > now)
    const deadline = todo ? formatDeadline(event.rsvpDeadline) : null
    const detail = [event.series?.title, event.datePending && DATE_PENDING_TEXT, deadline && `Antwort bis ${deadline}`].filter(Boolean).join(' · ')
    // Nur Sprünge über rsvp-app selbst: Live-Ticker und Fotos liegen auf fremden Adressen, die Konto verwirft.
    const links = participant
      ? accountToolLinks(event, rsvp, participant, now, polls.get(event.id)).filter(link => link.href.startsWith('/')).slice(0, MAX_OVERVIEW_LINKS).map(link => ({ label: link.label, url: open(link.href) }))
      : []
    items.push({
      title: event.title,
      url,
      ...(detail ? { detail } : {}),
      ...(event.datePending ? {} : { at: event.date.toISOString() }),
      ...(todo ? { todo } : BADGE[state]),
      ...(links.length > 0 ? { links } : {}),
      // Antworten geht auch direkt aus der App (app/lib/account-answer.ts)
      ...(canAnswerByAccount(event, now) ? { answer: event.id } : {}),
      // Sichtbare Gästeliste, auf eigene Anfrage (/api/suite/guests)
      ...(showsGuestsToAccount(event) ? { guests: event.id } : {}),
      ...(input.details ? { more: accountDetails(event, participant, rsvp && detailed.get(rsvp.id)) } : {})
    })
    if (items.length >= MAX_OVERVIEW_ITEMS) break
  }
  return items
}
