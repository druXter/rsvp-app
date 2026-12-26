// app/lib/save-answer.ts
import { randomUUID } from 'crypto'
import type { GuestUser, Prisma } from '@prisma/client'
import { isArchived } from './event-date'
import { notifyLinkedToolsOfParticipants } from './linked-tools-notify'
import { finishVerification } from './participant-verification'
import { prisma } from './prisma'

/**
 * Eine Antwort, die ohne Anmeldung abgegeben wurde, nachträglich in "Mein Konto" speichern. Immer ausdrücklich per
 * Knopf (saveAnswerToAccount in app/mein-konto/actions.ts), nie beim Ansehen und nie von selbst nach Adresse: Wer eine
 * fremde Adresse eintippt, behält sonst seinen persönlichen Link und läse das Profil des Kontos (docs/AUDIT-2026-11.md,
 * R-01). Zwei Nachweise gelten, beide nur für ein bestätigtes Konto:
 * - der persönliche Link der Antwort
 * - die Adresse der Antwort ist genau die des Kontos (auch wenn sie dort nie bestätigt wurde - das Konto beweist sie)
 *
 * Danach gilt die Adresse des Kontos (bliebe eine andere stehen, bekäme deren Postfach über "Meine Links zuschicken"
 * den neuen Link) und ein neuer persönlicher Link; die Push-Abos des alten entfallen. Nicht möglich bei Einladungen
 * (den Link teilt sich ein Haushalt) und wenn das Konto zu Termin oder Reihe schon eine eigene Antwort hat.
 */

const CANDIDATE = {
  invitation: { select: { id: true } },
  series: { select: { title: true, inviteOnly: true } },
  rsvps: { include: { event: true } }
} satisfies Prisma.ParticipantInclude
type Candidate = Prisma.ParticipantGetPayload<{ include: typeof CANDIDATE }>
type Account = Pick<GuestUser, 'id' | 'email' | 'isVerified'>

const isOwnAddress = (account: Account, email: string | null) => email !== null && email.trim().toLowerCase() === account.email.trim().toLowerCase()

/** Unabhängig vom Konto: Antwort ohne Konto und nicht aus dem Einladungsmodus. */
const isSavable = (answer: Candidate) =>
  !answer.guestUserId && !answer.invitation && !answer.series?.inviteOnly && answer.rsvps.length > 0 && !answer.rsvps.some(r => r.event.inviteOnly)

/** Helfer-Zusagen aus Schichten: Name und Adresse kommen von dort und kämen bei der nächsten Meldung zurück. */
const addressIsManaged = (answer: Candidate) => answer.rsvps.some(r => r.shiftHelperId)

/** Hat das Konto zu dieser Reihe bzw. diesem Einzel-Event schon eine eigene Antwort (wie findAccountParticipant)? */
async function hasOwnAnswer(db: Prisma.TransactionClient, accountId: string, answer: Candidate): Promise<boolean> {
  const scope = answer.seriesId ? { seriesId: answer.seriesId } : { seriesId: null, rsvps: { some: { eventId: { in: answer.rsvps.map(r => r.eventId) } } } }
  return (await db.participant.count({ where: { ...scope, guestUserId: accountId, id: { not: answer.id } } })) > 0
}

export type LinkedAnswer = { name: string; state: 'login' | 'save' | 'exists' }

/** Was der Besuch über einen persönlichen Link anbietet: anmelden, speichern oder - bei eigener Antwort - nur ein Hinweis. */
export async function savableByLink(editToken: string, account: Account | null): Promise<LinkedAnswer | null> {
  const answer = await prisma.participant.findUnique({ where: { editToken }, include: CANDIDATE })
  if (!answer || !isSavable(answer)) return null
  if (!account?.isVerified) return { name: answer.name, state: 'login' }
  if (await hasOwnAnswer(prisma, account.id, answer)) return { name: answer.name, state: 'exists' }
  return addressIsManaged(answer) && !isOwnAddress(account, answer.email) ? null : { name: answer.name, state: 'save' }
}

export type SavableAnswer = { participantId: string; name: string; seriesId: string | null; seriesTitle: string | null; rsvps: Candidate['rsvps'] }

/** Antworten ohne Konto mit genau der Adresse des Kontos, zu aktuellen Terminen - die nächsten zuerst. */
export async function savableByEmail(account: Account, now: Date = new Date()): Promise<SavableAnswer[]> {
  if (!account.isVerified) return []
  // Adressen aus dem Antwortformular stehen so in der Datenbank, wie sie eingetippt wurden (wie app/lib/my-links.ts)
  const matches = await prisma.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Participant" WHERE "guestUserId" IS NULL AND lower(trim("email")) = ${account.email.trim().toLowerCase()}`
  if (matches.length === 0) return []
  const answers = await prisma.participant.findMany({ where: { id: { in: matches.map(m => m.id) } }, include: CANDIDATE, orderBy: { createdAt: 'asc' } })

  const found: SavableAnswer[] = []
  for (const answer of answers.filter(isSavable)) {
    const rsvps = answer.rsvps.filter(r => !isArchived(r.event, now)).sort((a, b) => a.event.date.getTime() - b.event.date.getTime())
    if (rsvps.length === 0 || (await hasOwnAnswer(prisma, account.id, answer))) continue
    found.push({ participantId: answer.id, name: answer.name, seriesId: answer.seriesId, seriesTitle: answer.series?.title ?? null, rsvps })
  }
  return found.sort((a, b) => a.rsvps[0].event.date.getTime() - b.rsvps[0].event.date.getTime())
}

class AlreadyAnswered extends Error {}

/** `saved-push`: gespeichert, dabei sind Push-Abos entfallen. `failed`: kein gültiger Nachweis oder nicht möglich. */
export type SaveResult = 'saved' | 'saved-push' | 'exists' | 'failed'

export async function saveAnswer(account: Account, proof: { editToken: string } | { participantId: string }): Promise<SaveResult> {
  if (!account.isVerified) return 'failed'
  const answer = await prisma.participant.findUnique({ where: 'editToken' in proof ? { editToken: proof.editToken } : { id: proof.participantId }, include: CANDIDATE })
  if (!answer || !isSavable(answer)) return 'failed'
  const ownAddress = isOwnAddress(account, answer.email)
  if (!ownAddress && (!('editToken' in proof) || addressIsManaged(answer))) return 'failed'

  let droppedPush = 0
  try {
    const saved = await prisma.$transaction(async tx => {
      // Erst schreiben, dann prüfen: Die Schreibsperre von SQLite reiht zwei gleichzeitige Übernahmen hintereinander.
      // Link und Adresse im WHERE - beides ist der Nachweis und darf sich seit dem Lesen nicht geändert haben.
      const updated = await tx.participant.updateMany({
        where: { id: answer.id, guestUserId: null, editToken: answer.editToken, email: answer.email },
        data: {
          guestUserId: account.id, email: account.email, editToken: randomUUID(),
          isVerified: true, verifiedAt: answer.isVerified && ownAddress ? answer.verifiedAt : new Date(), verifyToken: null
        }
      })
      if (updated.count !== 1) return false
      if (await hasOwnAnswer(tx, account.id, answer)) throw new AlreadyAnswered()
      droppedPush = (await tx.participantPushSubscription.deleteMany({ where: { participantId: answer.id } })).count
      if (answer.seriesId) {
        const membership = { guestUserId: account.id, seriesId: answer.seriesId }
        await tx.guestUserSeries.upsert({ where: { guestUserId_seriesId: membership }, update: {}, create: membership })
      }
      // Eine ausgeblendete Einladung zu diesem Termin wieder zeigen - sonst fehlte die Antwort weiter in "Mein Konto"
      await tx.guestUserEvent.updateMany({ where: { guestUserId: account.id, eventId: { in: answer.rsvps.map(r => r.eventId) } }, data: { hiddenAt: null } })
      return true
    })
    if (!saved) return 'failed'
  } catch (error) {
    if (error instanceof AlreadyAnswered) return 'exists'
    throw error
  }

  // Zusagen, die auf die Bestätigung der Adresse gewartet haben, zählen jetzt - Platzvergabe und Mail wie beim Klick
  // auf den Link in der Mail
  if (!answer.isVerified) await finishVerification(answer.id)
  notifyLinkedToolsOfParticipants([answer.id])
  return droppedPush > 0 ? 'saved-push' : 'saved'
}
