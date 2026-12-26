// app/reihe/[seriesSlug]/[terminSlug]/page.tsx
import { hasPinCookie } from '../../../lib/pin'
import { participantForForm, rsvpForForm } from '../../../lib/guest-form'
import { DATE_PENDING_TEXT } from '../../../lib/event-date'
import { Prisma } from '@prisma/client'
import { prisma } from '../../../lib/prisma'
import { participantForLink } from '../../../lib/edit-link'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import RsvpForm from '../../../[slug]/rsvp-form'
import PinForm from '../../../[slug]/pin-form'
import GuestRequiredGate from '../../../[slug]/guest-required-gate'
import InvitationGate from '../../../[slug]/invitation-gate'
import { householdForForm, invitationOf } from '../../../lib/invitation-store'
import PollResultBanner from '../../../ui/poll-result-banner'
import PhotoLinkBanner from '../../../ui/photo-link-banner'
import { lostFoundVisible, photoLinkVisible } from '../../../lib/photo-link'
import LostFoundBanner from '../../../ui/lost-found-banner'
import FeedbackBanner from '../../../ui/feedback-banner'
import { assemblyLinkVisible } from '../../../lib/assembly'
import AssemblyBanner from '../../../ui/assembly-banner'
import { feedbackLinkVisible } from '../../../lib/feedback-link'
import { bringSlotsForForm, claimedLabels } from '../../../lib/bring-list'
import { getCurrentGuestUser } from '../../../lib/guest-auth'
import { invitedGuestUser } from '../../../lib/guest-invites'
import { findAccountParticipant } from '../../../lib/account-participant'
import { guestPersons } from '../../../lib/guest-persons'
import { guestTicketing } from '../../../lib/guest-ticketing'
import { TOOL_LINKS } from '../../../lib/linked-tools-store'
import { isTimelineConfirmed, timelineLinkOf } from '../../../lib/timeline'
import { isWichtelnConfirmed, wichtelnLinkOf } from '../../../lib/wichteln'
import WichtelnBox from '../../../ui/wichteln-box'
import { maybeForForm } from '../../../lib/maybe'
import { deadlinePassed, formatDeadline } from '../../../lib/rsvp-deadline'
import EventHeader from '../../../ui/event-header'
import WishList from '../../../ui/wish-list'
import { wishesForGuest } from '../../../lib/wishlist-store'
import { reconfirmForGuest } from '../../../lib/reconfirm'
import { isConfirmedRsvp } from '../../../lib/linked-tools'
import ReconfirmBox from '../../../ui/reconfirm-box'
import SaveAnswerBox, { InvalidLinkNotice } from '../../../ui/save-answer-box'
import { savableByLink } from '../../../lib/save-answer'
import InfoPageBox from '../../../ui/info-page-box'
import { infoPageLinkOf } from '../../../lib/infopage'
import { tickerLinkOf } from '../../../lib/ticker'
import TickerBanner from '../../../ui/ticker-banner'
import { linkClass } from '../../../ui/kit'


type PublicRsvp = Prisma.RsvpGetPayload<{
  select: {
    id: true
    isAttending: true
    isMaybe: true
    isOnWaitlist: true
    persons: { select: { position: true, name: true, ageGroup: true, isAttending: true, isMaybe: true } }
    bringingItem: true
    declineReason: true
    createdAt: true
    participant: { select: { name: true } }
    bringClaims: { select: { slot: { select: { label: true, position: true } } } }
  }
}>

export default async function SeriesEventPage({
  params,
  searchParams
}: {
  params: Promise<{ seriesSlug: string; terminSlug: string }>,
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { seriesSlug, terminSlug } = await params
  const currentSearchParams = await searchParams

  const series = await prisma.eventSeries.findUnique({ where: { slug: seriesSlug } })
  if (!series) notFound()

  const event = await prisma.event.findFirst({ where: { slug: terminSlug, seriesId: series.id }, include: { toolLinks: TOOL_LINKS } })
  if (!event) notFound()

  // Zugangsprüfung über die reihenweite PIN (gilt für alle Termine der Reihe)
  let isAuthorized = true
  if (series.eventPin) {
    // Zu GENAU diesem Termin eingeladene Teilnehmendenkonten (app/lib/guest-invites.ts) brauchen keine PIN
    if (!(await hasPinCookie('series', series.id, series.eventPin)) && !(await invitedGuestUser(event))) {
      isAuthorized = false
    }
  }

  if (!isAuthorized) {
    return (
      <main className="min-h-screen bg-gray-50 dark:bg-gray-900">
        <PinForm seriesId={series.id} slug={series.slug} title={series.title} />
      </main>
    )
  }

  // Participant + dessen Antwort zu GENAU DIESEM Termin laden
  // Ein Link eines anderen Termins zählt wie keiner (app/lib/edit-link.ts) - dann gilt die Gast-Session bzw. das leere Formular
  const sentToken = typeof currentSearchParams?.token === 'string' ? currentSearchParams.token : null
  const linked = await participantForLink(sentToken, event)
  const token = linked ? linked.editToken : undefined
  let participant = null
  let existingRsvp = null

  if (linked) {
    participant = linked
    existingRsvp = await prisma.rsvp.findUnique({
      where: { eventId_participantId: { eventId: event.id, participantId: linked.id } }
    })
  } else {
    // Ohne Token: eingeloggten Gast (Nutzer-Konto, siehe #12) über die Session auflösen -
    // so kann ein eingeloggter Nutzer ohne Link direkt aus "Mein Konto" antworten.
    const guestUser = await getCurrentGuestUser()

    // "Nur registrierte Teilnehmer": ohne editToken MUSS eine eingeloggte Gast-Session
    // vorliegen, sonst wird statt des Formulars nur das Login/Registrieren-Gate gezeigt
    // (siehe performRsvpSubmission für die serverseitige Absicherung derselben Regel).
    if (series.requireGuestUser && !guestUser) {
      const nextPath = `/reihe/${series.slug}/${event.slug}`
      return (
        <main className="min-h-screen bg-gray-50 dark:bg-gray-900">
          <GuestRequiredGate
            title={series.title}
            loginHref={`/mein-konto/login?next=${encodeURIComponent(nextPath)}`}
            registerHref={`/reihe/${series.slug}/registrieren?next=${encodeURIComponent(nextPath)}`}
          />
        </main>
      )
    }

    if (guestUser) {
      const guestParticipant = await findAccountParticipant(guestUser, event)
      if (guestParticipant) {
        participant = guestParticipant
        existingRsvp = await prisma.rsvp.findUnique({
          where: { eventId_participantId: { eventId: event.id, participantId: guestParticipant.id } }
        })
      } else {
        // Erster Termin dieser Reihe für diesen Nutzer - Formular aus dem zentralen Profil vorausfüllen
        participant = {
          name: guestUser.name,
          email: guestUser.email,
          phone: guestUser.phone,
          dietaryOption: guestUser.dietaryOption,
          allergies: guestUser.allergies,
          isVerified: guestUser.isVerified,
          editToken: undefined
        }
      }
    }
  }

  // Einladungsmodus der Reihe (docs/KONZEPT-EINLADUNGEN.md, von EventSeries.inviteOnly auf den Termin gespiegelt):
  // nur mit dem Link einer Einladung, die diesen Termin einschließt - eine Gast-Session allein reicht nicht
  let household = null
  if (event.inviteOnly) {
    const invitation = token && participant && 'id' in participant ? await invitationOf(participant.id, event) : null
    if (!invitation) {
      return (
        <main className="min-h-screen bg-gray-50 dark:bg-gray-900">
          <InvitationGate title={series.title} />
        </main>
      )
    }
    household = { label: invitation.label, rows: await householdForForm(invitation, existingRsvp?.id ?? null), extraPersons: invitation.extraPersons }
  }

  // Reihenweite Profil-Felder (E-Mail/Handy/Essen/Allergien) mit den pro Termin
  // abgefragten Feldern (Alkohol/Begleitung/Mitbringsel) zu EINER Konfiguration mergen
  const perTerminConfig = event.formConfig ? JSON.parse(event.formConfig) : {}
  const mergedConfig = JSON.stringify({
    ...perTerminConfig,
    askEmail: series.askEmail,
    askPhone: series.askPhone,
    askDiet: series.askDiet,
    askAllergies: series.askAllergies,
  })

  // Antwort ohne Konto über ihren persönlichen Link: in "Mein Konto" speichern (app/lib/save-answer.ts)
  const path = `/reihe/${series.slug}/${event.slug}`
  const account = sentToken ? await getCurrentGuestUser() : null
  const savable = linked ? await savableByLink(linked.editToken, account) : null
  const invalidLink = !!sentToken && !linked && !(participant && 'id' in participant)

  // Rückbestätigung (app/lib/reconfirm.ts): nur mit persönlichem Participant (Link oder Konto) und Antwort zu diesem Termin
  const reconfirmBox = participant && 'id' in participant && existingRsvp
    ? reconfirmForGuest(event, existingRsvp, isConfirmedRsvp(existingRsvp, participant, series.requireVerification))
    : null
  const reconfirm = reconfirmBox && participant?.editToken ? { box: reconfirmBox, editToken: participant.editToken } : null

  const wishes = event.wishlist ? await wishesForGuest(event.id, participant && 'id' in participant ? participant.id : null) : []

  // Öffentliche Gästeliste - EXTREM WICHTIG: Nur ungefährliche Felder abfragen!
  let publicRsvps: PublicRsvp[] = []
  if (series.isGuestListVisible) {
    publicRsvps = await prisma.rsvp.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        isAttending: true,
        isMaybe: true,
        isOnWaitlist: true,
        persons: { select: { position: true, name: true, ageGroup: true, isAttending: true, isMaybe: true }, orderBy: { position: 'asc' } },
        bringingItem: true,
        declineReason: true,
        createdAt: true,
        participant: { select: { name: true } },
        bringClaims: { select: { slot: { select: { label: true, position: true } } } }
        // E-MAIL, HANDYNUMMER, ALLERGIEN SIND HIER ABSICHTLICH NICHT DABEI!
      },
      orderBy: { createdAt: 'asc' }
    })
  }

  return (
    <main className="min-h-screen bg-gray-50 dark:bg-gray-900 py-10">
      <div className="max-w-3xl mx-auto px-4 space-y-4">
        <Link href={`/reihe/${series.slug}${token ? `?token=${token}` : ''}`} className={`inline-block text-sm ${linkClass}`}>
          ← Alle Termine von {series.title}
        </Link>

        <EventHeader event={event} seriesTitle={series.title} />

        <PollResultBanner pollResult={event.pollResult} />

        {event.datePending && (
          <p className="mb-4 text-center text-sm bg-cyan-50 text-cyan-800 border border-cyan-200 rounded-lg py-2 px-4 dark:bg-cyan-950 dark:text-cyan-300 dark:border-cyan-800">
            📅 {DATE_PENDING_TEXT} - sobald es feststeht, übernimmt dieses Event den Termin. Wer zugesagt hat, wird dann benachrichtigt.
          </p>
        )}

        {event.pollUrl && (
          <a
            href={`/api/poll-link/${event.id}`}
            className="block text-center bg-cyan-50 text-cyan-800 border border-cyan-200 rounded-lg py-3 px-4 font-medium hover:bg-cyan-100 dark:bg-cyan-950 dark:text-cyan-300 dark:border-cyan-800 dark:hover:bg-cyan-900 transition"
          >
            {event.pollLabel || '🗳️ Zur Abstimmung'}
          </a>
        )}

        {photoLinkVisible(event, existingRsvp) && <PhotoLinkBanner url={event.photoUrl!} />}
        {lostFoundVisible(event, existingRsvp) && <LostFoundBanner url={event.lostFoundUrl!} />}
        {assemblyLinkVisible(event, existingRsvp, participant && 'isVerified' in participant ? { isVerified: !!participant.isVerified } : null, series.requireVerification) && <AssemblyBanner eventId={event.id} editToken={token} />}
        {feedbackLinkVisible(event, existingRsvp, participant && 'isVerified' in participant ? { isVerified: !!participant.isVerified } : null, series.requireVerification) && <FeedbackBanner eventId={event.id} editToken={token} />}

        {/* Live-Ticker: nur ein Link; mit Namen-Freigabe ein Hinweis darunter */}
        {tickerLinkOf(event) && <TickerBanner url={tickerLinkOf(event)!.url} names={event.trackPresence && event.tickerNames} />}

        {/* Infos für Gäste (Idee L38): Seite mit Gäste-Bereich in der Startseite, nur für Zusagen, die zählen */}
        {infoPageLinkOf(event) && existingRsvp && participant && 'id' in participant && isConfirmedRsvp(existingRsvp, participant, series.requireVerification) && (
          <InfoPageBox eventId={event.id} editToken={token} />
        )}
        {wichtelnLinkOf(event) && existingRsvp && participant && 'id' in participant && isWichtelnConfirmed(existingRsvp, participant, series.requireVerification) && (
          <WichtelnBox eventId={event.id} editToken={token} className="mt-4" />
        )}

        {/* Rückbestätigung (Idee L30): „Kommst du noch?“ mit Knöpfen, nur für die eigene feste Zusage */}
        {reconfirm && <ReconfirmBox eventId={event.id} editToken={reconfirm.editToken} {...reconfirm.box} className="" />}

        {savable && linked && <SaveAnswerBox answer={savable} editToken={linked.editToken} path={path} />}
        {invalidLink && <InvalidLinkNotice path={path} loggedIn={!!account} />}

        <RsvpForm
          bringSlots={await bringSlotsForForm(event.id, existingRsvp?.id ?? null)}
          eventId={event.id}
          formConfig={mergedConfig}
          participant={participantForForm(participant)}
          rsvp={rsvpForForm(existingRsvp)}
          {...await guestPersons(event, existingRsvp)}
          deadline={event.rsvpDeadline ? { label: formatDeadline(event.rsvpDeadline)!, passed: deadlinePassed(event) } : null}
          household={household}
          {...await guestTicketing(event, existingRsvp, !!participant?.isVerified, series.requireVerification)}
          seatingLabel={existingRsvp?.seatingLabel ?? null}
          wichteln={wichtelnLinkOf(event) ? (event.wichtelnDirectJoin ? 'direct' : 'invite') : false}
          maybe={maybeForForm({ ...event, series }, existingRsvp)}
          canOpenTimeline={!!timelineLinkOf(event) && !!existingRsvp && isTimelineConfirmed(existingRsvp, { isVerified: !!participant?.isVerified }, series.requireVerification)}
          isGuestListVisible={series.isGuestListVisible}
          isSeriesShared={true}
          usedUrlToken={!!token}
          vapidPublicKey={process.env.VAPID_PUBLIC_KEY || null}
        />

        {/* Wunschliste (docs/KONZEPT-WUNSCHLISTE.md): reservieren nur mit persönlichem Link nach Antwort bzw. mit Einladung */}
        {wishes.length > 0 && (
          <div className="mt-8">
            <WishList wishes={wishes} eventId={event.id} editToken={participant && 'id' in participant && (existingRsvp || household) ? participant.editToken ?? null : null} />
          </div>
        )}

        {series.isGuestListVisible && (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-sm border border-gray-100 dark:border-gray-700">
            <h3 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-100">Gästeliste</h3>

            {publicRsvps.length === 0 ? (
              <p className="text-gray-500 dark:text-gray-400 italic">Noch keine Rückmeldungen vorhanden.</p>
            ) : (
              <ul className="space-y-3">
                {publicRsvps.map((guest) => (
                  <li key={guest.id} className="flex flex-col sm:flex-row sm:items-center justify-between p-3 bg-gray-50 dark:bg-gray-700 rounded border border-gray-100 dark:border-gray-700">
                    <div>
                      <span className="font-bold text-gray-800 dark:text-gray-100">{guest.participant.name}</span>
                      {event.inviteOnly && guest.isAttending && (
                        <span className="text-gray-500 dark:text-gray-400 text-sm ml-1">({guest.persons.filter(p => p.isAttending).map(p => p.name).join(', ')})</span>
                      )}
                      {event.inviteOnly && guest.persons.some(p => p.isMaybe) && (
                        <span className="text-gray-500 dark:text-gray-400 text-sm ml-1">{guest.isAttending ? 'vielleicht auch' : ''} ({guest.persons.filter(p => p.isMaybe).map(p => p.name).join(', ')})</span>
                      )}
                      {!event.inviteOnly && guest.persons.length > 1 && guest.isAttending && (
                        <span className="text-gray-500 dark:text-gray-400 text-sm ml-1">(+ {guest.persons.slice(1).map(p => p.name || 'Begleitung').join(', ')})</span>
                      )}

                      {guest.isAttending && (guest.bringingItem || guest.bringClaims.length > 0) && (
                        <div className="text-sm text-blue-700 dark:text-blue-300 mt-1">
                          🍕 Bringt mit: {[...claimedLabels(guest), ...(guest.bringingItem ? [guest.bringingItem] : [])].join(', ')}
                        </div>
                      )}

                      {!guest.isAttending && !guest.isMaybe && guest.declineReason && (
                        <div className="text-sm text-gray-500 dark:text-gray-400 mt-1 italic">
                          &quot;{guest.declineReason}&quot;
                        </div>
                      )}
                    </div>

                    <div className="mt-2 sm:mt-0">
                      {guest.isAttending ? (
                        guest.isOnWaitlist ? (
                          <span className="bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200 text-xs px-2 py-1 rounded-full font-bold">Warteliste</span>
                        ) : (
                          <span className="bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 text-xs px-2 py-1 rounded-full font-bold">Dabei</span>
                        )
                      ) : guest.isMaybe ? (
                        <span className="bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 text-xs px-2 py-1 rounded-full font-bold">Vielleicht</span>
                      ) : (
                        <span className="bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 text-xs px-2 py-1 rounded-full font-bold">Abgesagt</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
