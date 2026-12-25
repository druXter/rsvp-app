// app/lib/guest-federation.ts
import type { ParticipantClaims } from 'suite-kit'
import { singleLine } from 'suite-kit/web'
import { deleteGuestUsers } from './guest-retention-store'
import { prisma } from './prisma'
import { RSVP_LIMITS } from './rsvp-input'

/**
 * EMPFÄNGER-Seite für Teilnehmendenkonten (README "Anmelden mit Konto"): ordnet eine geprüfte Teilnehmenden-Bestätigung
 * einem GuestUser zu. Identität ist (Anbieter, paarweise Kennung), nie die E-Mail. Die Adresse braucht rsvp-app trotzdem
 * (Bestätigungen, Erinnerungen), der Anbieter schickt sie nur an Tools in SEINEM SUITE_PARTICIPANT_EMAIL_APPS.
 * Hier entsteht nie eine Verwaltungssitzung und nichts wird mit einem Verwaltungskonto verknüpft.
 */
export type GuestFederationResult = { ok: true; guestUserId: string } | { ok: false; code: 'sso' | 'email-taken' | 'linked-other'; detail?: string }

/** Anmelden: bekannte Kennung -> ihr Konto, unbekannte -> neues Konto ohne Passwort. */
export async function guestForParticipant(claims: ParticipantClaims): Promise<GuestFederationResult> {
  const identity = await prisma.guestIdentity.findUnique({
    where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } },
    include: { guestUser: { select: { id: true, email: true, isVerified: true } } }
  })
  if (!identity) return createFederatedGuest(claims)
  if (!identity.guestUser.isVerified) return { ok: false, code: 'sso', detail: 'Verknüpftes Teilnehmendenkonto ist nicht bestätigt' }
  await followEmail(identity, claims.email)
  return { ok: true, guestUserId: identity.guestUser.id }
}

/**
 * Beim Anbieter geänderte Adresse nachziehen - nur, wenn das Konto hier noch die zuletzt bestätigte hat (sonst wurde sie
 * hier bewusst anders gesetzt) und die neue frei ist. Ist sie belegt, bleibt der Vermerk alt und der nächste Login
 * versucht es wieder. Der Name bleibt, wie er hier steht: Er ist Teil des Profils unter "Deine Angaben".
 */
async function followEmail(identity: { id: string; email: string | null; guestUser: { id: string; email: string } }, email: string | undefined) {
  if (!email || email === identity.email) return
  if (identity.guestUser.email === identity.email) {
    if (await prisma.guestUser.findUnique({ where: { email }, select: { id: true } })) return
    await prisma.guestUser.update({ where: { id: identity.guestUser.id }, data: { email } })
  }
  await prisma.guestIdentity.update({ where: { id: identity.id }, data: { email } })
}

/**
 * Unbekannte Kennung. Wie bei Verwaltungskonten KEIN automatisches Zusammenführen über die E-Mail: Gibt es hier schon ein
 * bestätigtes Konto mit der Adresse, meldet sich die Person dort an und verknüpft es unter "Konto-Einstellungen". Eine
 * nie bestätigte Registrierung ohne Antworten hat dagegen niemand bewiesen - sie wird ersetzt, statt die Adresse zu
 * blockieren (wie eine abgelaufene in registerGuestUser).
 */
async function createFederatedGuest(claims: ParticipantClaims): Promise<GuestFederationResult> {
  if (!claims.email) return { ok: false, code: 'sso', detail: `Bestätigung ohne E-Mail-Adresse - fehlt rsvp-app bei ${claims.iss} in SUITE_PARTICIPANT_EMAIL_APPS?` }
  const existing = await prisma.guestUser.findUnique({
    where: { email: claims.email },
    select: { id: true, isVerified: true, _count: { select: { participants: true } } }
  })
  if (existing && (existing.isVerified || existing._count.participants > 0)) return { ok: false, code: 'email-taken' }
  if (existing) await deleteGuestUsers([existing.id])

  try {
    const guestUser = await prisma.guestUser.create({
      data: {
        email: claims.email,
        name: singleLine(claims.name).slice(0, RSVP_LIMITS.name),
        isVerified: true,
        verifiedAt: new Date(),
        identities: { create: { issuer: claims.iss, subject: claims.sub, email: claims.email } }
      }
    })
    return { ok: true, guestUserId: guestUser.id }
  } catch (error) {
    // Gleichzeitiger zweiter Login derselben Person (Unique-Verstoß) - einfach neu versuchen lassen.
    return { ok: false, code: 'sso', detail: `Teilnehmendenkonto konnte nicht angelegt werden: ${(error as Error).message}` }
  }
}

/** Verknüpfen aus einer bestehenden Gast-Sitzung heraus: höchstens eine Kennung je Anbieter, die Adresse hier bleibt. */
export async function linkGuestIdentity(guestUserId: string, claims: ParticipantClaims): Promise<GuestFederationResult> {
  const identity = await prisma.guestIdentity.findUnique({ where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } }, select: { guestUserId: true } })
  if (identity) return identity.guestUserId === guestUserId ? { ok: true, guestUserId } : { ok: false, code: 'linked-other' }
  try {
    await prisma.guestIdentity.create({ data: { issuer: claims.iss, subject: claims.sub, email: claims.email ?? null, guestUserId } })
    return { ok: true, guestUserId }
  } catch (error) {
    // Das Konto hat schon eine andere Kennung dieses Anbieters, oder jemand war gleichzeitig schneller.
    return { ok: false, code: 'linked-other', detail: (error as Error).message }
  }
}
