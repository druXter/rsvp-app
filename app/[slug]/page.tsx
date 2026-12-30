import { DATE_PENDING_TEXT } from '../lib/event-date'
import { hasPinCookie } from '../lib/pin'
import { participantForForm, rsvpForForm } from '../lib/guest-form'
import { prisma } from '../lib/prisma'
import { participantForLink } from '../lib/edit-link'
import { notFound, redirect } from 'next/navigation'
import RsvpForm from './rsvp-form'
import PinForm from './pin-form'
import GuestRequiredGate from './guest-required-gate'
import InvitationGate from './invitation-gate'
import { householdForForm, invitationOf } from '../lib/invitation-store'
import PollResultBanner from '../ui/poll-result-banner'
import PhotoLinkBanner from '../ui/photo-link-banner'
import { lostFoundVisible, photoLinkVisible } from '../lib/photo-link'
import LostFoundBanner from '../ui/lost-found-banner'
import FeedbackBanner from '../ui/feedback-banner'
import { assemblyLinkVisible } from '../lib/assembly'
import AssemblyBanner from '../ui/assembly-banner'
import { feedbackLinkVisible } from '../lib/feedback-link'
import { bringSlotsForForm } from '../lib/bring-list'
import { getCurrentGuestUser } from '../lib/guest-auth'
import { invitedGuestUser } from '../lib/guest-invites'
import { findAccountParticipant } from '../lib/account-participant'
import { guestPersons } from '../lib/guest-persons'
import { guestTicketing } from '../lib/guest-ticketing'
import { TOOL_LINKS } from '../lib/linked-tools-store'
import { isTimelineConfirmed, timelineLinkOf } from '../lib/timeline'
import { isWichtelnConfirmed, wichtelnLinkOf } from '../lib/wichteln'
import WichtelnBox from '../ui/wichteln-box'
import { maybeForForm } from '../lib/maybe'
import { deadlinePassed, formatDeadline } from '../lib/rsvp-deadline'
import EventHeader from '../ui/event-header'
import WishList from '../ui/wish-list'
import GuestList from '../ui/guest-list'
import { publicGuests } from '../lib/guest-list'
import { wishesForGuest } from '../lib/wishlist-store'
import { reconfirmForGuest } from '../lib/reconfirm'
import { isConfirmedRsvp } from '../lib/linked-tools'
import ReconfirmBox from '../ui/reconfirm-box'
import SaveAnswerBox, { InvalidLinkNotice } from '../ui/save-answer-box'
import { savableByLink } from '../lib/save-answer'
import InfoPageBox from '../ui/info-page-box'
import { infoPageLinkOf } from '../lib/infopage'
import { tickerLinkOf } from '../lib/ticker'
import TickerBanner from '../ui/ticker-banner'


export default async function EventPage({
  params,
  searchParams
}: {
  params: Promise<{ slug: string }>,
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  // FIX: In Next.js 15+ müssen params und searchParams asynchron aufgelöst werden!
  const { slug } = await params;
  const currentSearchParams = await searchParams;

  const event = await prisma.event.findUnique({
    where: { slug: slug },
    include: { series: true, toolLinks: TOOL_LINKS }
  })

  if (!event) notFound()

  // Termine einer Reihe werden ausschließlich über die Reihen-Route bedient,
  // damit reihenweite PIN/Gästeliste/Profil-Einstellungen konsistent greifen.
  if (event.series) {
    const token = typeof currentSearchParams?.token === 'string' ? `?token=${currentSearchParams.token}` : ''
    redirect(`/reihe/${event.series.slug}/${event.slug}${token}`)
  }

  // 1. Zugangsprüfung (Issue #9)
  let isAuthorized = true;
  if (event.eventPin) {

    // Eingeladene Teilnehmendenkonten (app/lib/guest-invites.ts) brauchen keine PIN
    if (!(await hasPinCookie('event', event.id, event.eventPin)) && !(await invitedGuestUser(event))) {
      isAuthorized = false;
    }
  }

  // Wenn nicht berechtigt, zeige nur das PIN-Formular
  if (!isAuthorized) {
    return (
      <main className="min-h-screen bg-gray-50 dark:bg-gray-900">
        <PinForm eventId={event.id} slug={event.slug} title={event.title} />
      </main>
    )
  }

  // 2. Token aus der URL auslesen und bestehenden Participant + dessen Antwort zu diesem Termin laden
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
  } else if (!event.inviteOnly) {
    // Wer angemeldet ist, antwortet immer mit seinem Konto (performRsvpSubmission) - im Einladungsmodus zählt nur der
    // persönliche Link. "Nur registrierte Teilnehmer": ohne editToken MUSS eine eingeloggte Gast-Session vorliegen,
    // sonst wird statt des Formulars nur das Login/Registrieren-Gate gezeigt (serverseitig ebenso abgesichert).
    const guestUser = await getCurrentGuestUser()
    if (!guestUser && event.requireGuestUser) {
      const nextPath = `/${event.slug}`
      return (
        <main className="min-h-screen bg-gray-50 dark:bg-gray-900">
          <GuestRequiredGate
            title={event.title}
            loginHref={`/mein-konto/login?next=${encodeURIComponent(nextPath)}`}
            registerHref={`/${event.slug}/registrieren?next=${encodeURIComponent(nextPath)}`}
          />
        </main>
      )
    }

    // Nicht angemeldet (ohne Konto-Pflicht): anonymes Formular wie bisher
    const guestParticipant = guestUser ? await findAccountParticipant(guestUser, event) : null
    if (guestParticipant) {
      participant = guestParticipant
      existingRsvp = await prisma.rsvp.findUnique({
        where: { eventId_participantId: { eventId: event.id, participantId: guestParticipant.id } }
      })
    } else if (guestUser) {
      // Erste Antwort dieses Kontos zu diesem Event - Formular aus dem zentralen Profil vorausfüllen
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

  // Einladungsmodus (docs/KONZEPT-EINLADUNGEN.md): nur mit dem Link einer Einladung zu diesem Termin
  let household = null
  if (event.inviteOnly) {
    const invitation = token && participant && 'id' in participant ? await invitationOf(participant.id, event) : null
    if (!invitation) {
      return (
        <main className="min-h-screen bg-gray-50 dark:bg-gray-900">
          <InvitationGate title={event.title} />
        </main>
      )
    }
    household = { label: invitation.label, rows: await householdForForm(invitation, existingRsvp?.id ?? null), extraPersons: invitation.extraPersons }
  }

  // Antwort ohne Konto über ihren persönlichen Link: in "Mein Konto" speichern (app/lib/save-answer.ts)
  const path = `/${event.slug}`
  const account = sentToken ? await getCurrentGuestUser() : null
  const savable = linked ? await savableByLink(linked.editToken, account) : null
  const invalidLink = !!sentToken && !linked && !(participant && 'id' in participant)

  // Rückbestätigung (app/lib/reconfirm.ts): nur mit persönlichem Participant (Link oder Konto) und Antwort zu diesem Termin
  const reconfirmBox = participant && 'id' in participant && existingRsvp
    ? reconfirmForGuest(event, existingRsvp, isConfirmedRsvp(existingRsvp, participant, event.requireVerification))
    : null
  const reconfirm = reconfirmBox && participant?.editToken ? { box: reconfirmBox, editToken: participant.editToken } : null

  const wishes = event.wishlist ? await wishesForGuest(event.id, participant && 'id' in participant ? participant.id : null) : []

  const guests = event.isGuestListVisible ? await publicGuests(event) : null

  return (
    <main className="min-h-screen bg-gray-50 dark:bg-gray-900 py-10">
      <div className="max-w-3xl mx-auto px-4">

        <EventHeader event={event} />

        <PollResultBanner pollResult={event.pollResult} />

        {event.datePending && (
          <p className="mb-4 text-center text-sm bg-cyan-50 text-cyan-800 border border-cyan-200 rounded-lg py-2 px-4 dark:bg-cyan-950 dark:text-cyan-300 dark:border-cyan-800">
            📅 {DATE_PENDING_TEXT} - sobald es feststeht, übernimmt dieses Event den Termin. Wer zugesagt hat, wird dann benachrichtigt.
          </p>
        )}

        {event.pollUrl && (
          <a
            href={`/api/poll-link/${event.id}`}
            className="block mb-4 text-center bg-cyan-50 text-cyan-800 border border-cyan-200 rounded-lg py-3 px-4 font-medium hover:bg-cyan-100 dark:bg-cyan-950 dark:text-cyan-300 dark:border-cyan-800 dark:hover:bg-cyan-900 transition"
          >
            {event.pollLabel || '🗳️ Zur Abstimmung'}
          </a>
        )}

        {photoLinkVisible(event, existingRsvp) && <PhotoLinkBanner url={event.photoUrl!} className="mb-4" />}
        {lostFoundVisible(event, existingRsvp) && <LostFoundBanner url={event.lostFoundUrl!} className="mb-4" />}
        {assemblyLinkVisible(event, existingRsvp, participant && 'isVerified' in participant ? { isVerified: !!participant.isVerified } : null, event.requireVerification) && <AssemblyBanner eventId={event.id} editToken={token} className="mb-4" />}
        {feedbackLinkVisible(event, existingRsvp, participant && 'isVerified' in participant ? { isVerified: !!participant.isVerified } : null, event.requireVerification) && <FeedbackBanner eventId={event.id} editToken={token} className="mb-4" />}

        {/* Live-Ticker: nur ein Link; mit Namen-Freigabe ein Hinweis darunter */}
        {tickerLinkOf(event) && <TickerBanner url={tickerLinkOf(event)!.url} names={event.trackPresence && event.tickerNames} className="mb-4" />}

        {/* Infos für Gäste (Idee L38): Seite mit Gäste-Bereich in der Startseite, nur für Zusagen, die zählen */}
        {infoPageLinkOf(event) && existingRsvp && participant && 'id' in participant && isConfirmedRsvp(existingRsvp, participant, event.requireVerification) && (
          <InfoPageBox eventId={event.id} editToken={token} className="mb-4" />
        )}

        {/* Zum Wichteln (Idee Q14): eigene Seite beim verknüpften Wichteln, nur für Zusagen, die dort zählen */}
        {wichtelnLinkOf(event) && existingRsvp && participant && 'id' in participant && isWichtelnConfirmed(existingRsvp, participant, event.requireVerification) && (
          <WichtelnBox eventId={event.id} editToken={token} className="mb-4" />
        )}

        {/* Rückbestätigung (Idee L30): „Kommst du noch?“ mit Knöpfen, nur für die eigene feste Zusage */}
        {reconfirm && <ReconfirmBox eventId={event.id} editToken={reconfirm.editToken} {...reconfirm.box} />}

        {savable && linked && <SaveAnswerBox answer={savable} editToken={linked.editToken} path={path} className="mb-4" />}
        {invalidLink && <InvalidLinkNotice path={path} loggedIn={!!account} className="mb-4" />}

        {/* Das eigentliche Formular */}
        <RsvpForm
          bringSlots={await bringSlotsForForm(event.id, existingRsvp?.id ?? null)}
          {...await guestPersons(event, existingRsvp)}
          deadline={event.rsvpDeadline ? { label: formatDeadline(event.rsvpDeadline)!, passed: deadlinePassed(event) } : null}
          household={household}
          {...await guestTicketing(event, existingRsvp, !!participant?.isVerified, event.requireVerification)}
          seatingLabel={existingRsvp?.seatingLabel ?? null}
          wichteln={wichtelnLinkOf(event) ? (event.wichtelnDirectJoin ? 'direct' : 'invite') : false}
          maybe={maybeForForm(event, existingRsvp)}
          canOpenTimeline={!!timelineLinkOf(event) && !!existingRsvp && isTimelineConfirmed(existingRsvp, { isVerified: !!participant?.isVerified }, event.requireVerification)}
          eventId={event.id}
          formConfig={event.formConfig}
          participant={participantForForm(participant)}
          rsvp={rsvpForForm(existingRsvp)}
          isGuestListVisible={event.isGuestListVisible}
          usedUrlToken={!!token}
          vapidPublicKey={process.env.VAPID_PUBLIC_KEY || null}
        />

        {/* Wunschliste (docs/KONZEPT-WUNSCHLISTE.md): reservieren nur mit persönlichem Link nach Antwort bzw. mit Einladung */}
        {wishes.length > 0 && (
          <div className="mt-8">
            <WishList wishes={wishes} eventId={event.id} editToken={participant && 'id' in participant && (existingRsvp || household) ? participant.editToken ?? null : null} />
          </div>
        )}

        {guests && <GuestList guests={guests} className="mt-12" />}

      </div>
    </main>
  )
}
