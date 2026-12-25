// app/ui/participant-idps.tsx
import { idpLabel, participantIdps } from '../lib/suite'

const BUTTON = 'block w-full text-center border border-gray-300 dark:border-gray-600 rounded py-2 text-sm font-medium text-gray-800 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700'

/** Start der Anmeldung (oder des Verknüpfens) mit einem Teilnehmendenkonto aus einem anderen Tool. */
export function participantLoginHref(issuer: string, mode: 'participant' | 'participant-link', next?: string): string {
  return `/api/suite/login?mode=${mode}&idp=${encodeURIComponent(issuer)}${next ? `&next=${encodeURIComponent(next)}` : ''}`
}

/**
 * "Mit … anmelden" auf den Login- und Registrierungsseiten von "Mein Konto" - eine Zeile je Anbieter mit
 * "participants": true in SUITE_IDPS. Ohne einen solchen Anbieter erscheint nichts, das Formular daneben bleibt immer.
 */
export default function ParticipantIdps({ next }: { next?: string }) {
  const idps = participantIdps()
  if (idps.length === 0) return null
  return (
    <div className="border-t border-gray-200 dark:border-gray-700 pt-4 space-y-2" data-testid="participant-idps">
      <p className="text-sm text-center text-gray-500 dark:text-gray-400">Oder ohne eigenes Passwort:</p>
      {idps.map(idp => (
        // Bewusst <a> statt <Link>: ein Route Handler, der nicht vorab geladen werden soll.
        <a key={idp.issuer} href={participantLoginHref(idp.issuer, 'participant', next)} className={BUTTON}>
          Mit {idpLabel(idp)} anmelden
        </a>
      ))}
    </div>
  )
}

/** Knöpfe zum Verknüpfen unter "Konto-Einstellungen", nur für noch nicht verknüpfte Anbieter. */
export function ParticipantLinkButtons({ linked }: { linked: string[] }) {
  return participantIdps().filter(idp => !linked.includes(idp.issuer)).map(idp => (
    <a key={idp.issuer} href={participantLoginHref(idp.issuer, 'participant-link')} className={BUTTON}>
      Mit {idpLabel(idp)} verknüpfen
    </a>
  ))
}
