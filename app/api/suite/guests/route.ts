// app/api/suite/guests/route.ts
import { NextResponse } from 'next/server'
import { buildGuestList, verifyGuestsRequest, type GuestList } from 'suite-kit'
import { readLimitedText } from 'suite-kit/web'
import { findAccountEvent } from '../../../lib/account-events'
import { verifyAccountRequest } from '../../../lib/account-request'
import { publicGuests, showsGuestsToAccount } from '../../../lib/guest-list'
import { prisma } from '../../../lib/prisma'

export const dynamic = 'force-dynamic'

const reply = (body: GuestList | { error: string }, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/**
 * Gästeliste eines Termins für die Android-App (suite-kit PROTOCOL.md "Gästeliste für Teilnehmende"): Das Tool "Konto" fragt
 * signiert für eine Person. Sie bekommt dieselbe Liste wie auf der Seite, nur für Termine, die sie unter "Mein Konto" sieht,
 * und nur, solange die Gästeliste sichtbar geschaltet ist.
 */
export async function POST(request: Request) {
  const body = await readLimitedText(request, 10_000)
  const claims = body === null ? null : await verifyAccountRequest(body, verifyGuestsRequest)
  if (!claims) return reply({ error: 'invalid request' }, 401)

  const identity = await prisma.guestIdentity.findUnique({
    where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } }, include: { guestUser: { select: { id: true, isVerified: true } } }
  })
  const event = identity?.guestUser.isVerified ? await findAccountEvent(identity.guestUser.id, claims.item) : null
  if (!event || !showsGuestsToAccount(event)) return reply({ error: 'not found' }, 404)
  return reply(buildGuestList(await publicGuests(event)))
}
