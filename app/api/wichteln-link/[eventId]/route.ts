// app/api/wichteln-link/[eventId]/route.ts
import { NextResponse } from 'next/server'
import { resolveToolLinkAccess } from '../../../lib/linked-tools-access'
import { createWichtelOpenLink, isWichtelnConfirmed } from '../../../lib/wichteln'

export const dynamic = 'force-dynamic'

/** 303 wie beim Zeitplan: nie cachen und die URL mit dem editToken nicht per Referer weitergeben. */
function redirectTo(target: URL) {
  const response = NextResponse.redirect(target, 303)
  response.headers.set('Cache-Control', 'no-store')
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}

/**
 * „🎁 Zum Wichteln“ (Idee Q14): leitet eine Zusage, die beim Wichteln zählt (nicht abgewählt), mit einem kurz gültigen,
 * signierten Link (typ „wichtel-open“, app/lib/wichteln.ts) zur eigenen Seite beim Wichteln weiter -
 * `<Wichtel-Link>?t=<Nachricht>`, bei JEDEM Klick neu. Wer weitergeleitet wird (editToken genau dieses Termins oder
 * verifizierte Gast-Session, PIN, Zusage zählt), prüft resolveToolLinkAccess wie bei Zeitplan und Seating.
 */
export async function GET(request: Request, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params
  const access = await resolveToolLinkAccess(request, eventId, 'wichteln', isWichtelnConfirmed)
  if (!access.ok) return redirectTo(access.redirect)

  const { event, tool, link, rsvp } = access
  const target = new URL(link.url)
  target.searchParams.set('t', createWichtelOpenLink({ link, rsvpEventId: event.id, rsvpId: rsvp.id }, tool.secret))
  return redirectTo(target)
}
