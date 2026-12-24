// app/lib/my-links.ts
import { after } from 'next/server'
import { baseUrl } from './base-url'
import { formatEventDate, isArchived } from './event-date'
import { invitationCovers } from './invitations'
import { personalEventLink, sendPersonalLinksEmail } from './mail'
import type { PersonalLinkItem } from './mail-templates'
import { prisma } from './prisma'

/**
 * „Meine Links zuschicken“ (Idee Q17 der Suite): alle persönlichen Links, die rsvp-app zu einer Adresse kennt, in
 * einer Mail. Der Link geht nur an das Postfach, nie auf die Seite - wer eine fremde Adresse eingibt, erfährt nichts.
 */

/** Mehr stehen nicht in einer Mail (die nächsten Termine zuerst). */
export const MAX_PERSONAL_LINKS = 20

export type PersonalLinks = { items: PersonalLinkItem[]; accountLink: string | null }

/**
 * Die Links zu aktuellen Terminen (gleiche Grenze wie die Listen, isArchived): je Reihe einer, je Einzel-Event einer.
 * Über das Konto verknüpfte Antworten zählen nur bei bestätigtem Konto mit. Nicht dabei: Antworten, deren Adresse die
 * Veranstaltung bestätigt haben will und die noch niemand bestätigt hat, und Einladungen, die noch nicht verschickt
 * (und nicht beantwortet) sind - die Verwaltung bereitet sie vielleicht erst vor.
 */
export async function personalLinksFor(email: string, now: Date = new Date()): Promise<PersonalLinks> {
  const account = await prisma.guestUser.findUnique({ where: { email }, select: { id: true, isVerified: true } })
  // Adressen aus dem Antwortformular stehen so in der Datenbank, wie sie eingetippt wurden.
  const matches = await prisma.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Participant" WHERE lower(trim("email")) = ${email}`
  const participants = await prisma.participant.findMany({
    where: { OR: [{ id: { in: matches.map(m => m.id) } }, ...(account?.isVerified ? [{ guestUserId: account.id }] : [])] },
    include: {
      series: { include: { events: true } },
      rsvps: { include: { event: { include: { series: true } } } },
      invitation: { include: { event: true, events: true } }
    }
  })

  const found: { date: Date; item: PersonalLinkItem }[] = []
  for (const participant of participants) {
    const { invitation, series } = participant
    if (invitation && !invitation.sentAt && participant.rsvps.length === 0) continue
    const proven = participant.isVerified || (!!account?.isVerified && participant.guestUserId === account.id)
    if (series) {
      if (series.requireVerification && !proven) continue
      const next = series.events
        .filter(event => !isArchived(event, now) && (!invitation || invitationCovers(invitation, event)))
        .sort((a, b) => a.date.getTime() - b.date.getTime())[0]
      if (!next) continue
      found.push({
        date: next.date,
        item: { title: series.title, when: `Nächster Termin: ${formatEventDate(next)}`, link: `${baseUrl()}/reihe/${series.slug}?token=${participant.editToken}` }
      })
      continue
    }
    for (const event of invitation?.event ? [invitation.event] : participant.rsvps.map(r => r.event)) {
      if (isArchived(event, now) || (event.requireVerification && !proven)) continue
      found.push({ date: event.date, item: { title: event.title, when: formatEventDate(event), link: personalEventLink(event, participant) } })
    }
  }
  return {
    items: found.sort((a, b) => a.date.getTime() - b.date.getTime()).slice(0, MAX_PERSONAL_LINKS).map(f => f.item),
    accountLink: account?.isVerified ? `${baseUrl()}/mein-konto` : null
  }
}

/** Sucht und verschickt erst nach der Antwort - sonst verriete die Antwortzeit, ob es zu der Adresse etwas gibt. */
export function sendPersonalLinksLater(email: string): void {
  after(async () => {
    try {
      const links = await personalLinksFor(email)
      if (links.items.length > 0 || links.accountLink) await sendPersonalLinksEmail(email, links)
    } catch (error) {
      console.error('Fehler beim Zuschicken der persönlichen Links:', error)
    }
  })
}
