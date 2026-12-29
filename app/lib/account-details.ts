// app/lib/account-details.ts
import type { OverviewDetails } from 'suite-kit'
import { isConfirmedRsvp } from './linked-tools'
import { formatEuro, formatPaymentDate, paymentDue, type PaymentFields } from './payment-state'
import { DIET_OPTIONS, personsOf } from './persons'
import { checkinUrl } from './qrcode'

/**
 * Einzelheiten eines Termins für die Terminseite der Android-App (suite-kit PROTOCOL.md, `more`): Ort, Ende, Beschreibung, die
 * eigenen Angaben und der Einlass-Code. Nur auf Anfrage. Die App legt sie auf dem Gerät ab, deshalb bewusst **ohne Allergien
 * und ohne Namen** der Begleitungen - die zeigt nur das Formular (app/lib/account-answer.ts).
 */
type DetailEvent = {
  date: Date; duration: number; datePending: boolean; location: string | null; description: string | null; formConfig: string | null
  enableCheckin: boolean; inviteOnly: boolean; requireVerification: boolean; series?: { requireVerification: boolean } | null
}
export type DetailRsvp = PaymentFields & {
  id: string; seatingLabel: string | null; bringingItem: string | null
  ticketCategory: { label: string } | null; persons: NonNullable<Parameters<typeof personsOf>[0]['persons']>
}
type DetailParticipant = { name: string; dietaryOption: string | null; allergies: string | null; isVerified: boolean }

export function accountDetails(event: DetailEvent, participant: DetailParticipant | null | undefined, rsvp: DetailRsvp | null | undefined): OverviewDetails {
  const details: OverviewDetails = {
    ...(event.datePending ? {} : { end: new Date(event.date.getTime() + event.duration * 60 * 60 * 1000).toISOString() }),
    ...(event.location ? { place: event.location } : {}),
    ...(event.description ? { about: event.description } : {})
  }
  if (!rsvp?.isAttending || !participant) return details

  const config = event.formConfig ? JSON.parse(event.formConfig) : { askDiet: true }
  const count = personsOf(rsvp, participant).filter(person => person.isAttending).length
  const facts: NonNullable<OverviewDetails['facts']> = []
  const fact = (label: string, value: string | null | undefined) => { if (value) facts.push({ label, value }) }
  fact('Ticket', rsvp.ticketCategory?.label)
  if (rsvp.paidAt) fact('Bezahlung', 'Bezahlt')
  else if (paymentDue(rsvp)) fact('Noch zu bezahlen', `${formatEuro(rsvp.amountCents!)}${rsvp.paymentDueAt ? ` bis ${formatPaymentDate(rsvp.paymentDueAt)}` : ''}`)
  // Im Einladungsmodus antwortet ein Haushalt, da gibt es keine Hauptperson mit Begleitungen
  if (count > 1) fact(event.inviteOnly ? 'Personen' : 'Begleitungen', String(event.inviteOnly ? count : count - 1))
  if (config.askDiet && !event.inviteOnly) fact('Essenswunsch', DIET_OPTIONS.find(([value]) => value === participant.dietaryOption)?.[1])
  fact('Du bringst mit', rsvp.bringingItem)
  if (!rsvp.isOnWaitlist) fact('Sitzplatz', rsvp.seatingLabel)
  if (facts.length > 0) details.facts = facts

  // Dieselbe Regel wie für den Code in Mail und auf der Seite: nur ein fester, bestätigter Platz
  const verify = event.series ? event.series.requireVerification : event.requireVerification
  if (event.enableCheckin && isConfirmedRsvp(rsvp, participant, verify)) {
    details.pass = { code: checkinUrl(rsvp.id), ...(count > 1 ? { hint: `Gilt für ${count} Personen` } : {}) }
  }
  return details
}
