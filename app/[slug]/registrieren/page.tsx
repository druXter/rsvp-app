// app/[slug]/registrieren/page.tsx
import { hasPinCookie } from '../../lib/pin'
import { ProofOfWork, SubmitButton, inputClass, linkClass } from '../../ui/kit'
import { prisma } from '../../lib/prisma'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import PinForm from '../pin-form'
import { registerGuestUser } from '../../mein-konto/actions'
import AuthError from '../../ui/auth-error'
import ParticipantIdps from '../../ui/participant-idps'


/**
 * Selbstregistrierung für ein Nutzer-Konto, gebunden an EIN Einzel-Event (die Event-Slug in
 * der URL) - das Gegenstück zu app/reihe/[seriesSlug]/registrieren/page.tsx für ein Event
 * ohne Reihe. Hinter derselben Event-PIN wie der Rest des Events. Anders als bei einer Reihe
 * entsteht hier keine Mitgliedschaft (kein GuestUserSeries-Äquivalent für Einzel-Events) -
 * das Konto verknüpft sich erst über performRsvpSubmission mit einem Participant, sobald
 * tatsächlich geantwortet wird.
 */
export default async function RegisterGuestUserForEventPage({
  params,
  searchParams
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ error?: string; next?: string }>
}) {
  const { slug } = await params
  const { error, next } = await searchParams
  const loginHref = `/mein-konto/login${next ? `?next=${encodeURIComponent(next)}` : ''}`

  const event = await prisma.event.findUnique({ where: { slug } })
  if (!event) notFound()

  let isAuthorized = true
  if (event.eventPin) {
    if (!(await hasPinCookie('event', event.id, event.eventPin))) isAuthorized = false
  }

  if (!isAuthorized) {
    return (
      <main className="min-h-screen bg-gray-50 dark:bg-gray-900">
        <PinForm eventId={event.id} slug={event.slug} title={event.title} />
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-gray-50 dark:bg-gray-900 py-10 flex items-center justify-center px-4">
      <div className="max-w-md w-full bg-white dark:bg-gray-800 p-8 rounded-lg shadow space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Konto für {event.title}</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Für dieses Event ist ein Teilnehmendenkonto erforderlich, um teilzunehmen.
          </p>
        </div>

        <AuthError code={error} />
        <form action={registerGuestUser} className="space-y-4">
          <input type="hidden" name="eventId" value={event.id} />
          {next && <input type="hidden" name="next" value={next} />}

          <div>
            <label htmlFor="name" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Name</label>
            <input id="name" type="text" name="name" required className={inputClass} placeholder="Max Mustermann" />
          </div>

          <div>
            <label htmlFor="email" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">E-Mail</label>
            <input id="email" type="email" name="email" required className={inputClass} placeholder="max@beispiel.de" />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Passwort</label>
            <input id="password" type="password" name="password" required minLength={10} className={inputClass} placeholder="Mindestens 10 Zeichen" />
          </div>

          <ProofOfWork />
          <SubmitButton>Konto erstellen</SubmitButton>
        </form>

        <ParticipantIdps next={next || `/${event.slug}`} />

        <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
          Bereits ein Konto? <Link href={loginHref} className={linkClass}>Hier einloggen</Link>
        </p>
      </div>
    </main>
  )
}
