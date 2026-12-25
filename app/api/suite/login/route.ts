// app/api/suite/login/route.ts
import type { NextRequest } from 'next/server'
import { buildAuthorizeRequestUrl, fetchDiscovery, normalizeOrigin, randomState, sanitizeNextPath } from 'suite-kit'
import { getCurrentUser, sessionCookieOptions } from '../../../lib/auth'
import { getCurrentGuestUser } from '../../../lib/guest-auth'
import { participantIdps, selfOrigin, staffIdps } from '../../../lib/suite'
import { DEFAULT_NEXT, isParticipantMode, isSuiteMode, redirectResponse, SUITE_STATE_COOKIE, SUITE_STATE_MAX_AGE_SECONDS, type SuiteFlow } from '../../../lib/suite-flow'

export const dynamic = 'force-dynamic'

/**
 * EMPFÄNGER-Seite, Schritt 1: Startet die Anmeldung mit einem Konto aus einem anderen
 * Tool (`?idp=<Origin>`). Erzeugt den einmaligen `state`, legt ihn in ein Cookie DIESES
 * Browsers und schickt den Browser zum Anbieter. Der Anbieter muss in SUITE_IDPS stehen -
 * die Adresse kommt nie ungeprüft aus der Anfrage.
 *
 * `mode=link` verknüpft stattdessen ein Konto mit dem bereits eingeloggten lokalen Konto
 * (Button unter /admin/account), statt ein neues Login zu erzeugen.
 *
 * `mode=participant` und `mode=participant-link` tun dasselbe für ein TEILNEHMENDENKONTO ("Mein Konto"): nur
 * Anbieter mit `participants: true`, angefordert wird `kind=participant`. Anbieter mit `staff: false` gelten umgekehrt
 * nie für Verwaltungskonten.
 */
export async function GET(request: NextRequest) {
  const origin = selfOrigin()
  const params = request.nextUrl.searchParams
  const modeParam = params.get('mode')
  const mode = isSuiteMode(modeParam) ? modeParam : 'login'
  const participant = isParticipantMode(mode)
  const loginPage = participant ? '/mein-konto/login' : '/admin/login'
  const next = sanitizeNextPath(params.get('next'), DEFAULT_NEXT[mode])

  const issuer = normalizeOrigin(params.get('idp') ?? '')
  const idp = (participant ? participantIdps() : staffIdps()).find(i => i.issuer === issuer)
  if (!origin || !idp) return redirectResponse(`${loginPage}?error=sso`, request.nextUrl.origin)

  if (mode === 'link' && !(await getCurrentUser())) {
    return redirectResponse(`/admin/login?next=${encodeURIComponent('/admin/account')}`, origin)
  }
  if (mode === 'participant-link' && !(await getCurrentGuestUser())) {
    return redirectResponse(`/mein-konto/login?next=${encodeURIComponent('/mein-konto/account')}`, origin)
  }

  const discovery = await fetchDiscovery(idp.issuer)
  if (!discovery) {
    // Verknüpfen: Die Person ist angemeldet, die Meldung gehört auf die Konto-Seite. Sonst bleibt das Ziel erhalten.
    if (mode === 'participant-link') return redirectResponse('/mein-konto/account?error=idp-unreachable', origin)
    if (participant) return redirectResponse(`${loginPage}?error=idp-unreachable&next=${encodeURIComponent(next)}`, origin)
    return redirectResponse('/admin/login?error=idp-unreachable', origin)
  }

  const state = randomState()
  const response = redirectResponse(buildAuthorizeRequestUrl(discovery.authorizeUrl, { app: origin, state, ...(participant ? { kind: 'participant' as const } : {}) }), origin)
  const flow: SuiteFlow = { state, issuer: idp.issuer, next, mode }
  response.cookies.set(SUITE_STATE_COOKIE, JSON.stringify(flow), sessionCookieOptions(SUITE_STATE_MAX_AGE_SECONDS))
  return response
}
