// app/lib/account-events.ts
import { isArchived } from './event-date'
import { TOOL_LINKS } from './linked-tools-store'
import { prisma } from './prisma'

/**
 * Was ein Teilnehmendenkonto unter "Mein Konto" sieht - für die Seite selbst und für die Übersicht im Tool "Konto"
 * (app/lib/account-overview.ts), damit beide dieselben Termine zeigen: die Reihen des Kontos und "Weitere Termine"
 * (Einladungen, GuestUserEvent, und Einzel-Events, auf die es geantwortet hat).
 */
export async function loadAccountEvents(guestUserId: string) {
  const memberships = await prisma.guestUserSeries.findMany({
    where: { guestUserId },
    include: { series: { include: { events: { orderBy: { date: 'asc' }, include: { toolLinks: TOOL_LINKS } } } } },
    orderBy: { createdAt: 'asc' }
  })

  const participants = await prisma.participant.findMany({ where: { guestUserId }, include: { rsvps: true } })
  const participantBySeriesId = new Map(participants.map(p => [p.seriesId, p]))

  // Weitere Termine außerhalb der eigenen Reihen: Einladungen dieses Kontos (GuestUserEvent, app/lib/guest-invites.ts)
  // und Einzel-Events, auf die es mit dem Konto geantwortet hat - wie ein Termin einer Reihe, bis 48 h nach Beginn.
  const memberSeriesIds = new Set(memberships.map(m => m.seriesId))
  const rsvpByEvent = new Map(participants.flatMap(p => p.rsvps).map(r => [r.eventId, r]))
  const participantByEvent = new Map(participants.flatMap(p => p.rsvps.map(r => [r.eventId, p] as const)))
  const [invites, answeredSingle] = await Promise.all([
    prisma.guestUserEvent.findMany({ where: { guestUserId }, include: { event: { include: { series: true, toolLinks: TOOL_LINKS } } } }),
    prisma.event.findMany({ where: { seriesId: null, id: { in: participants.filter(p => !p.seriesId).flatMap(p => p.rsvps.map(r => r.eventId)) } }, include: { series: true, toolLinks: TOOL_LINKS } })
  ])
  // Ausgeblendet bleibt ausgeblendet - auch wenn das Konto auf den Termin schon geantwortet hat
  const hiddenEvents = new Set(invites.filter(i => i.hiddenAt).map(i => i.eventId))
  const inviteByEvent = new Map(invites.map(i => [i.eventId, i.id]))
  const otherEvents = [...new Map([...invites.map(i => i.event), ...answeredSingle].map(e => [e.id, e])).values()]
    .filter(e => !hiddenEvents.has(e.id) && !isArchived(e) && !e.inviteOnly && !(e.seriesId && memberSeriesIds.has(e.seriesId)))
    .sort((a, b) => a.date.getTime() - b.date.getTime())

  return { memberships, participantBySeriesId, rsvpByEvent, participantByEvent, inviteByEvent, otherEvents }
}

/** Ein einzelner dieser Termine. null = Die Person sieht ihn dort nicht. */
export async function findAccountEvent(guestUserId: string, eventId: string) {
  const { memberships, otherEvents } = await loadAccountEvents(guestUserId)
  return memberships.flatMap(({ series }) => series.events.map(event => ({ ...event, series }))).find(event => event.id === eventId)
    ?? otherEvents.find(event => event.id === eventId) ?? null
}

export type AnswerState = 'open' | 'maybe' | 'declined' | 'waitlist' | 'attending'

/** Antwortstatus eines Termins aus Sicht des Kontos. */
export function answerState(rsvp?: { isAttending: boolean; isOnWaitlist: boolean; isMaybe: boolean }): AnswerState {
  if (!rsvp) return 'open'
  if (rsvp.isMaybe) return 'maybe'
  if (!rsvp.isAttending) return 'declined'
  return rsvp.isOnWaitlist ? 'waitlist' : 'attending'
}
