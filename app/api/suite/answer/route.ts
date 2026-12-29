// app/api/suite/answer/route.ts
import { NextResponse } from 'next/server'
import { MAX_ANSWER_REQUEST, verifyAnswerRequest, type AnswerForm, type AnswerResult } from 'suite-kit'
import { readLimitedText } from 'suite-kit/web'
import { answerForm, loadAnswerable, saveAccountAnswer } from '../../../lib/account-answer'
import { verifyAccountRequest } from '../../../lib/account-request'
import { prisma } from '../../../lib/prisma'
import { selfOrigin } from '../../../lib/suite'

export const dynamic = 'force-dynamic'

const reply = (body: AnswerForm | AnswerResult | { error: string }, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/**
 * Antwort auf einen Termin aus der Android-App (Idee N17, suite-kit PROTOCOL.md "Antworten für Teilnehmende"): Das Tool
 * "Konto" holt das Formular und schickt die ausgefüllte Antwort, signiert und nur für diese Person. Was sie beantworten
 * darf, entscheidet app/lib/account-answer.ts bei jeder Anfrage neu.
 */
export async function POST(request: Request) {
  const origin = selfOrigin()
  const body = await readLimitedText(request, MAX_ANSWER_REQUEST)
  if (!origin || body === null) return reply({ error: 'invalid' }, 400)
  const claims = await verifyAccountRequest(body, verifyAnswerRequest)
  if (!claims) return reply({ error: 'invalid request' }, 401)

  const identity = await prisma.guestIdentity.findUnique({
    where: { issuer_subject: { issuer: claims.iss, subject: claims.sub } }, include: { guestUser: true }
  })
  const target = identity?.guestUser.isVerified ? await loadAnswerable(identity.guestUser, claims.item) : null
  if (!target) return reply({ error: 'not found' }, 404)

  const link = { origin, issuer: claims.iss }
  return reply(claims.action === 'form' ? await answerForm(target, link) : await saveAccountAnswer(target, claims.values, link))
}
