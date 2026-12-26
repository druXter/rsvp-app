// app/ui/save-answer-box.tsx
import Link from 'next/link'
import { saveAnswerToAccount } from '../mein-konto/actions'
import type { LinkedAnswer } from '../lib/save-answer'
import { buttonClass, linkClass, Notice } from './kit'

/**
 * Persönlicher Link einer Antwort ohne Konto (app/lib/save-answer.ts): anbieten, sie in "Mein Konto" zu speichern.
 * Gespeichert wird nur per Knopf. `path` ist die Seite des Termins ohne Parameter - nach dem Anmelden geht es mit dem
 * persönlichen Link dorthin zurück.
 */
export default function SaveAnswerBox({ answer, editToken, path, className = '' }: { answer: LinkedAnswer; editToken: string; path: string; className?: string }) {
  if (answer.state === 'exists') {
    return (
      <Notice tone="info" testId="save-answer" className={className}>
        Du bist angemeldet, bearbeitest hier aber die Antwort von {answer.name}, die zu keinem Konto gehört. In „Mein Konto“ hast du schon <Link href={path} className="underline">eine eigene Antwort</Link>.
      </Notice>
    )
  }
  return (
    <section className={`${className} rounded-xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800`} data-testid="save-answer" aria-labelledby="save-answer-title">
      <h2 id="save-answer-title" className="text-lg font-semibold text-gray-900 dark:text-gray-100">In „Mein Konto“ speichern?</h2>
      {answer.state === 'login' ? (
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          Diese Antwort gehört noch zu keinem Konto. <Link href={loginHref(path, editToken)} className={linkClass}>Anmelden oder Konto anlegen</Link>, dann kannst du sie dort speichern und brauchst den persönlichen Link nicht mehr.
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            Die Antwort von {answer.name} gehört noch zu keinem Konto. Nach dem Speichern findest du sie in „Mein Konto“, für Nachrichten gilt die E-Mail-Adresse deines Kontos, und der bisherige persönliche Link gilt nicht mehr.
          </p>
          <form action={saveAnswerToAccount} className="mt-4">
            <input type="hidden" name="editToken" value={editToken} />
            <button type="submit" className={buttonClass('primary')}>In Mein Konto speichern</button>
          </form>
        </>
      )}
    </section>
  )
}

/** Persönlicher Link, der (nicht mehr) gilt - etwa weil die Antwort in "Mein Konto" gespeichert wurde. Ohne Hinweis antwortet man sonst doppelt. */
export function InvalidLinkNotice({ path, loggedIn, className = '' }: { path: string; loggedIn: boolean; className?: string }) {
  return (
    <Notice tone="warning" testId="invalid-link" className={className}>
      Dieser persönliche Link gilt hier nicht (mehr). {loggedIn
        ? 'Zu deinem Konto gibt es hier noch keine Antwort.'
        : <>Hast du deine Antwort in „Mein Konto“ gespeichert, findest du sie dort: <Link href={`/mein-konto/login?next=${encodeURIComponent(path)}`} className="underline">Anmelden</Link>.</>} Unten gibst du eine neue Antwort ab.
    </Notice>
  )
}

const loginHref = (path: string, editToken: string) => `/mein-konto/login?next=${encodeURIComponent(`${path}?token=${editToken}`)}`
