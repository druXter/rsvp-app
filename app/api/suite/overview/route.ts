// app/api/suite/overview/route.ts
import { NextResponse } from 'next/server'
import { buildOverviewResponse, fetchDiscovery, verifyOverviewRequest, type OverviewClaims } from 'suite-kit'
import { readLimitedText } from 'suite-kit/web'
import { accountOverview } from '../../../lib/account-overview'
import { prisma } from '../../../lib/prisma'
import { participantIdps, selfOrigin } from '../../../lib/suite'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * EMPFÄNGER-Seite der Übersicht (suite-kit PROTOCOL.md): Das Tool "Konto" fragt mit einer signierten Anfrage (paarweise
 * Kennung nur für rsvp-app), welche Termine die Person hier hat. Nur Anbieter mit `participants: true`; eine
 * unbekannte Kennung bekommt eine leere Liste. Ändert nichts. Die Gegenrichtung (rsvp-app fragt andere Tools für
 * die eigene Seite "Mein Konto") steht in app/lib/tool-overview.ts.
 */
export async function POST(request: Request) {
  const origin = selfOrigin()
  const body = await readLimitedText(request, 5_000)
  if (!origin || body === null) return NextResponse.json({ error: 'invalid' }, { status: 400, headers: NO_STORE })

  let claims: OverviewClaims | null = null
  for (const idp of participantIdps()) {
    let discovery = await fetchDiscovery(idp.issuer)
    if (!discovery) continue
    let result = verifyOverviewRequest(body, { issuer: idp.issuer, audience: origin, keys: discovery.keys })
    if (!result.ok && result.reason === 'unknown-key') {
      discovery = await fetchDiscovery(idp.issuer, { force: true })
      if (discovery) result = verifyOverviewRequest(body, { issuer: idp.issuer, audience: origin, keys: discovery.keys })
    }
    if (result.ok) {
      claims = result.claims
      break
    }
  }
  if (!claims) return NextResponse.json({ error: 'invalid request' }, { status: 401, headers: NO_STORE })

  const identity = await prisma.guestIdentity.findUnique({
    where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } },
    select: { guestUserId: true, guestUser: { select: { isVerified: true } } }
  })
  const items = identity?.guestUser.isVerified ? await accountOverview(identity.guestUserId, { origin, issuer: claims.iss }) : []
  return NextResponse.json(buildOverviewResponse(items), { headers: NO_STORE })
}
