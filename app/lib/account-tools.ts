// app/lib/account-tools.ts
import type { StoredToolLink } from './linked-tools'
import { isConfirmedRsvp } from './linked-tools'
import { infoPageLinkOf } from './infopage'
import { photoLinkVisible } from './photo-link'
import type { OpenPoll } from './poll-status'
import { isSeatingConfirmed, seatingLinkOf } from './seating'
import { tickerLinkOf } from './ticker'
import { isTimelineConfirmed, timelineLinkOf } from './timeline'
import { isWichtelnConfirmed, wichtelnLinkOf } from './wichteln'

/**
 * Knöpfe der verknüpften Tools zu einem Termin unter „Mein Konto“ (Idee Q15): dieselben Sprünge wie auf der Seite des
 * Termins (/api/<tool>-link/<eventId>, ohne Token - die Routen erkennen die Person an der Gast-Session des Kontos),
 * nur für eine Zusage, die beim jeweiligen Tool zählt. Rein, ohne Datenbank; die Routen prüfen alles noch einmal.
 */
export type AccountToolLink = { key: string; label: string; href: string }

type EventForTools = {
  id: string; toolLinks: StoredToolLink[]; requireVerification: boolean; seatingRequiresPayment: boolean
  photoUrl: string | null; date: Date; duration: number; datePending: boolean; series?: { requireVerification: boolean } | null
}
type RsvpForTools = { isAttending: boolean; isOnWaitlist: boolean; wichtelnOptOut: boolean; amountCents: number | null; paidAt: Date | null }

export function accountToolLinks(event: EventForTools, rsvp: RsvpForTools | null | undefined, participant: { isVerified: boolean }, now = new Date(), poll?: Pick<OpenPoll, 'label' | 'href'>): AccountToolLink[] {
  if (!rsvp) return []
  const verify = event.series ? event.series.requireVerification : event.requireVerification
  const links: AccountToolLink[] = []
  // Läuft eine Abstimmung zum Termin (app/lib/poll-status.ts), steht sie vorn: Sie hat als Einziges ein Ende
  if (poll) links.push({ key: 'poll', label: poll.label, href: poll.href })
  const jump = (key: string, label: string) => links.push({ key, label, href: `/api/${key}-link/${event.id}` })
  if (timelineLinkOf(event) && isTimelineConfirmed(rsvp, participant, verify)) jump('timeline', '🕒 Zeitplan')
  if (seatingLinkOf(event) && isSeatingConfirmed(rsvp, participant, verify, event.seatingRequiresPayment)) jump('seating', '💺 Sitzplatz')
  if (wichtelnLinkOf(event) && isWichtelnConfirmed(rsvp, participant, verify)) jump('wichteln', '🎁 Wichteln')
  if (infoPageLinkOf(event) && isConfirmedRsvp(rsvp, participant, verify)) jump('info', 'ℹ️ Infos')
  const ticker = tickerLinkOf(event)
  if (ticker) links.push({ key: 'ticker', label: '📰 Live-Ticker', href: ticker.url })
  if (photoLinkVisible(event, rsvp, now)) links.push({ key: 'photos', label: '📷 Fotos', href: event.photoUrl! })
  return links
}
