// app/lib/account-request.ts
import { fetchDiscovery, type VerifyFailure } from 'suite-kit'
import { participantIdps, selfOrigin } from './suite'

type Expect = { issuer: string; audience: string; keys: { kid: string; publicKey: string }[] }

/**
 * Prüft eine signierte Anfrage des Tools "Konto" (Übersicht, Antworten) gegen alle Anbieter mit `participants: true`. Bei
 * unbekanntem Schlüssel wird dessen Discovery einmal frisch geladen (Schlüsselwechsel). null = von keinem gültig.
 */
export async function verifyAccountRequest<Claims>(
  token: string, verify: (token: string, expect: Expect) => { ok: true; claims: Claims } | { ok: false; reason: VerifyFailure }
): Promise<Claims | null> {
  const audience = selfOrigin()
  if (!audience) return null
  for (const { issuer } of participantIdps()) {
    let discovery = await fetchDiscovery(issuer)
    if (!discovery) continue
    let result = verify(token, { issuer, audience, keys: discovery.keys })
    if (!result.ok && result.reason === 'unknown-key') {
      discovery = await fetchDiscovery(issuer, { force: true })
      if (discovery) result = verify(token, { issuer, audience, keys: discovery.keys })
    }
    if (result.ok) return result.claims
  }
  return null
}
