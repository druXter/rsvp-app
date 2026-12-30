// app/lib/guest-list.ts
import type { Guest, GuestState } from 'suite-kit'
import { claimedLabels } from './bring-list'
import { prisma } from './prisma'

/**
 * Öffentliche Gästeliste eines Termins (Schalter "Gästeliste für Gäste sichtbar"): wer kommt, wer abgesagt hat. Eine Quelle für die
 * Seite des Termins (app/ui/guest-list.tsx) und die Android-App (/api/suite/guests), damit beide dasselbe zeigen.
 *
 * EXTREM WICHTIG: Nur ungefährliche Felder abfragen! E-Mail, Handynummer und Allergien fehlen im select mit Absicht. Was hier
 * dazukommt, sehen alle Gäste - dann auch guestListNotice (app/lib/guest-list-notice.ts) und die Datenschutzerklärung (Punkt 7) anpassen.
 */
export type PublicGuest = Guest & { id: string }

type ListEvent = { isGuestListVisible: boolean; series?: { isGuestListVisible: boolean } | null }

/** Bei einem Termin einer Reihe zählt die Einstellung der Reihe. */
export function isGuestListVisible(event: ListEvent): boolean {
  return event.series ? event.series.isGuestListVisible : event.isGuestListVisible
}

/**
 * Bekommt ein Teilnehmendenkonto die Liste über Konto? Nicht im Einladungsmodus: Dort zeigt auch die Seite sie nur mit dem
 * persönlichen Link des Haushalts.
 */
export function showsGuestsToAccount(event: ListEvent & { inviteOnly: boolean }): boolean {
  return isGuestListVisible(event) && !event.inviteOnly
}

export async function publicGuests(event: { id: string; inviteOnly: boolean }): Promise<PublicGuest[]> {
  const rsvps = await prisma.rsvp.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      isAttending: true,
      isMaybe: true,
      isOnWaitlist: true,
      persons: { select: { name: true, isAttending: true, isMaybe: true }, orderBy: { position: 'asc' } },
      bringingItem: true,
      declineReason: true,
      participant: { select: { name: true } },
      bringClaims: { select: { slot: { select: { label: true, position: true } } } }
    },
    orderBy: { createdAt: 'asc' }
  })
  return rsvps.map(rsvp => {
    const state: GuestState = rsvp.isAttending ? (rsvp.isOnWaitlist ? 'waitlist' : 'yes') : rsvp.isMaybe ? 'maybe' : 'no'
    const coming = rsvp.persons.filter(p => p.isAttending)
    const undecided = rsvp.persons.filter(p => p.isMaybe)
    const names = (persons: { name: string | null }[]) => persons.map(p => p.name || 'Begleitung').join(', ')
    let company = ''
    if (event.inviteOnly) {
      // Ein Haushalt: Der Name der Antwort ist seine Bezeichnung, die Personen stehen dahinter
      const also = undecided.length > 0 ? `${rsvp.isAttending ? 'vielleicht auch ' : ''}${names(undecided)}` : ''
      company = [rsvp.isAttending ? names(coming) : '', also].filter(Boolean).join(', ')
    } else if (rsvp.isAttending && rsvp.persons.length > 1) company = `+ ${names(rsvp.persons.slice(1))}`
    const brings = rsvp.isAttending ? [...claimedLabels(rsvp), ...(rsvp.bringingItem ? [rsvp.bringingItem] : [])].join(', ') : ''
    const count = rsvp.isAttending ? coming.length : rsvp.isMaybe ? undecided.length : 1
    return {
      id: rsvp.id, name: rsvp.participant.name, state,
      ...(count > 1 ? { count } : {}),
      ...(company ? { with: company } : {}),
      ...(brings ? { brings } : {}),
      ...(state === 'no' && rsvp.declineReason ? { note: rsvp.declineReason } : {})
    }
  })
}
