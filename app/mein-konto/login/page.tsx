// app/mein-konto/login/page.tsx
import { SubmitButton, inputClass, linkClass } from '../../ui/kit'
import Link from 'next/link'
import { loginGuestUser } from '../actions'
import AuthError from '../../ui/auth-error'
import ParticipantIdps from '../../ui/participant-idps'

/**
 * Login-Seite für Gast-Konten ("Nutzer", siehe #12) - strikt getrennt vom Admin-Login
 * unter /admin/login (eigenes Cookie/Session-Modell, siehe app/lib/guest-auth.ts).
 */
export default async function GuestLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; registered?: string; reset?: string; next?: string }> }) {
  const params = await searchParams
  const hasError = params.error === '1'
  const unverified = params.error === 'unverified'
  const justRegistered = params.registered === '1'
  const wasReset = params.reset === '1'
  const next = params.next || ''

  return (
    <main className="min-h-screen bg-gray-100 dark:bg-gray-900 flex items-center justify-center px-4">
      <div className="max-w-md w-full bg-white dark:bg-gray-800 p-8 rounded-lg shadow space-y-6">
        <h1 className="text-2xl font-bold text-center text-gray-900 dark:text-gray-100">Mein Konto</h1>

        {justRegistered && (
          <div className="p-3 bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 text-sm rounded">
            Fast geschafft! Bitte bestätige dein Konto über den Link in der E-Mail, die wir dir gerade geschickt haben.
          </div>
        )}
        {wasReset && (
          <div className="p-3 bg-green-50 dark:bg-green-950 text-green-700 dark:text-green-300 text-sm rounded">
            Dein Passwort wurde erfolgreich zurückgesetzt. Du kannst dich jetzt einloggen.
          </div>
        )}
        {unverified && (
          <div className="p-3 bg-yellow-50 dark:bg-yellow-950 text-yellow-700 dark:text-yellow-300 text-sm rounded">
            Bitte bestätige zuerst dein Konto über den Link in deiner Bestätigungs-E-Mail.
          </div>
        )}
        {hasError && (
          <div className="p-3 bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300 text-sm rounded">
            E-Mail oder Passwort falsch. Bitte versuche es erneut.
          </div>
        )}

        <AuthError code={unverified ? undefined : params.error} />
        <form action={loginGuestUser} className="space-y-4">
          {next && <input type="hidden" name="next" value={next} />}
          <div>
            <label htmlFor="email" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">E-Mail</label>
            <input
              id="email"
              type="email"
              name="email"
              required
              className={inputClass}
              placeholder="deine-email@domain.de"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Passwort</label>
            <input
              id="password"
              type="password"
              name="password"
              required
              className={inputClass}
              placeholder="Passwort eingeben"
            />
          </div>

          <SubmitButton>Einloggen</SubmitButton>
        </form>

        <ParticipantIdps next={next} />

        <p className="text-sm text-center text-gray-500 dark:text-gray-400">
          <Link href="/mein-konto/forgot-password" className={linkClass}>Passwort vergessen?</Link>
          {' · '}
          Noch kein Konto? <Link href={`/mein-konto/registrieren${next ? `?next=${encodeURIComponent(next)}` : ''}`} className={linkClass}>Konto anlegen</Link>
        </p>

        <p className="text-sm text-center text-gray-500 dark:text-gray-400">
          Ohne Konto geantwortet? <Link href="/#meine-links" className={linkClass}>Links zuschicken lassen</Link>
        </p>

        <p className="text-xs text-center text-gray-500 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700 pt-4">
          Admin-Zugang für Events/Reihen? <Link href="/admin/login" className={linkClass}>Hier einloggen</Link>
        </p>
      </div>
    </main>
  )
}
