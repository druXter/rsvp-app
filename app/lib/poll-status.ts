// app/lib/poll-status.ts
import { readLimitedText } from 'suite-kit/web'
import { eventPath } from './account-link'
import { pollToolOrigin, signPollStatusRequest } from './poll-verification'

/**
 * Offene Abstimmungen für „Mein Konto“ und die Übersicht im Tool "Konto" (samt App): Zu jedem zugesagten Termin mit
 * Abstimmung (Event.pollUrl) fragt rsvp-app beim Abstimmungstool nach, ob sie noch läuft und ob die Person schon abgestimmt
 * hat (`poll-status`, Gegenstück dort: app/api/rsvp-poll-status). Nichts davon wird gespeichert. Titel und Ergebnis kommen
 * nicht mit, die Beschriftung ist die des Knopfs am Termin (Event.pollLabel).
 */
export type OpenPoll = {
  label: string
  href: string
  closesAt: Date | null
  /** null = das Abstimmungstool kann es nicht sagen (offene Abstimmung ohne Bindung an Gäste) */
  voted: boolean | null
}

type PollEvent = {
  id: string; slug: string; seriesId: string | null; pollUrl: string | null; pollLabel: string | null; pollResult: string | null
  eventPin: string | null; inviteOnly: boolean; series?: { slug: string; eventPin: string | null } | null
}

/** Konto wartet insgesamt 3 Sekunden auf rsvp-app - ein hängendes Abstimmungstool darf die Termine nicht mitreißen. */
const TIMEOUT_MS = 1500
const MAX_POLLS = 20

export const POLL_LABEL = '🗳️ Zur Abstimmung'

/**
 * Die noch laufenden Abstimmungen, nach Termin-ID. Antwortet das Abstimmungstool nicht, fehlt die Abstimmung einfach.
 * Einladungsmodus: nie, dort antwortet und stimmt niemand über ein Konto ab.
 */
export async function loadOpenPolls(
  entries: { event: PollEvent; rsvp?: { isAttending: boolean } | null }[],
  account: { email: string; isVerified: boolean }
): Promise<Map<string, OpenPoll>> {
  const candidates = entries.filter(({ event, rsvp }) => event.pollUrl && !event.pollResult && !event.inviteOnly && rsvp?.isAttending).slice(0, MAX_POLLS)
  const polls = await Promise.all(candidates.map(async ({ event }) => {
    // Dieselbe Regel wie beim Klick (resolveCurrentAttendance): Nur für Termine einer Reihe weist sich ein Konto aus.
    const status = await fetchPollStatus(event.pollUrl!, event.id, account.isVerified && event.seriesId ? account.email : null)
    return status ? [event.id, { ...status, label: event.pollLabel || POLL_LABEL, href: pollHref(event) }] as const : null
  }))
  return new Map(polls.filter(poll => poll !== null))
}

/**
 * Der Sprung wie vom Knopf am Termin. Hinter einer PIN führt er auf die Seite des Termins, denn ohne PIN gibt
 * /api/poll-link die Abstimmung nicht heraus. Der Zusatz hält den Link vom Termin selbst unterscheidbar - die App erkennt
 * Einträge am Link.
 */
function pollHref(event: PollEvent): string {
  const pin = event.series ? event.series.eventPin : event.eventPin
  return pin ? `${eventPath(event)}?abstimmung=1` : `/api/poll-link/${event.id}`
}

async function fetchPollStatus(pollUrl: string, eventId: string, email: string | null): Promise<Pick<OpenPoll, 'closesAt' | 'voted'> | null> {
  const body = signPollStatusRequest(pollUrl, eventId, email)
  if (!body) return null
  try {
    const response = await fetch(`${pollToolOrigin()}/api/rsvp-poll-status`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!response.ok) return null
    const text = await readLimitedText(response, 2_000)
    return text === null ? null : readPollStatus(JSON.parse(text))
  } catch {
    return null
  }
}

/** Antwort prüfen: null, wenn die Abstimmung nicht (mehr) offen oder die Antwort unbrauchbar ist. */
export function readPollStatus(value: unknown): Pick<OpenPoll, 'closesAt' | 'voted'> | null {
  if (typeof value !== 'object' || value === null) return null
  const { open, closesAt, voted } = value as Record<string, unknown>
  if (open !== true || (voted !== null && typeof voted !== 'boolean')) return null
  if (closesAt !== null && typeof closesAt !== 'string') return null
  const end = closesAt === null ? null : new Date(closesAt)
  return end && Number.isNaN(end.getTime()) ? null : { closesAt: end, voted }
}

/** "Abstimmen bis Fr., 02.01., 18:00 Uhr" in Berliner Zeit. */
export function pollDeadlineText(closesAt: Date | null): string {
  if (!closesAt) return 'Du hast noch nicht abgestimmt'
  return `Abstimmen bis ${closesAt.toLocaleString('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} Uhr`
}
