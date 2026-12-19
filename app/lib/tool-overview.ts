// app/lib/tool-overview.ts
import { fetchOverview, issueOverviewRequest, type OverviewItem } from 'suite-kit'
import { prisma } from './prisma'
import { getParticipantApps, getSigners, selfOrigin } from './suite'

/**
 * „Aus anderen Tools“ unter „Mein Konto“ (Idee Q15, suite-kit PROTOCOL.md „Übersicht für Teilnehmende“): Jedes Tool,
 * dem die Person ihr Teilnehmendenkonto freigegeben hat (GuestToolConsent, nicht entzogen) und das noch in
 * SUITE_PARTICIPANT_APPS steht, bekommt eine signierte Anfrage mit genau seiner paarweisen Kennung - nichts sonst. Die
 * Antworten (Titel, Stand, Links ins Tool) prüft suite-kit; ein Tool ohne Antwort fehlt einfach. Parallel, 3 Sekunden
 * je Tool.
 */
export type ToolOverview = { app: string; host: string; items: OverviewItem[] }

export async function loadToolOverviews(guestUserId: string): Promise<ToolOverview[]> {
  const issuer = selfOrigin()
  const signer = getSigners()[0]
  const apps = new Set(getParticipantApps())
  if (!issuer || !signer || apps.size === 0) return []
  const consents = await prisma.guestToolConsent.findMany({ where: { guestUserId, revokedAt: null }, select: { app: true, subject: true }, orderBy: { grantedAt: 'asc' } })
  const results = await Promise.all(consents.filter(c => apps.has(c.app)).map(async consent => {
    const request = issueOverviewRequest(signer, { issuer, audience: consent.app, subject: consent.subject })
    const items = await fetchOverview(consent.app, request)
    return items && items.length > 0 ? { app: consent.app, host: new URL(consent.app).host, items } : null
  }))
  return results.filter((r): r is ToolOverview => r !== null)
}
