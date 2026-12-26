// app/lib/participant-verification.ts
import { withEventLock } from './event-lock'
import { prisma } from './prisma'
import { sendWaitlistEmail, sendConfirmationEmail } from './mail'
import { notifyLinkedToolsOfRsvps } from './linked-tools-notify'
import { hasRoom, loadCapacity } from './tickets'
import { syncPaymentDue } from './payment'
import { formatMaybeTime } from './maybe'

/** `maybe`: Antwort „Vielleicht“ mit dem Zeitpunkt der Erinnerung (jetzt aktiv), sonst null. */
export type VerifiedRsvp = { title: string; slug: string; seriesSlug: string | null; isOnWaitlist: boolean; maybe: string | null }

/**
 * Double-Opt-In einer Zusage abschließen (Klick auf "Jetzt bestätigen" auf /verify, siehe
 * confirmParticipantVerification in app/actions.ts). Läuft bewusst NICHT schon beim Öffnen des
 * Mail-Links: Link-Scanner von Mail-Anbietern rufen Links automatisch ab und hätten die Adresse
 * sonst ohne die Person bestätigt.
 *
 * Die Verifizierung gilt für die Person (Participant), nicht für eine einzelne Antwort - sie
 * bestätigt daher alle ausstehenden Zusagen auf einmal (mehrere Termine einer Reihe). Der Token
 * wird atomar verbraucht (updateMany mit dem Token in der Bedingung), damit ein Doppelklick oder
 * zwei gleichzeitige Anfragen die Bestätigungs-Mails nicht doppelt auslösen. null = ungültig
 * oder schon verwendet.
 */
export async function verifyParticipantByToken(token: string): Promise<{ editToken: string; results: VerifiedRsvp[] } | null> {
  if (!token) return null
  const participant = await prisma.participant.findUnique({ where: { verifyToken: token } })
  if (!participant) return null

  const claimed = await prisma.participant.updateMany({
    where: { id: participant.id, verifyToken: token },
    data: { isVerified: true, verifiedAt: new Date(), verifyToken: null }
  })
  if (claimed.count !== 1) return null
  return finishVerification(participant.id)
}

/**
 * Was nach der Bestätigung einer Adresse folgt: wartende Zusagen bekommen ihren Platz und die Bestätigungs-Mail,
 * verknüpfte Tools erfahren davon. Der Aufrufer hat `isVerified` gerade selbst und nur einmal gesetzt - oben über den
 * Token, sonst beim Speichern einer Antwort in "Mein Konto" (app/lib/save-answer.ts).
 */
export async function finishVerification(participantId: string): Promise<{ editToken: string; results: VerifiedRsvp[] }> {
  const verifiedParticipant = await prisma.participant.findUniqueOrThrow({ where: { id: participantId } })

  // Alle Zusagen dieser Person, die auf die Verifizierung gewartet haben - nur bei Terminen mit Verifizierungs-Pflicht:
  // Seit „Vielleicht“ (docs/KONZEPT-VIELLEICHT.md) bestätigen auch Gäste von Terminen ohne Pflicht ihre Adresse, ihre
  // Zusagen dort haben die Bestätigung schon bekommen.
  const pendingRsvps = (await prisma.rsvp.findMany({
    where: { participantId, isAttending: true },
    include: { event: { include: { series: true } } }
  })).filter(r => (r.event.series ? r.event.series.requireVerification : r.event.requireVerification))
  // „Vielleicht“-Antworten: ab jetzt läuft die Erinnerung (Cron), hier nur zur Anzeige
  const maybeRsvps = await prisma.rsvp.findMany({
    where: { participantId, maybeRemindAt: { not: null } },
    include: { event: { include: { series: true } } }
  })

  // Nach der Verifizierung zählen diese Zusagen bei verknüpften Tools wie Seating (erst jetzt bestätigt)
  notifyLinkedToolsOfRsvps(pendingRsvps.map(r => r.id))

  const results: VerifiedRsvp[] = []
  for (const rsvp of pendingRsvps) {
    // Platzregel wie überall (Gesamtkapazität und Kontingent der Kategorie, Plätze pro Person, app/lib/tickets.ts),
    // geprüft und vergeben unter der Sperre des Termins (app/lib/event-lock.ts) - wie performRsvpSubmission
    if (rsvp.isOnWaitlist) {
      await withEventLock(rsvp.eventId, async () => {
        const { limits, rsvps } = await loadCapacity(rsvp.eventId)
        const seats = rsvps.find(r => r.id === rsvp.id)?.seats ?? 1
        if (hasRoom(limits, rsvps, rsvp.ticketCategoryId, rsvp.id, seats)) {
          await prisma.rsvp.updateMany({ where: { id: rsvp.id, isOnWaitlist: true }, data: { isOnWaitlist: false } })
        }
      })
    }
    // Zahlfrist ab dem festen Platz, bevor die Bestätigung (mit Zahlungsdaten) rausgeht
    await syncPaymentDue({ rsvpIds: [rsvp.id] })
    const updatedRsvp = await prisma.rsvp.findUniqueOrThrow({ where: { id: rsvp.id } })

    try {
      if (updatedRsvp.isOnWaitlist) {
        await sendWaitlistEmail(verifiedParticipant, updatedRsvp, rsvp.event)
      } else {
        await sendConfirmationEmail(verifiedParticipant, updatedRsvp, rsvp.event)
      }
    } catch (error) {
      console.error('Fehler beim Senden der Bestätigung nach Verifizierung:', error)
    }

    results.push({
      title: rsvp.event.title,
      slug: rsvp.event.slug,
      seriesSlug: rsvp.event.series?.slug ?? null,
      isOnWaitlist: updatedRsvp.isOnWaitlist,
      maybe: null
    })
  }
  for (const rsvp of maybeRsvps.filter(r => !results.some(x => x.slug === r.event.slug))) {
    results.push({ title: rsvp.event.title, slug: rsvp.event.slug, seriesSlug: rsvp.event.series?.slug ?? null, isOnWaitlist: false, maybe: formatMaybeTime(rsvp.maybeRemindAt!) })
  }

  return { editToken: verifiedParticipant.editToken, results }
}
