import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { buildAuthorizeResponseUrl, buildDiscoveryDocument, issueAnswerRequest, issueGuestsRequest, issueLoginAssertion, issueOverviewRequest, issueParticipantAssertion, loadSigner, parseAuthorizeRequest, type AnswerRequest } from 'suite-kit'
import { KONTO_BASE_URL, KONTO_ISSUER } from '../../playwright.config'

// Test-Doppel für das Tool "Konto" als ANBIETER von Teilnehmendenkonten: Discovery und Authorize mit einer von den Tests
// eingestellten Person. Läuft im Testprozess (tests/e2e/konto.spec.ts startet und beendet es). Bewusst auf `localhost`
// statt 127.0.0.1: unterschiedliche Hostnamen, sonst teilten sich die Tools Cookies (suite-kit README, Stolpersteine).

const seed = createHash('sha256').update('rsvp-e2e-konto').digest()
const signer = loadSigner(Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]).toString('base64url'))

/** email fehlt = der Anbieter gibt rsvp-app keine Adresse. staff = stellt stattdessen eine Verwaltungs-Bestätigung aus. */
export type KontoPerson = { sub: string; name: string; email?: string; staff?: boolean }

let person: KontoPerson | null = null
let lastRedirect: string | null = null

/** Wer bei Konto angemeldet ist und zugestimmt hat. */
export function setPerson(value: KontoPerson | null) {
  person = value
  lastRedirect = null
}
/** Zuletzt ausgestellte Rücksprung-Adresse (für doppelt geladene Rücksprünge). */
export const lastRedirectToApp = () => lastRedirect

/** Anfrage "Übersicht für Teilnehmende", wie Konto sie an rsvp-app schickt. */
export function overviewRequest(subject: string, input: { audience?: string; issuer?: string; details?: boolean } = {}): string {
  return issueOverviewRequest(signer, { issuer: input.issuer ?? KONTO_ISSUER, audience: input.audience ?? KONTO_BASE_URL, subject, details: input.details })
}

/** Anfrage "Antworten für Teilnehmende": Formular holen oder Antwort abschicken. */
export function answerRequest(subject: string, input: AnswerRequest, over: { audience?: string; issuer?: string } = {}): string {
  return issueAnswerRequest(signer, { issuer: KONTO_ISSUER, audience: KONTO_BASE_URL, ...over, subject, ...input })
}

/** Anfrage "Gästeliste für Teilnehmende". */
export function guestsRequest(subject: string, item: string, over: { audience?: string; issuer?: string } = {}): string {
  return issueGuestsRequest(signer, { issuer: KONTO_ISSUER, audience: KONTO_BASE_URL, ...over, subject, item })
}

export async function startKonto(): Promise<Server[]> {
  return Promise.all(['127.0.0.1', '::1'].map(host => new Promise<Server>((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', KONTO_ISSUER)
      if (url.pathname === '/.well-known/suite-identity') {
        const doc = buildDiscoveryDocument({ issuer: KONTO_ISSUER, name: 'Konto', signers: [signer] })
        return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(doc))
      }
      if (url.pathname === '/api/suite/authorize' && person) {
        const parsed = parseAuthorizeRequest(url, [KONTO_BASE_URL], [KONTO_BASE_URL])
        if (!parsed.ok) return response.writeHead(400).end(`Abgelehnt: ${parsed.reason}`)
        const claims = { issuer: KONTO_ISSUER, audience: parsed.request.app, subject: person.sub, name: person.name, nonce: parsed.request.state }
        const assertion = person.staff
          ? issueLoginAssertion(signer, { ...claims, email: person.email!, role: 'ADMIN' })
          : issueParticipantAssertion(signer, { ...claims, ...(person.email ? { email: person.email } : {}) })
        lastRedirect = buildAuthorizeResponseUrl(parsed.request, assertion)
        return response.writeHead(303, { Location: lastRedirect, 'Cache-Control': 'no-store' }).end()
      }
      response.writeHead(404).end('nicht angemeldet')
    })
    server.once('error', reject)
    server.listen(Number(new URL(KONTO_ISSUER).port), host, () => resolve(server))
  })))
}
