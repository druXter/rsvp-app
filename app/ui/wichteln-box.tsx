// app/ui/wichteln-box.tsx

/**
 * „🎁 Zum Wichteln“ (Idee Q14, app/api/wichteln-link/[eventId]/route.ts): führt eine Zusage, die beim Wichteln zählt,
 * auf die eigene Seite dort (Wunschzettel, wen man beschenkt). Nur dafür anzeigen; die Route prüft das trotzdem selbst.
 * Ein normales <a>, kein <Link> (Weiterleitung auf eine fremde Domain).
 */
export default function WichtelnBox({ eventId, editToken, className = '' }: { eventId: string; editToken?: string | null; className?: string }) {
  const href = `/api/wichteln-link/${eventId}${editToken ? `?token=${encodeURIComponent(editToken)}` : ''}`
  return (
    <div className={`rounded-xl border border-rose-200 bg-rose-50 p-4 text-center dark:border-rose-800 dark:bg-rose-950 ${className}`} data-testid="wichteln-box">
      <p className="text-sm text-rose-900 dark:text-rose-100">Wunschzettel, und nach der Auslosung: wen du beschenkst.</p>
      <a href={href} rel="noreferrer"
        className="mt-3 inline-block rounded-lg bg-rose-700 px-5 py-2 font-semibold text-white transition hover:bg-rose-800">
        🎁 Zum Wichteln
      </a>
    </div>
  )
}
