// app/api/suite/overview/route.ts
import { NextResponse } from 'next/server'
import { buildOverviewResponse, verifyOverviewRequest } from 'suite-kit'
import { readLimitedText } from 'suite-kit/web'
import { accountOverview } from '../../../lib/account-overview'
import { verifyAccountRequest } from '../../../lib/account-request'
import { prisma } from '../../../lib/prisma'
import { selfOrigin } from '../../../lib/suite'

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
  const claims = await verifyAccountRequest(body, verifyOverviewRequest)
  if (!claims) return NextResponse.json({ error: 'invalid request' }, { status: 401, headers: NO_STORE })

  const identity = await prisma.guestIdentity.findUnique({
    where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } },
    select: { guestUserId: true, guestUser: { select: { isVerified: true } } }
  })
  const items = identity?.guestUser.isVerified ? await accountOverview(identity.guestUserId, { origin, issuer: claims.iss, details: claims.details }) : []
  return NextResponse.json(buildOverviewResponse(items), { headers: NO_STORE })
}
