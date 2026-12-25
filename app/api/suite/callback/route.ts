// app/api/suite/callback/route.ts
import type { NextRequest, NextResponse } from 'next/server'
import { fetchDiscovery, safeEqual, sanitizeNextPath, type LoginClaims, PARTICIPANT_TYP, verifyLoginAssertion, verifyParticipantAssertion } from 'suite-kit'
import { prisma } from '../../../lib/prisma'
import { getCurrentUser, issueSession, sessionCookieOptions, SESSION_COOKIE, SESSION_DURATION_MS } from '../../../lib/auth'
import { getCurrentGuestUser, GUEST_SESSION_COOKIE, GUEST_SESSION_DURATION_MS, guestSessionCookieOptions, issueGuestSession, issueLinkedGuestSession } from '../../../lib/guest-auth'
import { guestForParticipant, linkGuestIdentity } from '../../../lib/guest-federation'
import { getIdps, mapRole, participantIdps, selfOrigin, staffIdps } from '../../../lib/suite'
import { DEFAULT_NEXT, isParticipantMode, parseFlow, redirectResponse, SUITE_STATE_COOKIE, type SuiteFlow } from '../../../lib/suite-flow'

export const dynamic = 'force-dynamic'

/**
 * EMPFÄNGER-Seite, Schritt 3: Der Anbieter schickt den Browser mit einer signierten
 * Login-Bestätigung hierher zurück. Geprüft wird: Cookie mit `state` vorhanden UND gleich
 * dem zurückgegebenen `state` (bindet den Vorgang an genau diesen Browser), Anbieter
 * konfiguriert, Signatur gültig, `aud` = dieses Tool, `nonce` = `state`, nicht abgelaufen.
 * Das state-Cookie wird in JEDEM Fall gelöscht - eine Bestätigung ist nur einmal nutzbar.
 * Fehler sehen Nutzende nur als allgemeine Meldung, der genaue Grund steht im Server-Log.
 * Beim Verknüpfen (mode "link") landen Fehler auf der Konto-Seite, nicht auf der Login-Seite:
 * Die Person ist dann eingeloggt, /admin/login leitet sie sofort weiter und die Meldung
 * (z.B. linked-other) erschiene nie. Ohne Sitzung bleibt es bei der Login-Seite.
 *
 * Teilnehmendenkonten (mode "participant"/"participant-link") laufen ab der Bestätigung getrennt, siehe
 * participantCallback: andere Bestätigungsart, nur eine Gast-Sitzung, Fehler unter /mein-konto.
 *
 * Fehlt das state-Cookie ganz, wurde dieser Rücksprung meist ein zweites Mal geladen (manche Browser tun das, etwa beim
 * Wiederherstellen eines Tabs). Wer dann schon angemeldet ist, kommt ohne Fehlermeldung weiter - eine Sitzung entsteht
 * dabei nie (PROTOCOL.md, Regel 3).
 */
export async function GET(request: NextRequest) {
  const origin = selfOrigin()
  const requestOrigin = request.nextUrl.origin

  const finish = (response: NextResponse): NextResponse => {
    response.cookies.set(SUITE_STATE_COOKIE, '', { ...sessionCookieOptions(0), maxAge: 0 })
    return response
  }
  const flow = parseFlow(request.cookies.get(SUITE_STATE_COOKIE)?.value)

  const fail = async (code: string, detail?: string): Promise<NextResponse> => {
    if (detail) console.warn(`[suite] Anmeldung abgelehnt (${code}): ${detail}`)
    if (flow && isParticipantMode(flow.mode)) {
      const linking = flow.mode === 'participant-link' && !!(await getCurrentGuestUser())
      return finish(redirectResponse(linking
        ? `/mein-konto/account?error=${code}`
        : `/mein-konto/login?error=${code}&next=${encodeURIComponent(sanitizeNextPath(flow.next, DEFAULT_NEXT.participant))}`, requestOrigin))
    }
    const toAccount = flow?.mode === 'link' && !!(await getCurrentUser())
    return finish(redirectResponse(`${toAccount ? '/admin/account' : '/admin/login'}?error=${code}`, requestOrigin))
  }

  const assertion = request.nextUrl.searchParams.get('assertion')
  const stateParam = request.nextUrl.searchParams.get('state')
  if (!flow) {
    const guest = isParticipantAssertion(assertion)
    if (guest ? await getCurrentGuestUser() : await getCurrentUser()) return finish(redirectResponse(guest ? '/mein-konto' : '/admin', requestOrigin))
    console.warn('[suite] Anmeldung abgelehnt (sso): state-Cookie fehlt (abgelaufen, blockiert oder Rücksprung doppelt geladen)')
    return finish(redirectResponse(`${guest ? '/mein-konto/login' : '/admin/login'}?error=sso`, requestOrigin))
  }
  if (!origin || !assertion || !stateParam) return fail('sso', 'Rücksprung unvollständig')
  if (!safeEqual(stateParam, flow.state)) return fail('sso', 'state stimmt nicht mit dem Cookie überein')

  if (isParticipantMode(flow.mode)) return participantCallback(flow, assertion, origin, requestOrigin, finish, fail)

  const idp = staffIdps().find(i => i.issuer === flow.issuer)
  if (!idp) return fail('sso', 'Anbieter nicht (mehr) konfiguriert')

  let discovery = await fetchDiscovery(idp.issuer)
  if (!discovery) return fail('idp-unreachable')

  const expectation = () => ({ issuer: idp.issuer, audience: origin, nonce: flow.state, keys: discovery!.keys })
  let result = verifyLoginAssertion(assertion, expectation())
  if (!result.ok && result.reason === 'unknown-key') {
    // Vermutlich Schlüsselrotation beim Anbieter: EINMAL frisch laden und erneut prüfen (fetchDiscovery
    // lädt mit force höchstens einmal pro Minute und Anbieter neu, sonst kommt das Dokument aus dem Cache).
    discovery = await fetchDiscovery(idp.issuer, { force: true })
    if (discovery) result = verifyLoginAssertion(assertion, expectation())
  }
  if (!result.ok) return fail('sso', `Bestätigung ungültig: ${result.reason}`)

  const claims = result.claims
  const next = sanitizeNextPath(flow.next, DEFAULT_NEXT[flow.mode])

  const identity = await prisma.externalIdentity.findUnique({
    where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } },
    include: { user: { select: { id: true, email: true, passwordHash: true } } }
  })

  if (flow.mode === 'link') {
    const current = await getCurrentUser()
    if (!current) return fail('sso', 'Verknüpfung ohne Sitzung')
    if (identity && identity.userId !== current.id) return fail('linked-other')
    if (!identity) {
      await prisma.externalIdentity.create({ data: { issuer: claims.iss, subject: claims.sub, userId: current.id } })
    }
    return finish(redirectResponse(`${next}${next.includes('?') ? '&' : '?'}linked=1`, requestOrigin))
  }

  const userId = identity ? await syncExistingUser(identity.user, claims) : await provisionUser(idp, claims)
  if (typeof userId !== 'string') return fail(userId.code, userId.detail)

  const token = await issueSession(userId)
  // Verknüpftes Teilnehmendenkonto mit anmelden, wie beim Login mit Passwort (siehe loginUser).
  const guestToken = await issueLinkedGuestSession(userId)
  const response = finish(redirectResponse(next, requestOrigin))
  response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(SESSION_DURATION_MS / 1000))
  if (guestToken) response.cookies.set(GUEST_SESSION_COOKIE, guestToken, guestSessionCookieOptions(GUEST_SESSION_DURATION_MS / 1000))
  return response
}

/**
 * Art der Bestätigung aus ihrem Kopf - UNGEPRÜFT und nur dafür da, ohne state-Cookie die passende Seite zu wählen
 * ("Mein Konto" oder Verwaltung). Entscheidet nie über eine Anmeldung.
 */
function isParticipantAssertion(assertion: string | null): boolean {
  try {
    return JSON.parse(Buffer.from((assertion ?? '').split('.')[0], 'base64url').toString()).typ === PARTICIPANT_TYP
  } catch {
    return false
  }
}

/**
 * Teilnehmendenkonto anmelden oder verknüpfen: nur Anbieter mit `participants: true`, nur eine Teilnehmenden-Bestätigung
 * (eine Login-Bestätigung scheitert am Typ). Setzt ausschließlich die Gast-Sitzung, 30 Tage wie beim Login mit Passwort
 * (Ausnahme von der 24-Stunden-Regel, siehe PROTOCOL.md) - nie eine Verwaltungssitzung, auch nicht bei verknüpften Konten.
 */
async function participantCallback(
  flow: SuiteFlow, assertion: string, origin: string, requestOrigin: string,
  finish: (response: NextResponse) => NextResponse, fail: (code: string, detail?: string) => Promise<NextResponse>
): Promise<NextResponse> {
  const idp = participantIdps().find(i => i.issuer === flow.issuer)
  if (!idp) return fail('sso', 'Anbieter liefert (nicht mehr) Teilnehmendenkonten')
  let discovery = await fetchDiscovery(idp.issuer)
  if (!discovery) return fail('idp-unreachable')
  const expectation = () => ({ issuer: idp.issuer, audience: origin, nonce: flow.state, keys: discovery!.keys })
  let result = verifyParticipantAssertion(assertion, expectation())
  if (!result.ok && result.reason === 'unknown-key') {
    discovery = await fetchDiscovery(idp.issuer, { force: true })
    if (discovery) result = verifyParticipantAssertion(assertion, expectation())
  }
  if (!result.ok) return fail('sso', `Bestätigung ungültig: ${result.reason}`)

  const next = sanitizeNextPath(flow.next, DEFAULT_NEXT[flow.mode])
  if (flow.mode === 'participant-link') {
    const current = await getCurrentGuestUser()
    if (!current) return fail('sso', 'Verknüpfung ohne Sitzung')
    const linked = await linkGuestIdentity(current.id, result.claims)
    if (!linked.ok) return fail(linked.code, linked.detail)
    return finish(redirectResponse(`${next}${next.includes('?') ? '&' : '?'}linked=1`, requestOrigin))
  }

  const guest = await guestForParticipant(result.claims)
  if (!guest.ok) return fail(guest.code, guest.detail)
  const token = await issueGuestSession(guest.guestUserId)
  const response = finish(redirectResponse(next, requestOrigin))
  response.cookies.set(GUEST_SESSION_COOKIE, token, guestSessionCookieOptions(GUEST_SESSION_DURATION_MS / 1000))
  return response
}

/**
 * Bekannte Verknüpfung: Bei rein föderierten Konten (ohne eigenes Passwort) wird eine
 * beim Anbieter geänderte E-Mail-Adresse nachgezogen, sofern sie hier nicht schon
 * vergeben ist. Konten mit eigenem Passwort behalten ihre lokale Adresse.
 */
async function syncExistingUser(
  user: { id: string; email: string; passwordHash: string | null },
  claims: LoginClaims
): Promise<string> {
  if (user.passwordHash === null && user.email !== claims.email) {
    const taken = await prisma.user.findUnique({ where: { email: claims.email }, select: { id: true } })
    if (!taken) await prisma.user.update({ where: { id: user.id }, data: { email: claims.email } })
  }
  return user.id
}

/**
 * Unbekannte Verknüpfung beim Login: legt ein Konto ohne Passwort an (falls für diesen
 * Anbieter erlaubt). Bewusst KEIN automatisches Zusammenführen mit einem bestehenden
 * lokalen Konto über die E-Mail - das wäre eine Übernahme-Lücke, sobald ein Anbieter
 * Adressen weniger streng prüft. Wer hier schon ein Konto hat, verknüpft es bewusst
 * unter /admin/account aus einer bestehenden Sitzung heraus.
 */
async function provisionUser(
  idp: ReturnType<typeof getIdps>[number],
  claims: LoginClaims
): Promise<string | { code: string; detail?: string }> {
  if (await prisma.user.findUnique({ where: { email: claims.email }, select: { id: true } })) {
    return { code: 'email-taken' }
  }
  if (!idp.autoProvision) return { code: 'not-linked' }

  try {
    const user = await prisma.user.create({
      data: {
        email: claims.email,
        role: mapRole(idp, claims.role),
        identities: { create: { issuer: claims.iss, subject: claims.sub } }
      }
    })
    return user.id
  } catch (error) {
    // Gleichzeitiger zweiter Login mit derselben Person (Unique-Verstoß) - einfach neu versuchen lassen.
    return { code: 'sso', detail: `Konto konnte nicht angelegt werden: ${(error as Error).message}` }
  }
}
