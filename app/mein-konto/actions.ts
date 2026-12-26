// app/mein-konto/actions.ts
'use server'

import { unverifiedGuestCutoff } from '../lib/guest-retention'
import { deleteGuestUsers } from '../lib/guest-retention-store'
import { RSVP_LIMITS } from '../lib/rsvp-input'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { prisma } from '../lib/prisma'
import { randomBytes } from 'node:crypto'
import { parseAuthorizeRequest, powError, sanitizeNextPath } from 'suite-kit'
import { getParticipantApps, selfOrigin } from '../lib/suite'
import { sendGuestVerificationEmail, sendGuestAccountExistsEmail, sendGuestPasswordResetEmail, sendGuestEmailChangeConfirmation } from '../lib/mail'
import { getCurrentGuestUser, requireGuestUser, createGuestSession, destroyGuestSession, GUEST_SESSION_COOKIE } from '../lib/guest-auth'
import { generateToken, hashToken } from '../lib/tokens'
import { hashPassword, validatePassword, verifyAgainstDummy, verifyPassword } from '../lib/password'
import { formPassword } from '../lib/form'
import { hasEventPinAccess, hasSeriesPinAccess } from '../lib/pin'
import { clearFailures, clientIp, loginRules, passwordChangeRule, refund, registerRules, reserve, resetRules } from '../lib/throttle'
import { generateApiToken, hashApiToken, NEW_API_TOKEN_COOKIE } from '../lib/api-auth'
import { notifyLinkedToolsBeforeDelete, notifyLinkedToolsOfParticipants } from '../lib/linked-tools-notify'
import { guestUserHasPush } from '../lib/push-subscriptions'
import { saveAnswer } from '../lib/save-answer'
import { type PushSubscriptionInput, singleLine, validPushSubscription, isSingleEmail } from 'suite-kit/web'


/**
 * `next` kommt aus einem Formularfeld/Query-Parameter, den ein Angreifer frei befüllen
 * könnte - lässt nur einen internen, mit genau einem "/" beginnenden Pfad durch (kein
 * "//evil.com" oder "https://evil.com"), damit loginGuestUser damit niemals auf eine externe
 * Seite weiterleitet (Open-Redirect).
 */
function safeNextPath(next: string | null): string | null {
  const path = sanitizeNextPath(next, '')
  return path || null
}

/**
 * Selbstregistrierung eines Gastes - entweder für eine bestimmte Reihe (Formular auf
 * /reihe/[seriesSlug]/registrieren, hinter derselben Reihen-PIN wie der Rest der Reihe) oder
 * für ein einzelnes Event mit requireGuestUser (Formular auf /[slug]/registrieren, hinter
 * derselben Event-PIN). Nur bei einer Reihe entsteht sofort eine Mitgliedschaft
 * (GuestUserSeries) - ein Einzel-Event kennt dieses Konzept nicht, dort verknüpft sich das
 * Konto erst über performRsvpSubmission mit einem Participant, sobald tatsächlich geantwortet
 * wird. Weitere Reihen kommen entweder über addGuestUserToSeries (Creator/Moderator) oder
 * automatisch beim ersten Beantworten eines Termins einer anderen Reihe über die
 * Gast-Session hinzu (siehe submitRsvp). `next` (optional, aus dem Registrierungs-Formular)
 * ist der Pfad des Termins, von dem aus registriert wurde - wird an die
 * Verifizierungs-Mail und die Weiterleitungen durchgereicht, damit der Gast nach dem
 * Bestätigen/Einloggen direkt dort landet, statt auf dem allgemeinen Dashboard.
 */
export async function registerGuestUser(formData: FormData) {
  const seriesId = formData.get('seriesId') as string || null
  const eventId = formData.get('eventId') as string || null
  const next = safeNextPath(formData.get('next') as string || null)
  const nextParam = next ? `&next=${encodeURIComponent(next)}` : ''
  const name = singleLine(formData.get('name') as string || '').slice(0, RSVP_LIMITS.name)
  const email = (formData.get('email') as string || '').trim().toLowerCase()
  const password = formPassword(formData, 'password')

  const series = seriesId ? await prisma.eventSeries.findUnique({ where: { id: seriesId } }) : null
  const event = eventId ? await prisma.event.findUnique({ where: { id: eventId }, include: { series: true } }) : null
  // Ohne Reihe und Event: allgemeine Registrierung (/mein-konto/registrieren). Eine angegebene, aber unbekannte
  // Reihe bzw. ein unbekanntes Event bricht dagegen ab.
  if ((seriesId && !series) || (eventId && !event)) return

  const contextTitle = series ? series.title : event ? event.title : null
  const registerPath = series ? `/reihe/${series.slug}/registrieren` : event ? `/${event.slug}/registrieren` : '/mein-konto/registrieren'

  // Bei PIN-geschützter Reihe/Event nur MIT PIN-Freischaltung: Sonst wäre die Registrierung ein Weg an der
  // PIN vorbei - die Mitgliedschaft in der Reihe erlaubt später sogar Antworten über die Client-API.
  if ((series || event) && !(series ? await hasSeriesPinAccess(series) : await hasEventPinAccess(event!))) {
    redirect(`${registerPath}?error=pin${nextParam}`)
  }

  // Die Registrierung ist öffentlich und löst eine Mail an eine beliebige Adresse aus - jede Anfrage
  // zählt, damit niemand über dieses Formular fremde Postfächer mit Bestätigungs-Mails flutet. Dazu der
  // Bot-Schutz (ProofOfWork im Formular, suite-kit).
  if (powError(formData)) redirect(`${registerPath}?error=pow${nextParam}`)
  if (!(await reserve(registerRules(await clientIp(), email)))) {
    redirect(`${registerPath}?error=throttled${nextParam}`)
  }
  if (validatePassword(password, email)) {
    redirect(`${registerPath}?error=weak${nextParam}`)
  }

  // Gibt es die Adresse schon, antwortet die Seite trotzdem wie bei einer neuen Registrierung - wie Login und
  // Passwort-Reset verrät sie nicht, welche Adressen ein Konto haben (docs/AUDIT-2026-11.md, R-11). Die Person
  // bekommt stattdessen eine Mail mit dem Weg über "Passwort vergessen". Das Passwort wird auch dann gehasht, damit
  // die Antwortzeit gleich bleibt.
  const passwordHash = await hashPassword(password)
  let existing = await prisma.guestUser.findUnique({ where: { email }, include: { _count: { select: { participants: true } } } })
  // Eine abgelaufene, nie bestätigte Registrierung (app/lib/guest-retention.ts) blockiert die Adresse nicht bis zum
  // nächsten Cron-Lauf: Sie wird ersetzt, als gäbe es sie nicht.
  if (existing && !existing.isVerified && existing.createdAt < unverifiedGuestCutoff() && existing._count.participants === 0) {
    await deleteGuestUsers([existing.id])
    existing = null
  }
  if (existing) {
    try {
      await sendGuestAccountExistsEmail(existing)
    } catch (error) {
      console.error('Fehler beim Senden der Konto-vorhanden-Mail:', error)
    }
    redirect(`/mein-konto/login?registered=1${nextParam}`)
  }

  // Der Bestätigungs-Token steht nur im Mail-Link, in der Datenbank nur sein Hash (app/lib/tokens.ts).
  const verifyToken = generateToken()
  const guestUser = await prisma.guestUser.create({
    data: { email, passwordHash, name, verifyToken: hashToken(verifyToken), isVerified: false }
  })
  if (series) {
    await prisma.guestUserSeries.create({ data: { guestUserId: guestUser.id, seriesId: series.id } })
  }

  try {
    await sendGuestVerificationEmail(guestUser, contextTitle, next, verifyToken)
  } catch (error) {
    console.error('Fehler beim Senden der Nutzer-Verifizierungs-Mail:', error)
  }

  redirect(`/mein-konto/login?registered=1${nextParam}`)
}

/**
 * Prüft E-Mail/Passwort und erstellt bei Erfolg eine Gast-Session. Ein unverifiziertes
 * Konto (Klick auf den Bestätigungslink steht noch aus) darf sich bewusst noch nicht
 * einloggen, damit E-Mail-Adressen vor dem ersten Login als real bestätigt gelten.
 */
export async function loginGuestUser(formData: FormData) {
  const email = (formData.get('email') as string || '').trim().toLowerCase()
  const password = formPassword(formData, 'password')
  // Pfad eines Termins, von dem aus zum Login verlinkt wurde (siehe GuestRequiredGate) -
  // nach erfolgreichem Login geht es dorthin statt zum allgemeinen /mein-konto-Dashboard,
  // damit ein Gast, der wegen requireGuestUser zum Login geschickt wurde, direkt wieder bei
  // seinem Termin landet (das Dashboard listet Einzel-Events ohnehin nicht auf).
  const next = safeNextPath(formData.get('next') as string || null)
  const nextParam = next ? `&next=${encodeURIComponent(next)}` : ''

  // Drosselung nach IP UND E-Mail, der Versuch wird VOR der Prüfung atomar reserviert (siehe
  // app/lib/throttle.ts und loginUser in app/admin/actions.ts für die Begründung).
  const rules = loginRules(await clientIp(), email, 'guest-login')
  if (!(await reserve([rules.ip, rules.email]))) {
    redirect(`/mein-konto/login?error=locked${nextParam}`)
  }

  const guestUser = email ? await prisma.guestUser.findUnique({ where: { email } }) : null
  let passwordOk = false
  if (guestUser?.passwordHash) {
    const check = await verifyPassword(password, guestUser.passwordHash)
    passwordOk = check.ok
    if (check.ok && check.needsRehash) {
      await prisma.guestUser.update({ where: { id: guestUser.id }, data: { passwordHash: await hashPassword(password) } })
    }
  } else {
    // Gleich teure Prüfung wie bei bekannter Adresse, damit die Antwortzeit nichts verrät - auch nicht, dass ein Konto
    // kein eigenes Passwort hat (Anmeldung über ein anderes Tool, GuestIdentity).
    await verifyAgainstDummy(password)
  }

  if (!guestUser || !passwordOk) {
    redirect(`/mein-konto/login?error=1${nextParam}`)
  }
  if (!guestUser.isVerified) {
    redirect(`/mein-konto/login?error=unverified${nextParam}`)
  }

  await refund(rules.ip)
  await clearFailures([rules.email])
  await createGuestSession(guestUser.id) // neue Session, lastLoginAt aktuell (siehe app/lib/guest-auth.ts)
  // Anmeldung für ein anderes Tool (Teilnehmenden-Bestätigung): über eine Zwischenseite mit echtem
  // Seitenwechsel weiter, weil der Next-Client eine Weiterleitung aus einer Server Action in einen
  // Route Handler, der seinerseits auf eine andere Domain weiterleitet, nicht sauber abschließt.
  if (next?.startsWith('/api/suite/authorize?')) redirect(`/mein-konto/weiter?to=${encodeURIComponent(next)}`)
  redirect(next || '/mein-konto')
}

export async function logoutGuestUser() {
  await destroyGuestSession()
  redirect('/mein-konto/login')
}

const RESET_TOKEN_DURATION_MS = 1000 * 60 * 60 // 1 Stunde

/**
 * Fordert einen Passwort-Reset per E-Mail für ein Nutzer-Konto an. Zeigt IMMER dieselbe
 * neutrale Bestätigung (Weiterleitung zu ?sent=1) - unabhängig davon, ob die E-Mail
 * überhaupt zu einem Konto gehört, damit die Kontoexistenz nicht über das
 * Antwortverhalten verraten wird (gleiches Muster wie requestPasswordReset für
 * Admin-Konten in app/admin/actions.ts - hier gibt es aber keine Rolle, die
 * ausgeschlossen wird, jedes Nutzer-Konto darf sein Passwort selbst zurücksetzen).
 */
export async function requestGuestPasswordReset(formData: FormData) {
  const email = (formData.get('email') as string || '').trim().toLowerCase()
  // Jede Anfrage zählt (auch für unbekannte Adressen): keine Mail-Flut gegen fremde Postfächer und
  // kein Erraten von Konten über die Drosselung.
  if (email && (await reserve(resetRules(await clientIp(), email, 'guest-reset')))) {
    const guestUser = await prisma.guestUser.findUnique({ where: { email } })

    if (guestUser) {
      const resetToken = generateToken()
      const updated = await prisma.guestUser.update({
        where: { id: guestUser.id },
        data: { resetToken: hashToken(resetToken), resetTokenExpiresAt: new Date(Date.now() + RESET_TOKEN_DURATION_MS) }
      })
      // Nicht abwarten: Sonst wäre die Antwort bei existierender Adresse merklich langsamer.
      sendGuestPasswordResetEmail(updated, resetToken).catch(error => console.error('Fehler beim Senden der Nutzer-Passwort-Reset-Mail:', error))
    }
  }

  redirect('/mein-konto/forgot-password?sent=1')
}

/**
 * Setzt anhand eines gültigen, nicht abgelaufenen Reset-Tokens ein neues Passwort für ein
 * Nutzer-Konto. Invalidiert dabei alle bestehenden Gast-Sessions des Kontos und macht den
 * Token unbrauchbar. Markiert das Konto nebenbei als verifiziert, falls es das noch nicht
 * war - wer einen nur per Mail zustellbaren Reset-Link anklicken konnte, hat die
 * E-Mail-Adresse damit genauso bewiesen wie über den separaten Verifizierungslink.
 */
export async function resetGuestPassword(formData: FormData) {
  const token = formData.get('token') as string
  const password = formPassword(formData, 'password')

  const guestUser = token ? await prisma.guestUser.findUnique({ where: { resetToken: hashToken(token) } }) : null
  if (!guestUser || !guestUser.resetTokenExpiresAt || guestUser.resetTokenExpiresAt < new Date()) {
    redirect('/mein-konto/reset-password?error=invalid')
  }

  if (validatePassword(password, guestUser.email)) {
    redirect(`/mein-konto/reset-password?token=${encodeURIComponent(token)}&error=weak`)
  }

  await prisma.guestUser.update({
    where: { id: guestUser.id },
    data: {
      passwordHash: await hashPassword(password),
      resetToken: null,
      resetTokenExpiresAt: null,
      ...(guestUser.isVerified ? {} : { isVerified: true, verifiedAt: new Date(), verifyToken: null })
    }
  })
  await prisma.guestSession.deleteMany({ where: { guestUserId: guestUser.id } })

  redirect('/mein-konto/login?reset=1')
}

/**
 * Ändert das Passwort eines bereits eingeloggten Nutzer-Kontos - erfordert das aktuelle
 * Passwort statt eines Mail-Links (gleiches Prinzip wie changePassword für Admin-Konten
 * in app/admin/actions.ts). Invalidiert alle ANDEREN Gast-Sessions dieses Kontos, meldet
 * die aktuelle Sitzung aber nicht ab.
 */
export async function changeGuestPassword(formData: FormData) {
  const guestUser = await requireGuestUser()

  const currentPassword = formPassword(formData, 'currentPassword')
  const newPassword = formPassword(formData, 'newPassword')

  // Die Abfrage des aktuellen Passworts ist gedrosselt (Schutz gegen eine gekaperte Sitzung).
  const rule = passwordChangeRule(`guest:${guestUser.id}`)
  if (!(await reserve([rule]))) redirect('/mein-konto/account?error=locked')
  if (!guestUser.passwordHash) redirect('/mein-konto/account?error=nopassword')

  const check = await verifyPassword(currentPassword, guestUser.passwordHash)
  if (!check.ok) {
    redirect('/mein-konto/account?error=wrongpassword')
  }
  if (validatePassword(newPassword, guestUser.email)) {
    redirect('/mein-konto/account?error=weak')
  }

  await prisma.guestUser.update({ where: { id: guestUser.id }, data: { passwordHash: await hashPassword(newPassword) } })

  const cookieStore = await cookies()
  const currentToken = cookieStore.get(GUEST_SESSION_COOKIE)?.value
  await prisma.guestSession.deleteMany({
    where: { guestUserId: guestUser.id, ...(currentToken ? { token: { not: hashToken(currentToken) } } : {}) }
  })
  await clearFailures([rule])

  redirect('/mein-konto/account?passwordChanged=1')
}

/**
 * Fordert eine E-Mail-Änderung für ein Nutzer-Konto an - erfordert das aktuelle Passwort.
 * Die neue Adresse wird erst nach Klick auf den an SIE verschickten Bestätigungslink
 * wirksam (siehe /mein-konto/confirm-email), gleiches Prinzip wie requestEmailChange für
 * Admin-Konten.
 */
export async function requestGuestEmailChange(formData: FormData) {
  const guestUser = await requireGuestUser()

  const currentPassword = formPassword(formData, 'currentPassword')
  const newEmail = (formData.get('newEmail') as string || '').trim().toLowerCase()

  const rule = passwordChangeRule(`guest:${guestUser.id}`)
  if (!(await reserve([rule]))) redirect('/mein-konto/account?error=locked')
  if (!guestUser.passwordHash) redirect('/mein-konto/account?error=nopassword')

  const check = await verifyPassword(currentPassword, guestUser.passwordHash)
  if (!check.ok) {
    redirect('/mein-konto/account?error=wrongpassword')
  }
  await clearFailures([rule])

  if (newEmail === guestUser.email) return
  if (!isSingleEmail(newEmail)) redirect('/mein-konto/account?error=invalidemail')

  const existing = await prisma.guestUser.findUnique({ where: { email: newEmail } })
  if (existing) {
    redirect('/mein-konto/account?error=emailtaken')
  }

  const emailChangeToken = generateToken()
  const updated = await prisma.guestUser.update({
    where: { id: guestUser.id },
    data: {
      pendingEmail: newEmail,
      emailChangeToken: hashToken(emailChangeToken),
      emailChangeTokenExpiresAt: new Date(Date.now() + RESET_TOKEN_DURATION_MS)
    }
  })

  try {
    await sendGuestEmailChangeConfirmation(updated, emailChangeToken)
  } catch (error) {
    console.error('Fehler beim Senden der Nutzer-E-Mail-Änderungs-Bestätigung:', error)
  }

  redirect('/mein-konto/account?emailChangeRequested=1')
}

/**
 * Bricht eine noch nicht bestätigte E-Mail-Änderung wieder ab.
 */
export async function cancelGuestEmailChange() {
  const guestUser = await requireGuestUser()
  await prisma.guestUser.update({
    where: { id: guestUser.id },
    data: { pendingEmail: null, emailChangeToken: null, emailChangeTokenExpiresAt: null }
  })
  redirect('/mein-konto/account')
}

/**
 * Aktualisiert das zentrale Profil und spiegelt die Änderung sofort auf alle
 * Participant-Zeilen dieses Nutzer-Kontos über alle Reihen hinweg zurück - das ist der
 * Kern von "einmal ändern, überall aktuell" (siehe Architekturentscheidung zu #12).
 */
export async function updateGuestProfile(formData: FormData) {
  const guestUser = await requireGuestUser()

  // Dieselben Grenzen wie für eine Antwort (app/lib/rsvp-input.ts) - das Profil geht in jede Antwort des Kontos
  const name = singleLine(formData.get('name') as string || '').slice(0, RSVP_LIMITS.name)
  const phone = (formData.get('phone') as string || '').trim().slice(0, RSVP_LIMITS.phone) || null
  const dietaryOption = (formData.get('dietaryOption') as string || '').slice(0, RSVP_LIMITS.dietaryOption) || null
  const allergies = (formData.get('allergies') as string || '').trim().slice(0, RSVP_LIMITS.allergies) || null

  if (!name) return

  await prisma.guestUser.update({ where: { id: guestUser.id }, data: { name, phone, dietaryOption, allergies } })
  await prisma.participant.updateMany({ where: { guestUserId: guestUser.id }, data: { name, phone, dietaryOption, allergies } })
  // Der Name geht auch an verknüpfte Tools wie Seating (künftige Termine)
  const participants = await prisma.participant.findMany({ where: { guestUserId: guestUser.id }, select: { id: true } })
  notifyLinkedToolsOfParticipants(participants.map(p => p.id))

  revalidatePath('/mein-konto')
}

/**
 * Setzt die Präferenz, Bestätigungs-Mails (sendConfirmationEmail) zugunsten einer
 * Push-Benachrichtigung (sendConfirmationPush, siehe app/lib/push.ts und
 * shouldSuppressConfirmationEmail in app/actions.ts) zu unterdrücken. Das Aktivieren wird
 * serverseitig abgelehnt, solange das Konto gar kein aktives Push-Abo hat (für einen Termin,
 * für alle Termine oder über das verknüpfte Verwaltungskonto, guestUserHasPush) - sonst bekäme
 * der Gast beim nächsten Zusagen gar keine Benachrichtigung mehr. Das Deaktivieren ist immer erlaubt.
 */
export async function updateConfirmationEmailPreference(formData: FormData) {
  const guestUser = await requireGuestUser()
  const disable = formData.get('disableConfirmationEmails') === 'true'

  if (disable) {
    if (!(await guestUserHasPush(guestUser.id))) {
      redirect('/mein-konto/account?error=nopush')
    }
  }

  await prisma.guestUser.update({ where: { id: guestUser.id }, data: { disableConfirmationEmails: disable } })
  redirect('/mein-konto/account?confirmationPrefSaved=1')
}

/**
 * "Push für alle Termine" (Schalter unter /mein-konto): Das Abo dieses Geräts hängt am Konto statt an einem Termin und
 * gilt damit für alle Termine und Reihen des Kontos, auch künftige (pushRecipientsForParticipant in
 * app/lib/push-subscriptions.ts). Nur mit Gast-Sitzung, nur für das eigene Konto, nur Endpoints der Push-Dienste der
 * Browser-Hersteller (SSRF-Schutz).
 */
export async function subscribeGuestUserToPush(input: PushSubscriptionInput) {
  const subscription = validPushSubscription(input)
  if (!subscription) return
  const guestUser = await getCurrentGuestUser()
  if (!guestUser) return

  await prisma.guestUserPushSubscription.upsert({
    where: { guestUserId_endpoint: { guestUserId: guestUser.id, endpoint: subscription.endpoint } },
    update: { p256dh: subscription.p256dh, auth: subscription.auth, expiredAt: null },
    create: { ...subscription, guestUserId: guestUser.id }
  })
}

/** Schaltet "Push für alle Termine" auf diesem Gerät wieder ab - nur die Zeile des eigenen Kontos. */
export async function unsubscribeGuestUserFromPush(endpoint: unknown) {
  if (typeof endpoint !== 'string' || !endpoint) return
  const guestUser = await getCurrentGuestUser()
  if (!guestUser) return

  await prisma.guestUserPushSubscription.deleteMany({ where: { endpoint, guestUserId: guestUser.id } })
}

/**
 * Erzeugt einen API-Token für einen selbstgebauten Client (z.B. eine WatchOS-App, siehe
 * app/api/v1/). Gespeichert wird nur der Hash - der Klartext wird dem Nutzenden genau
 * einmal angezeigt und dafür kurz in einem httpOnly-Cookie zwischengelagert, statt ihn an
 * die URL zu hängen, wo er in der Browser-History und in Server-Logs stehen bliebe. Das
 * Cookie läuft nach einer Minute von selbst ab, weil eine Server Component es nach dem
 * Anzeigen nicht selbst löschen kann.
 */
export async function createApiToken(formData: FormData) {
  const guestUser = await requireGuestUser()
  const name = singleLine(formData.get('name') as string || '') || 'Unbenanntes Gerät'

  const token = generateApiToken()
  await prisma.guestApiToken.create({
    data: { name, tokenHash: hashApiToken(token), guestUserId: guestUser.id }
  })

  const cookieStore = await cookies()
  cookieStore.set(NEW_API_TOKEN_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60,
    path: '/mein-konto',
  })

  redirect('/mein-konto/account?tokenCreated=1')
}

/**
 * Widerruft einen API-Token endgültig. Die Löschung ist auf die eigenen Token beschränkt,
 * damit eine fremde Token-ID nicht das Gerät einer anderen Person abmelden kann.
 */
export async function revokeApiToken(formData: FormData) {
  const guestUser = await requireGuestUser()
  const tokenId = formData.get('tokenId') as string
  if (!tokenId) return

  await prisma.guestApiToken.deleteMany({ where: { id: tokenId, guestUserId: guestUser.id } })

  redirect('/mein-konto/account?tokenRevoked=1')
}

/**
 * Löscht das gesamte Nutzer-Konto unwiderruflich - Recht auf Löschung (Art. 17 DSGVO).
 * Anders als deleteMyParticipantData in app/actions.ts (löscht nur die Identität EINER
 * Reihe über den anonymen editToken-Link) betrifft dies das zentrale Konto und damit
 * ALLE Reihen, denen der Nutzer jemals zugeordnet war.
 */
export async function deleteGuestAccount() {
  const guestUser = await requireGuestUser()

  await notifyLinkedToolsBeforeDelete({ participant: { guestUserId: guestUser.id } })
  await prisma.rsvp.deleteMany({ where: { participant: { guestUserId: guestUser.id } } })
  await prisma.participantPushSubscription.deleteMany({ where: { participant: { guestUserId: guestUser.id } } })
  await prisma.participant.deleteMany({ where: { guestUserId: guestUser.id } })
  await prisma.guestUserSeries.deleteMany({ where: { guestUserId: guestUser.id } })
  await prisma.guestSession.deleteMany({ where: { guestUserId: guestUser.id } })
  await prisma.guestApiToken.deleteMany({ where: { guestUserId: guestUser.id } })
  await prisma.guestToolConsent.deleteMany({ where: { guestUserId: guestUser.id } })
  await prisma.guestUser.delete({ where: { id: guestUser.id } })

  const cookieStore = await cookies()
  cookieStore.set(GUEST_SESSION_COOKIE, '', { maxAge: 0, path: '/' })

  redirect('/mein-konto/login')
}

/**
 * "Konto jetzt bestätigen" auf /mein-konto/verify. Der Mail-Link selbst ändert nichts - erst
 * dieses Formular, weil Link-Scanner von Mail-Anbietern Links automatisch abrufen und sonst ein
 * mit fremder Adresse registriertes Konto ohne die Person bestätigt hätten (danach liefe es
 * unter dieser Adresse, z.B. auch für die Abstimmungs-Verifizierung). Der Token wird atomar
 * verbraucht (updateMany mit dem Token-Hash in der Bedingung).
 */
export async function confirmGuestAccount(formData: FormData) {
  const token = formData.get('token')
  const next = formData.get('next')
  const nextParam = typeof next === 'string' && next ? `&next=${encodeURIComponent(next)}` : ''
  if (typeof token !== 'string' || !token) redirect('/mein-konto/verify?error=invalid')

  // Abgelaufene Registrierungen (app/lib/guest-retention.ts) bestätigt der Link nicht mehr, auch bevor der Cron sie löscht
  const claimed = await prisma.guestUser.updateMany({
    where: { verifyToken: hashToken(token), createdAt: { gte: unverifiedGuestCutoff() } },
    data: { isVerified: true, verifiedAt: new Date(), verifyToken: null }
  })
  if (claimed.count !== 1) redirect('/mein-konto/verify?error=invalid')
  redirect(`/mein-konto/verify?done=1${nextParam}`)
}

/**
 * "Neue Adresse jetzt bestätigen" auf /mein-konto/confirm-email - Gegenstück zu
 * confirmEmailChange in app/admin/actions.ts. Nicht schon beim Öffnen des Links: Sonst könnte
 * jemand sein Konto auf eine fremde Adresse umstellen, deren Mail-Scanner den Link abruft.
 */
export async function confirmGuestEmailChange(formData: FormData) {
  const token = formData.get('token')
  if (typeof token !== 'string' || !token) redirect('/mein-konto/confirm-email?error=invalid')

  const guestUser = await prisma.guestUser.findUnique({ where: { emailChangeToken: hashToken(token) } })
  if (!guestUser || !guestUser.pendingEmail || !guestUser.emailChangeTokenExpiresAt || guestUser.emailChangeTokenExpiresAt < new Date()) {
    redirect('/mein-konto/confirm-email?error=invalid')
  }

  let claimed
  try {
    claimed = await prisma.guestUser.updateMany({
      where: { id: guestUser.id, emailChangeToken: hashToken(token) },
      data: { email: guestUser.pendingEmail, pendingEmail: null, emailChangeToken: null, emailChangeTokenExpiresAt: null }
    })
  } catch {
    // Die Wunsch-Adresse wurde inzwischen von einem anderen Konto belegt (Unique-Constraint)
    redirect('/mein-konto/confirm-email?error=taken')
  }
  if (claimed.count !== 1) redirect('/mein-konto/confirm-email?error=invalid')
  redirect('/mein-konto/confirm-email?done=1')
}

/**
 * Prüft eine Anfrage eines anderen Tools nach einer Teilnehmenden-Bestätigung erneut (die Werte
 * kommen aus dem Formular der Zustimmungsseite und sind damit frei manipulierbar).
 */
function participantRequest(app: string, state: string) {
  const origin = selfOrigin()
  if (!origin) return null
  const url = new URL('/api/suite/authorize', origin)
  url.search = new URLSearchParams({ app, state, kind: 'participant' }).toString()
  const parsed = parseAuthorizeRequest(url, [], getParticipantApps())
  return parsed.ok ? { request: parsed.request, continueTo: url.pathname + url.search } : null
}

/**
 * Zustimmung auf /mein-konto/freigabe: Dieses Teilnehmendenkonto darf sich im anfragenden Tool
 * anmelden. Legt beim ersten Mal die paarweise Kennung an (zufällig, nur dieses Tool sieht sie);
 * eine früher entzogene Freigabe wird mit derselben Kennung wieder erteilt. Danach weiter zum
 * Anbieter-Endpunkt, der jetzt die Bestätigung ausstellt.
 */
export async function grantToolConsent(formData: FormData) {
  const guestUser = await requireGuestUser()
  if (!guestUser.isVerified) redirect('/mein-konto/freigabe?error=unverified')
  if (!guestUser.passwordHash) redirect('/mein-konto/freigabe?error=nochain')
  const flow = participantRequest(String(formData.get('app') ?? ''), String(formData.get('state') ?? ''))
  if (!flow) redirect('/mein-konto/freigabe?error=app')

  await prisma.guestToolConsent.upsert({
    where: { guestUserId_app: { guestUserId: guestUser.id, app: flow.request.app } },
    create: { guestUserId: guestUser.id, app: flow.request.app, subject: randomBytes(24).toString('base64url') },
    update: { revokedAt: null, grantedAt: new Date() }
  })
  redirect(`/mein-konto/weiter?to=${encodeURIComponent(flow.continueTo)}`)
}

/**
 * Freigabe für ein Tool entziehen. Die Zeile bleibt (mit revokedAt), damit die Person bei einer
 * erneuten Freigabe dort dieselbe ist. Eine laufende Sitzung im anderen Tool endet spätestens
 * nach deren kurzer Laufzeit (24 Stunden), eine neue Anmeldung ist ab sofort nicht mehr möglich.
 */
export async function revokeToolConsent(formData: FormData) {
  const guestUser = await requireGuestUser()
  const consentId = formData.get('consentId')
  if (typeof consentId !== 'string') return
  await prisma.guestToolConsent.updateMany({ where: { id: consentId, guestUserId: guestUser.id, revokedAt: null }, data: { revokedAt: new Date() } })
  redirect('/mein-konto/account?consentRevoked=1')
}

/**
 * Löst auf Seite des Teilnehmendenkontos die Verknüpfung mit einem Verwaltungskonto (siehe
 * linkGuestAccount in app/admin/actions.ts). Gehört zum Recht, selbst über das eigene Konto zu
 * bestimmen: Ohne Verknüpfung öffnet ein Verwaltungs-Login dieses Konto nicht mehr mit.
 */
export async function unlinkAdminAccount() {
  const guestUser = await requireGuestUser()
  await prisma.user.updateMany({ where: { linkedGuestUserId: guestUser.id }, data: { linkedGuestUserId: null } })
  redirect('/mein-konto/account?adminUnlinked=1')
}

/**
 * Entfernt die Verknüpfung mit einem Konto aus einem anderen Tool. Nur mit eigenem Passwort, sonst wäre die einzige
 * Anmeldemöglichkeit weg (gleiches Prinzip wie unlinkIdentity für Verwaltungskonten).
 */
export async function unlinkGuestIdentity(formData: FormData) {
  const guestUser = await requireGuestUser()
  if (!guestUser.passwordHash) redirect('/mein-konto/account?error=lastlogin')
  const identityId = formData.get('identityId')
  if (typeof identityId !== 'string') return
  await prisma.guestIdentity.deleteMany({ where: { id: identityId, guestUserId: guestUser.id } })
  redirect('/mein-konto/account?unlinked=1')
}

/**
 * Blendet einen Termin aus, zu dem das Konto eingeladen wurde (GuestUserEvent.hiddenAt) - nur die eigene Einladung.
 * Der Zugang bleibt (Antworten über den Link geht weiter), der Termin steht nur nicht mehr unter "Mein Konto".
 */
export async function hideAccountInvite(formData: FormData) {
  const guestUser = await getCurrentGuestUser()
  if (!guestUser) redirect('/mein-konto/login')
  const inviteId = formData.get('inviteId')
  if (typeof inviteId === 'string') {
    await prisma.guestUserEvent.updateMany({ where: { id: inviteId, guestUserId: guestUser.id }, data: { hiddenAt: new Date() } })
  }
  revalidatePath('/mein-konto')
  redirect('/mein-konto')
}

/**
 * Speichert eine ohne Anmeldung abgegebene Antwort in diesem Konto (app/lib/save-answer.ts) - über den persönlichen
 * Link (`editToken`, Seite des Termins) oder die gleiche E-Mail-Adresse (`participantId`). Beide Werte kommen aus
 * einem Formular, geprüft wird in saveAnswer.
 */
export async function saveAnswerToAccount(formData: FormData) {
  const guestUser = await getCurrentGuestUser()
  if (!guestUser) redirect('/mein-konto/login')
  const editToken = formData.get('editToken')
  const participantId = formData.get('participantId')
  const result = typeof editToken === 'string' && editToken
    ? await saveAnswer(guestUser, { editToken })
    : typeof participantId === 'string' ? await saveAnswer(guestUser, { participantId }) : 'failed'
  revalidatePath('/mein-konto')
  redirect(`/mein-konto?answer=${result}`)
}
