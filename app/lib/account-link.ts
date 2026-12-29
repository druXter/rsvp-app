// app/lib/account-link.ts

/**
 * Link aus dem Tool "Konto" (oder dessen App) hierher: immer über die Anmeldung mit diesem Konto (`mode=participant`) -
 * die Person ist dort angemeldet, hier vielleicht nicht (mehr).
 */
export function accountLink(input: { origin: string; issuer: string }, path: string): string {
  return `${input.origin}/api/suite/login?${new URLSearchParams({ mode: 'participant', idp: input.issuer, next: path })}`
}

export function eventPath(event: { slug: string; series?: { slug: string } | null }): string {
  return event.series ? `/reihe/${event.series.slug}/${event.slug}` : `/${event.slug}`
}
