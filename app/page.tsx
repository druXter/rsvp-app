// app/page.tsx
import Link from 'next/link'
import { getCurrentUser } from './lib/auth'
import { getCurrentGuestUser } from './lib/guest-auth'
import MyLinksForm from './ui/my-links-form'

/**
 * Die allgemeine Startseite (Landingpage) der Anwendung.
 * Dient als Einstiegspunkt und leitet Administratoren zum Dashboard weiter.
 */
export default async function Home() {
  // Führt direkt zum jeweiligen Dashboard, wenn die entsprechende Session bereits aktiv
  // ist - sonst würde ein bereits eingeloggter Nutzer hier immer wieder am Login landen
  // (bemerkt v.a. beim Einstieg über den globalen Footer/Impressum in der PWA).
  const user = await getCurrentUser()
  const guestUser = await getCurrentGuestUser()

  return (
    <div className="min-h-screen flex flex-col bg-gray-50 dark:bg-gray-900">

      {/* Hauptbereich (Hero Section) */}
      <main className="grow flex items-center justify-center px-4 py-12">
        <div className="max-w-2xl text-center space-y-6">
          <h1 className="text-4xl md:text-6xl font-extrabold text-gray-900 dark:text-gray-100 tracking-tight">
            Event-Management <br/> einfach gemacht.
          </h1>
          <p className="text-lg text-gray-600 dark:text-gray-400">
            Das schlanke RSVP-System für reibungslose Zusagen, Absagen und Gästelisten.
          </p>
          <div className="pt-8 flex flex-wrap gap-4 justify-center">
            <Link
              href={user ? '/admin' : '/admin/login'}
              className="inline-block bg-blue-600 text-white font-bold py-3 px-8 rounded-lg hover:bg-blue-700 transition shadow-lg"
            >
              {user ? `Zur Verwaltung (${user.email})` : 'Zur Verwaltung'}
            </Link>
            <Link
              href={guestUser ? '/mein-konto' : '/mein-konto/login'}
              className="inline-block bg-white dark:bg-gray-800 text-blue-700 dark:text-blue-300 font-bold py-3 px-8 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition shadow-lg border border-blue-200 dark:border-blue-800"
            >
              {guestUser ? `Zu Mein Konto (${guestUser.email})` : 'Mein Konto (Gäste-Login)'}
            </Link>
          </div>
          {/* Für Gäste ohne Konto, die ihre Mail nicht mehr finden (Idee Q17 der Suite) */}
          <section id="meine-links" className="max-w-md mx-auto bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-3">
            <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">Link zu deiner Antwort verloren?</h2>
            <MyLinksForm />
          </section>
        </div>
      </main>
      {/* Impressum/Datenschutz stehen jetzt im globalen Footer (app/layout.tsx) */}
    </div>
  )
}