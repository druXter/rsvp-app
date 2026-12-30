// app/[slug]/rsvp-form.tsx
'use client'

import { ProofOfWork, SubmitButton, inputClass } from '../ui/kit'
import { useState } from 'react'
import Link from 'next/link'
import type { ParticipantForForm, RsvpForForm } from '../lib/guest-form'
import { submitRsvp } from '../actions'
import DeleteMyDataButton from './delete-my-data-button'
import PushSubscribeToggle from './push-subscribe-toggle'
import SeatingBox from '../ui/seating-box'
import TimelineBox from '../ui/timeline-box'
import type { BringSlotForForm } from '../lib/bring-list'
import type { TicketCategoryForForm } from '../lib/tickets'
import { formatEuro } from '../lib/payment-state'
import type { PaymentInfo } from '../lib/payment'
import PaymentBox from '../ui/payment-box'
import CompanionFields from '../ui/companion-fields'
import { guestListNotice, REASON_NOTICE } from '../lib/guest-list-notice'
import type { CompanionInput } from '../lib/persons'
import type { MenuCourseForForm, MenuSelection } from '../lib/menu'
import MenuSelects from '../ui/menu-selects'
import HouseholdFields, { type HouseholdFormRow } from '../ui/household-fields'
import { formatMaybeTime, type MaybeForForm } from '../lib/maybe'

export default function RsvpForm({
  eventId,
  formConfig,
  participant,
  rsvp,
  isEmbed = false,
  isGuestListVisible = false,
  isSeriesShared = false,
  usedUrlToken = true,
  vapidPublicKey = null,
  canChooseSeat = false,
  seatingLabel = null,
  canOpenTimeline = false,
  bringSlots = [],
  ticketCategories = [],
  payment = null,
  seatAfterPayment = false,
  maxCompanions = 0,
  companions = [],
  menu = [],
  ownMenu = {},
  household = null,
  deadline = null,
  wichteln = false,
  maybe = null
}: {
  eventId: string;
  formConfig: string | null;
  // Nur die Felder aus app/lib/guest-form.ts (participantForForm/rsvpForForm) - Props einer Client-Komponente stehen
  // vollständig im Quelltext der Seite. Für den ersten, noch-Rsvp-losen Termin eines eingeloggten Gasts kommen sie aus
  // dem zentralen GuestUser-Profil (ohne editToken).
  participant?: ParticipantForForm | null;
  rsvp?: RsvpForForm | null;
  isEmbed?: boolean;
  isGuestListVisible?: boolean;
  isSeriesShared?: boolean;
  usedUrlToken?: boolean;
  vapidPublicKey?: string | null;
  // "Sitzplatz wählen" (Seating) für die bestehende Antwort - serverseitig berechnet: Termin mit
  // gültigem Sitzplatz-Link UND eine Zusage, die dort zählt (siehe isSeatingConfirmed).
  canChooseSeat?: boolean;
  seatingLabel?: string | null;
  // "Zeitplan" (Zeitplan-Tool) - wie canChooseSeat: Termin mit gültigem Zeitplan-Link UND eine
  // Zusage, die zählt (siehe isConfirmedRsvp in app/lib/linked-tools.ts).
  canOpenTimeline?: boolean;
  // Mitbringliste (app/lib/bring-list.ts): Einträge mit belegt/gesamt und ob diese Antwort einen Platz hält.
  bringSlots?: BringSlotForForm[];
  // Ticketkategorien (app/lib/tickets.ts): Preis, belegt und ob voll (die eigene Antwort zählt nicht mit).
  ticketCategories?: TicketCategoryForForm[];
  // Zahlungsdaten der bestehenden Antwort (app/lib/payment.ts, paymentInfoOf) - null, wenn nichts zu zahlen ist.
  payment?: PaymentInfo | null;
  // Sitzplatzwahl erst nach Zahlung (Event.seatingRequiresPayment): Hinweis statt "Sitzplatz wählen".
  seatAfterPayment?: boolean;
  // Begleitungen (app/lib/guest-persons.ts): wie viele möglich sind (0 = keine) und die bisherigen der Antwort.
  maxCompanions?: number;
  companions?: CompanionInput[];
  // Menü (app/lib/menu.ts): Gänge des Termins und die bisherige eigene Wahl.
  menu?: MenuCourseForForm[];
  ownMenu?: MenuSelection;
  // Einladungsmodus (app/lib/invitation-store.ts): Bezeichnung, Personen mit bisheriger Antwort, Zusatzpersonen.
  // Ersetzt Name, "Bist du dabei?", Essen/Allergien/Menü der anmeldenden Person und Begleitungen.
  household?: { label: string; rows: HouseholdFormRow[]; extraPersons: number } | null;
  // Antwortfrist (app/lib/rsvp-deadline.ts): Datum als Text und ob sie abgelaufen ist (dann nur noch lesen).
  deadline?: { label: string; passed: boolean } | null;
  // Termin mit verknüpftem Wichteln (app/lib/wichteln.ts): Häkchen „Beim Wichteln mitmachen“. 'invite': Standard an,
  // Wichteln lädt per Mail ein. 'direct' (Event.wichtelnDirectJoin): startet leer, angehakt ist man direkt dabei.
  wichteln?: false | 'invite' | 'direct';
  // „Vielleicht“ (app/lib/maybe.ts): null = gerade nicht wählbar (aus, oder zu kurz vor dem Stichtag)
  maybe?: MaybeForForm | null;
}) {
  // Ein bestehendes „Vielleicht“, das nicht mehr wählbar ist, startet ohne Auswahl: Zu- oder Absage ist jetzt fällig
  const [isAttending, setIsAttending] = useState<boolean | null>(rsvp ? (rsvp.isMaybe && !maybe ? null : rsvp.isAttending) : null)
  const [isMaybe, setIsMaybe] = useState<boolean>(!!rsvp?.isMaybe && !!maybe)
  // Einladungsmodus: steht mindestens eine Person auf „vielleicht“?
  const [householdMaybe, setHouseholdMaybe] = useState<boolean>(!!maybe && !!household?.rows.some(r => r.answered && r.isMaybe))
  const [maybeResult, setMaybeResult] = useState<{ remindAt: string | null; verify: boolean }>({ remindAt: null, verify: false })
  const isHousehold = !!household
  const maybeShown = isHousehold ? householdMaybe : isMaybe
  const [submittedToken, setSubmittedToken] = useState<string | null>(null)

  const [showVerifyScreen, setShowVerifyScreen] = useState<boolean>(false)

  const [isOnWaitlist, setIsOnWaitlist] = useState<boolean>(rsvp ? rsvp.isOnWaitlist : false)
  const [qrCode, setQrCode] = useState<string | null>(null)
  const [seatAfterSubmit, setSeatAfterSubmit] = useState<boolean>(false)
  const [timelineAfterSubmit, setTimelineAfterSubmit] = useState<boolean>(false)
  const [paymentAfterSubmit, setPaymentAfterSubmit] = useState<PaymentInfo | null>(null)
  const [seatAfterPaymentSubmit, setSeatAfterPaymentSubmit] = useState<boolean>(false)
  const [saveToAccount, setSaveToAccount] = useState<'login' | 'save' | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  // Nach der Zahlung kann nur noch die Verwaltung die Kategorie ändern (performRsvpSubmission prüft das auch)
  // Helfer-Zusage aus Schichten: Zusage und Kategorie folgen den Schichten (app/lib/shift-helpers-store.ts)
  const shiftManaged = !!rsvp?.shiftHelperId && rsvp.isAttending
  const categoryLocked = (!!rsvp?.paidAt && !!rsvp.ticketCategoryId) || shiftManaged

  const config = formConfig
    ? JSON.parse(formConfig)
    : { askEmail: false, askPhone: false, askDiet: true, askAlcohol: true, askBringingItem: false, askAllergies: false }

  const customQuestions: string[] = config.customQuestions || []
  const existingCustomAnswers: string[] = rsvp?.customAnswers ? JSON.parse(rsvp.customAnswers) : []

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const result = await submitRsvp(formData)
    if ('error' in result) {
      setFormError(result.error)
      return
    }
    setFormError(null)
    setSubmittedToken(result.editToken)

    // Auslesen, ob der gelbe Screen gezeigt werden soll
    if (result.needsVerification) {
      setShowVerifyScreen(true)
    }
    // Setze den Wartelisten-Status
    if (result.isOnWaitlist !== undefined) {
      setIsOnWaitlist(result.isOnWaitlist)
    }
    if (result.qrCode) {
      setQrCode(result.qrCode)
    }
    setSeatAfterSubmit(result.canChooseSeat)
    setTimelineAfterSubmit(result.canOpenTimeline)
    setPaymentAfterSubmit(result.payment)
    setSeatAfterPaymentSubmit(result.seatAfterPayment)
    setSaveToAccount(result.saveToAccount)
    setMaybeResult({ remindAt: result.maybeRemindAt, verify: result.needsVerification })
  }

  if (submittedToken) {
    const personalLink = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}?token=${submittedToken}` : ''

    // „Vielleicht“: Erinnerung, ggf. erst nach Bestätigung der Adresse (auch ein Haushalt, aus dem niemand fest kommt)
    if (isMaybe || (householdMaybe && isAttending !== true)) {
      return (
        <div className={`flex flex-col items-center ${isEmbed ? 'py-6 text-blue-900 dark:text-blue-200' : 'p-6 bg-blue-50 text-blue-900 rounded-lg shadow dark:bg-blue-950 dark:text-blue-200'}`} data-testid="maybe-success">
          <h3 className="text-xl font-bold mb-2 text-center">Notiert: vielleicht 🤔</h3>
          <MaybeNote remindAt={maybeResult.remindAt} verify={maybeResult.verify} cutoff={maybe?.cutoff ?? null} />
          <div className="w-full text-left mt-4">
            <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">Dein persönlicher Link (zum Zu- oder Absagen):</p>
            <input type="text" readOnly value={personalLink} className="w-full bg-white border border-blue-200 rounded p-2 text-sm text-gray-700 outline-none cursor-pointer dark:bg-gray-800 dark:border-blue-800 dark:text-gray-300" onClick={(e) => e.currentTarget.select()} />
          </div>
          <div className="mt-4 flex flex-wrap gap-2 justify-center">
            <PushSubscribeToggle editToken={submittedToken} vapidPublicKey={vapidPublicKey} />
            <DeleteMyDataButton editToken={submittedToken} eventId={eventId} isSeriesShared={isSeriesShared} />
          </div>
          <SaveToAccountLink state={saveToAccount} editToken={submittedToken} />
        </div>
      )
    }

    // Spezieller Screen für Absagen
    if (isAttending === false) {
      return (
        <div className={`flex flex-col items-center ${isEmbed ? 'py-6 text-red-800 dark:text-red-300' : 'p-6 bg-red-50 text-red-800 rounded-lg shadow dark:bg-red-950 dark:text-red-300'}`}>
          <h3 className="text-xl font-bold mb-2 text-center">Schade, dass du nicht dabei bist!</h3>
          <p className="mb-6 text-center">Deine Absage wurde erfolgreich gespeichert.</p>
          <div className="w-full text-left">
            <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">Dein persönlicher Link (falls du es dir anders überlegst):</p>
            <input
              type="text"
              readOnly
              value={personalLink}
              className="w-full bg-white border border-red-200 rounded p-2 text-sm text-gray-700 outline-none cursor-pointer dark:bg-gray-800 dark:border-red-800 dark:text-gray-300"
              onClick={(e) => e.currentTarget.select()}
            />
          </div>
          <div className="mt-4">
            <DeleteMyDataButton editToken={submittedToken} eventId={eventId} isSeriesShared={isSeriesShared} />
          </div>
          <SaveToAccountLink state={saveToAccount} editToken={submittedToken} />
        </div>
      )
    }

    // Im Einladungsmodus gibt es keine Verifizierungs-Pflicht - eine Bestätigung dort gilt nur dem „Vielleicht“ einzelner
    // Personen (Hinweis auf dem normalen Screen)
    if (showVerifyScreen && !isHousehold) {
      return (
        <div className={`flex flex-col items-center ${isEmbed ? 'py-6 text-yellow-800 dark:text-yellow-300' : 'p-6 bg-yellow-50 text-yellow-800 rounded-lg shadow dark:bg-yellow-950 dark:text-yellow-300'}`}>
          <h3 className="text-xl font-bold mb-2 text-center">Fast geschafft! ✉️</h3>
          <p className="mb-6 text-center">Wir haben dir gerade eine E-Mail mit einem Bestätigungslink gesendet.</p>
          <p className="text-sm text-yellow-700 text-center font-medium bg-yellow-100 p-4 rounded w-full dark:bg-yellow-900 dark:text-yellow-200">
            Bitte klicke auf den Link in der E-Mail, um deine Anmeldung verbindlich abzuschließen. Erst danach erhältst du deinen Kalendereintrag!
          </p>
          <div className="mt-4">
            <DeleteMyDataButton editToken={submittedToken} eventId={eventId} isSeriesShared={isSeriesShared} />
          </div>
          <SaveToAccountLink state={saveToAccount} editToken={submittedToken} />
        </div>
      )
    }

    // Wenn Warteliste aktiv ist
    if (isOnWaitlist) {
      return (
        <div className={`flex flex-col items-center ${isEmbed ? 'py-6 text-orange-800 dark:text-orange-300' : 'p-6 bg-orange-50 text-orange-800 rounded-lg shadow dark:bg-orange-950 dark:text-orange-300'}`}>
          <h3 className="text-xl font-bold mb-2 text-center">Du stehst auf der Warteliste! ⏳</h3>
          <p className="mb-6 text-center">Das Event ist leider aktuell ausgebucht. Wir haben deine Anmeldung aber notiert.</p>
          {maybeResult.remindAt && <MaybeNote remindAt={maybeResult.remindAt} verify={maybeResult.verify} cutoff={maybe?.cutoff ?? null} household />}
          <p className="text-sm bg-orange-100 p-4 rounded w-full mb-6 dark:bg-orange-900">
            Sobald jemand abspringt und ein Platz für dich frei wird, rückt dein Platz automatisch nach und wir benachrichtigen dich sofort per E-Mail!
          </p>
          <div className="w-full text-left">
            <p className="text-xs text-gray-600 dark:text-gray-400 mb-1">Dein persönlicher Link (z.B. für Absagen):</p>
            <input type="text" readOnly value={personalLink} className="w-full bg-white border border-orange-200 rounded p-2 text-sm text-gray-700 outline-none dark:bg-gray-800 dark:border-orange-800 dark:text-gray-300" onClick={(e) => e.currentTarget.select()} />
          </div>
          <div className="mt-4 flex flex-wrap gap-2 justify-center">
            <PushSubscribeToggle editToken={submittedToken} vapidPublicKey={vapidPublicKey} />
            <DeleteMyDataButton editToken={submittedToken} eventId={eventId} isSeriesShared={isSeriesShared} />
          </div>
          <SaveToAccountLink state={saveToAccount} editToken={submittedToken} />
        </div>
      )
    }

    // Der normale "Alles erfolgreich"-Screen
    return (
      <div className={`flex flex-col items-center ${isEmbed ? 'py-6 text-green-800 dark:text-green-300' : 'p-6 bg-green-50 text-green-800 rounded-lg shadow dark:bg-green-950 dark:text-green-300'}`}>
        <h3 className="text-xl font-bold mb-2 text-center">Danke für deine Anmeldung! 🎉</h3>
        <p className="mb-6 text-center">Deine Rückmeldung wurde erfolgreich gespeichert.</p>
        {maybeResult.remindAt && <MaybeNote remindAt={maybeResult.remindAt} verify={maybeResult.verify} cutoff={maybe?.cutoff ?? null} household />}

        <div className={`w-full mb-6 ${isEmbed ? 'p-4 border border-green-200 rounded dark:border-green-800' : 'bg-white p-4 rounded border border-green-200 dark:bg-gray-800 dark:border-green-800'}`}>
          <p className="text-sm font-bold mb-2 text-green-900 dark:text-green-300">🔗 Dein persönlicher Bearbeitungs-Link:</p>
          <p className="text-xs text-gray-600 dark:text-gray-400 mb-2">Speichere diesen Link, falls du deine Antwort später noch einmal ändern möchtest.</p>
          <input
            type="text"
            readOnly
            value={personalLink}
            className="w-full bg-gray-50 border border-gray-200 rounded p-2 text-sm text-gray-700 outline-none cursor-pointer dark:bg-gray-700 dark:border-gray-600 dark:text-gray-300"
            onClick={(e) => e.currentTarget.select()}
            title="Link zum Kopieren anklicken"
          />
        </div>

        {isAttending && (
          <a
            href={`/api/ical/${eventId}?token=${submittedToken}`}
            className="inline-block bg-green-700 text-white font-bold py-2 px-6 rounded hover:bg-green-800 transition mt-2"
          >
            📅 Zum Kalender hinzufügen
          </a>
        )}

        {paymentAfterSubmit && <PaymentBox payment={paymentAfterSubmit} />}
        {seatAfterPaymentSubmit && <SeatAfterPaymentHint />}
        {seatAfterSubmit && <SeatingBox eventId={eventId} editToken={submittedToken} seatingLabel={seatingLabel} />}
        {timelineAfterSubmit && <TimelineBox eventId={eventId} editToken={submittedToken} />}

        {qrCode && (
          <div className={`w-full mt-6 flex flex-col items-center ${isEmbed ? 'p-4 border border-green-200 rounded dark:border-green-800' : 'bg-white p-4 rounded border border-green-200 dark:bg-gray-800 dark:border-green-800'}`}>
            <p className="text-sm font-bold mb-2 text-green-900 dark:text-green-300">🎫 Dein persönlicher Einlass-QR-Code:</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrCode} alt="Einlass-QR-Code" className="w-48 h-48" />
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-2 text-center">Bitte am Einlass bereithalten (auch per E-Mail an dich verschickt).</p>
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-2 justify-center">
          <PushSubscribeToggle editToken={submittedToken} vapidPublicKey={vapidPublicKey} />
          <DeleteMyDataButton editToken={submittedToken} eventId={eventId} isSeriesShared={isSeriesShared} />
        </div>
        <SaveToAccountLink state={saveToAccount} editToken={submittedToken} />
      </div>
    )
  }

  return (
    // Die Box-Optik sitzt bewusst auf einem umschließenden <div>, nicht auf dem <form> selbst:
    // der Lösch-Block unten bringt mit DeleteMyDataButton ein eigenes <form> mit, und
    // verschachtelte Formulare sind ungültiges HTML - der Browser wirft das innere Tag beim
    // Parsen weg, was zu einem Hydration-Mismatch führt und den Lösch-Button vor der
    // Hydration das RSVP-Formular absenden lässt. Im Embed-Modus entfällt die Box-Optik.
    <div className={`space-y-6 text-gray-900 dark:text-gray-100 ${isEmbed ? '' : 'bg-white p-6 rounded-xl border border-gray-200 shadow-sm dark:bg-gray-800 dark:border-gray-700'}`}>
    {/* Ohne ?token= kam der Participant über die Gast-Session - die Route löst ihn dann ebenfalls darüber auf */}
    {payment && <PaymentBox payment={payment} />}
    {seatAfterPayment && <SeatAfterPaymentHint />}
    {canChooseSeat && <SeatingBox eventId={eventId} editToken={usedUrlToken ? participant?.editToken : null} seatingLabel={seatingLabel} />}
    {canOpenTimeline && <TimelineBox eventId={eventId} editToken={usedUrlToken ? participant?.editToken : null} />}
    {deadline && (
      deadline.passed ? (
        <p role="status" className="text-sm bg-gray-100 text-gray-800 p-3 rounded border border-gray-300 dark:bg-gray-700 dark:text-gray-200 dark:border-gray-600" data-testid="deadline">
          ⏰ Die Antwortfrist ist am {deadline.label} abgelaufen. {rsvp ? 'Deine Antwort kannst du nicht mehr ändern' : 'Antworten sind nicht mehr möglich'} - bitte wende dich direkt an die Veranstaltung.
        </p>
      ) : (
        <p className="text-sm text-gray-600 dark:text-gray-400" data-testid="deadline">⏰ Bitte antworte bis {deadline.label}.</p>
      )
    )}
    <form onSubmit={handleSubmit} className="space-y-6">
      <fieldset disabled={!!deadline?.passed} className="space-y-6 min-w-0">
      <input type="hidden" name="eventId" value={eventId} />
      {/* Nur mitschicken, wenn der Participant wirklich über einen ?token= aus der URL
          aufgelöst wurde (anonymer Bearbeitungs-Link) - sonst würde submitRsvp die
          Reihen-Gast-Session (siehe #12) fälschlich ignorieren, obwohl der Nutzer gerade
          eingeloggt ist und seine Identität schon über die Session sicher feststeht
          (ein Participant, der über die Session gefunden wurde, hat trotzdem bereits
          einen echten editToken - z.B. fürs Löschen -, der aber hier nicht das Signal
          "anonymer Link" auslösen darf). */}
      {participant?.editToken && usedUrlToken && <input type="hidden" name="editToken" value={participant.editToken} />}

      {isGuestListVisible && (
        <p className="text-xs bg-blue-50 text-blue-800 p-3 rounded border border-blue-100 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-800">
          ℹ️ {guestListNotice(maxCompanions)}
        </p>
      )}

      {household ? (
        <>
          <p className="text-lg font-semibold">💌 Einladung für {household.label}</p>
          <input type="hidden" name="name" value={household.label} />
          <input type="hidden" name="isAttending" value={isAttending ? 'true' : 'false'} />
          <HouseholdFields
            rows={household.rows} extraPersons={household.extraPersons} askDiet={!!config.askDiet} askAllergies={!!config.askAllergies} askAlcohol={!!config.askAlcohol} menu={menu}
            onAttendingChange={setIsAttending} allowMaybe={!!maybe} onMaybeChange={setHouseholdMaybe}
          />
        </>
      ) : (
      <>
      <div>
        <label htmlFor="name" className="block text-sm font-medium mb-1">Dein Name</label>
        <input id="name" type="text" name="name" defaultValue={participant?.name} required className={inputClass} placeholder="Max Mustermann" />
      </div>

      {shiftManaged ? (
        <>
          <input type="hidden" name="isAttending" value="true" />
          <p className="text-sm bg-green-50 text-green-800 p-3 rounded border border-green-200 dark:bg-green-950/50 dark:text-green-300 dark:border-green-800" data-testid="shift-managed">
            🙌 Du bist als Helfer*in dabei ({rsvp?.shiftCount === 1 ? '1 Schicht' : `${rsvp?.shiftCount ?? 0} Schichten`}). Zusage und Ticket folgen deinen
            Schichten – absagen geht dort. Deine übrigen Angaben kannst du hier ändern.
          </p>
        </>
      ) : (
      <fieldset>
        <legend className="block text-sm font-medium mb-1">Bist du dabei?</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="isAttending" value="true" defaultChecked={rsvp?.isAttending === true} required onChange={() => { setIsAttending(true); setIsMaybe(false) }} />
            Ja, ich komme
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" name="isAttending" value="false" defaultChecked={rsvp?.isAttending === false && !rsvp.isMaybe} required onChange={() => { setIsAttending(false); setIsMaybe(false) }} />
            Nein, leider nicht
          </label>
          {maybe && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="radio" name="isAttending" value="maybe" defaultChecked={!!rsvp?.isMaybe} required onChange={() => { setIsAttending(false); setIsMaybe(true) }} />
              Vielleicht
            </label>
          )}
        </div>
        {rsvp?.isMaybe && !maybe && (
          <p className="mt-2 text-sm bg-blue-50 text-blue-900 p-3 rounded border border-blue-200 dark:bg-blue-950 dark:text-blue-200 dark:border-blue-800" data-testid="maybe-closed">
            Du hast mit „vielleicht“ geantwortet. Jetzt ist es Zeit, dich zu entscheiden: Bitte sag zu oder ab.
          </p>
        )}
      </fieldset>
      )}
      </>
      )}

      {isAttending === true && (
        <div className="space-y-4 pt-4 border-t border-gray-200 dark:border-gray-700">

          {ticketCategories.length > 0 && (
            <fieldset>
              <legend className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Ticket</legend>
              <div className="space-y-1">
                {ticketCategories.map(category => {
                  const own = rsvp?.ticketCategoryId === category.id
                  const free = category.capacity !== null ? Math.max(category.capacity - category.taken, 0) : null
                  return (
                    <label key={category.id} className={`flex flex-wrap items-center gap-2 text-sm ${categoryLocked && !own ? 'text-gray-500 dark:text-gray-400' : 'text-gray-800 dark:text-gray-200 cursor-pointer'}`}>
                      <input type="radio" name="ticketCategoryId" value={category.id} defaultChecked={own} required disabled={categoryLocked && !own} className="w-4 h-4" />
                      <span>{category.label}</span>
                      <span className="font-medium">{category.priceCents > 0 ? formatEuro(category.priceCents) : 'kostenlos'}</span>
                      <span className="text-xs text-gray-500 dark:text-gray-400">
                        {category.full ? '(ausgebucht - Warteliste)' : free !== null ? `(noch ${free} frei)` : ''}
                      </span>
                    </label>
                  )
                })}
              </div>
              {categoryLocked && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{shiftManaged ? 'Die Kategorie hängt an der Zahl deiner Schichten.' : 'Bezahlt - die Kategorie kann nur noch die Veranstaltung ändern.'}</p>}
            </fieldset>
          )}

          {config.askEmail && (
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">E-Mail Adresse</label>
              <input
                id="email"
                type="email"
                name="email"
                defaultValue={participant?.email || ''}
                required
                // Wenn eine E-Mail existiert und verifiziert ist, wird das Feld gesperrt
                readOnly={participant?.isVerified ? true : false}
                className={`w-full border p-2 rounded-md ${participant?.isVerified ? 'bg-gray-100 border-gray-200 text-gray-500 cursor-not-allowed outline-none dark:bg-gray-700 dark:border-gray-600 dark:text-gray-400' : 'bg-white border-gray-300 dark:bg-gray-800 dark:border-gray-600 dark:text-gray-100'}`}
                placeholder="max@beispiel.de"
              />
              {/* Kleiner visueller Hinweis für den Gast */}
              {participant?.isVerified && participant?.email && (
                <p className="text-xs text-green-600 mt-1 flex items-center gap-1">
                  🔒 E-Mail ist verifiziert und geschützt.
                </p>
              )}
            </div>
          )}

          {config.askPhone && (
            <div>
              <label htmlFor="phone" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Handynummer</label>
              <input id="phone" type="tel" name="phone" defaultValue={participant?.phone || ''} required className={inputClass} placeholder="0151 12345678" />
            </div>
          )}

          {config.askDiet && !isHousehold && (
            <div>
              <label htmlFor="dietaryOption" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Essenswunsch</label>
              <select id="dietaryOption" name="dietaryOption" defaultValue={participant?.dietaryOption || ''} required className={inputClass}>
                <option value="">Bitte wählen...</option>
                <option value="Allesesser">Ich esse alles (Fleisch/Fisch)</option>
                <option value="Vegetarisch">Vegetarisch</option>
                <option value="Vegan">Vegan</option>
              </select>
            </div>
          )}

          {config.askAllergies && !isHousehold && (
            <div>
              <label htmlFor="allergies" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Allergien oder Unverträglichkeiten? (Optional)</label>
              <input id="allergies" type="text" name="allergies" defaultValue={participant?.allergies || ''} className={inputClass} placeholder="z.B. Laktose, Nüsse, Gluten..." />
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Freiwillige Angabe zur Berücksichtigung bei der Verpflegung. Da dies ggf. ein Gesundheitsdatum ist, verarbeiten wir es nur auf Basis deiner Einwilligung durch das Ausfüllen dieses Feldes - jederzeit widerrufbar, z.B. über deinen persönlichen Link (siehe unsere <Link href="/datenschutz" className="underline">Datenschutzerklärung</Link>).
              </p>
            </div>
          )}

          {menu.length > 0 && !isHousehold && (
            <fieldset>
              <legend className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Dein Menü</legend>
              <input type="hidden" name="menuShown" value="1" />
              <MenuSelects courses={menu} prefix="menu_" selection={ownMenu} who="" />
            </fieldset>
          )}

          {/* Begleitungen (bei Ticketkategorien ist maxCompanions 0: jede Person meldet sich selbst an) */}
          {maxCompanions > 0 && !isHousehold && (
            <CompanionFields max={maxCompanions} initial={companions} askDiet={!!config.askDiet} askAllergies={!!config.askAllergies} askAlcohol={!!config.askAlcohol} menu={menu} />
          )}

          {config.askAlcohol && !isHousehold && (
            <fieldset>
              <legend className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Trinkst du Alkohol?</legend>
              <div className="flex gap-4">
                <label className="flex items-center gap-2">
                  <input type="radio" name="drinksAlcohol" value="true" defaultChecked={rsvp?.drinksAlcohol === true} required className="w-4 h-4 text-blue-600" /> Ja
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="drinksAlcohol" value="false" defaultChecked={rsvp?.drinksAlcohol === false} required className="w-4 h-4 text-blue-600" /> Nein (nur alkoholfrei)
                </label>
              </div>
            </fieldset>
          )}

          {bringSlots.length > 0 && (
            <fieldset>
              <legend className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Mitbringliste: Was übernimmst du? (Optional)</legend>
              <input type="hidden" name="bringSlotsShown" value="1" />
              <div className="space-y-1">
                {bringSlots.map(slot => {
                  const full = slot.claimed >= slot.quantity && !slot.mine
                  return (
                    <label key={slot.id} className={`flex items-center gap-2 text-sm ${full ? 'text-gray-500 dark:text-gray-400' : 'text-gray-800 dark:text-gray-200 cursor-pointer'}`}>
                      <input type="checkbox" name="bringSlot" value={slot.id} defaultChecked={slot.mine} disabled={full} className="w-4 h-4" />
                      <span>{slot.label}</span>
                      <span className="text-xs text-gray-500 dark:text-gray-400">({slot.claimed}/{slot.quantity}{full ? ', vergeben' : ''})</span>
                    </label>
                  )
                })}
              </div>
              {isOnWaitlist && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Auf der Warteliste hältst du noch keine Einträge.</p>}
            </fieldset>
          )}

          {wichteln && (
            <div>
              <input type="hidden" name="wichtelnShown" value={wichteln === 'direct' ? 'direct' : '1'} />
              <label className="flex items-start gap-2 text-sm text-gray-800 dark:text-gray-200 cursor-pointer">
                <input type="checkbox" name="wichtelnJoin" defaultChecked={wichteln === 'direct' ? !!rsvp?.wichtelnOptIn : !rsvp?.wichtelnOptOut} className="w-4 h-4 mt-0.5" />
                <span>
                  🎁 Beim Wichteln mitmachen
                  <span className="block text-xs text-gray-500 dark:text-gray-400">{wichteln === 'direct'
                    ? 'Mit Häkchen bist du beim Wichteln dabei und bekommst eine Mail mit deinem persönlichen Link, etwa für deinen Wunschzettel. Ohne Häkchen machst du nicht mit. Schon dabei und doch keine Lust? Dann tritt bitte dort über deinen persönlichen Link aus.'
                    : 'Du bekommst eine Einladung zum Wichteln per Mail und entscheidest dort. Ohne Häkchen kommt keine Einladung. Schon beim Wichteln dabei? Dann tritt bitte dort über deinen persönlichen Link aus.'}</span>
                </span>
              </label>
            </div>
          )}

          {config.askBringingItem && (
            <div>
              <label htmlFor="bringingItem" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Bringst du etwas mit? (Optional)</label>
              <input id="bringingItem" type="text" name="bringingItem" defaultValue={rsvp?.bringingItem || ''} className={inputClass} placeholder="z.B. Nudelsalat, Kasten Bier..." />
            </div>
          )}

          {customQuestions.map((question: string, i: number) => (
            <div key={i}>
              <label htmlFor={`customAnswer-${i}`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{question} (Optional)</label>
              <input id={`customAnswer-${i}`} type="text" name={`customAnswer_${i}`} defaultValue={existingCustomAnswers[i] || ''} className={inputClass} />
            </div>
          ))}

          <div>
            <label htmlFor="additionalInfo" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Sonstige Anmerkungen? (Optional)</label>
            <textarea id="additionalInfo" name="additionalInfo" defaultValue={rsvp?.additionalInfo || ''} className={inputClass} rows={3}></textarea>
          </div>
        </div>
      )}

      {maybeShown && maybe && (
        <div className="space-y-4 pt-4 border-t border-gray-200 dark:border-gray-700" data-testid="maybe-fields">
          <p className="text-sm text-gray-700 dark:text-gray-300">
            {isHousehold ? 'Wer „vielleicht“ angibt, kommt erst einmal nicht.' : '„Vielleicht“ zählt erst einmal als Absage.'} Wir erinnern dich zum gewählten Zeitpunkt per Mail
            {vapidPublicKey ? ' (und Push, wenn du ihn einschaltest)' : ''}, dich zu entscheiden.
            {maybe.cutoff ? <> Wer bis <strong>{maybe.cutoff}</strong> nicht zu- oder absagt, gilt als abgesagt.</> : ' Der Stichtag steht fest, sobald das Datum feststeht.'}
          </p>
          {!isHousehold && rsvp?.isAttending && (
            <p className="text-sm bg-orange-50 text-orange-900 p-3 rounded border border-orange-200 dark:bg-orange-950 dark:text-orange-200 dark:border-orange-800">
              Mit „vielleicht“ gibst du {rsvp.isOnWaitlist ? 'deinen Platz auf der Warteliste' : 'deinen Platz'} frei.
            </p>
          )}
          {maybe.capacity && <p className="text-xs text-gray-500 dark:text-gray-400">Die Plätze sind begrenzt: Ist der Termin voll, wenn du zusagst, kommst du auf die Warteliste.</p>}
          {config.askEmail && isAttending !== true && (
            <div>
              <label htmlFor="maybe-email" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">E-Mail-Adresse (für die Erinnerung)</label>
              <input
                id="maybe-email" type="email" name="email" defaultValue={participant?.email || ''} required readOnly={!!participant?.isVerified}
                className={participant?.isVerified ? `${inputClass} bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400` : inputClass} placeholder="max@beispiel.de"
              />
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {participant?.isVerified ? '🔒 Bestätigt.' : 'Du bekommst einen Link, um sie zu bestätigen - ohne Bestätigung keine Erinnerung.'}
              </p>
            </div>
          )}
          <div>
            <label htmlFor="maybeRemindAt" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Erinnere mich am</label>
            <input id="maybeRemindAt" type="datetime-local" name="maybeRemindAt" step={3600} min={maybe.min} max={maybe.max ?? undefined} defaultValue={maybe.value} required className={`${inputClass} sm:w-64`} />
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Volle Stunde{maybe.max ? `, spätestens 24 Stunden vor dem Stichtag` : ''}.</p>
          </div>
        </div>
      )}

      {isAttending === false && !maybeShown && (
        <div className="space-y-4 pt-4 border-t dark:border-gray-700">
          {payment?.state === 'paid' && (
            <p className="text-sm bg-pink-50 text-pink-900 p-3 rounded border border-pink-200 dark:bg-pink-950 dark:text-pink-100 dark:border-pink-800">
              💶 Du hast bereits bezahlt. Wenn du absagst, klärt die Veranstaltung die Erstattung mit dir.
            </p>
          )}
          <div>
            <label htmlFor="declineReason" className="block text-sm font-medium mb-1">Warum klappt es leider nicht? (Optional)</label>
            <textarea id="declineReason" name="declineReason" aria-describedby={isGuestListVisible ? 'declineReason-hint' : undefined} defaultValue={rsvp?.declineReason || ''} className={inputClass} rows={2} placeholder="z.B. Sind leider im Urlaub..."></textarea>
            {isGuestListVisible && <p id="declineReason-hint" className="text-xs text-gray-600 dark:text-gray-400 mt-1">{REASON_NOTICE}</p>}
          </div>
        </div>
      )}

      {formError && (
        <p role="alert" className="text-sm bg-red-50 text-red-800 p-3 rounded border border-red-200 dark:bg-red-950 dark:text-red-300 dark:border-red-800">{formError}</p>
      )}

      <ProofOfWork />
      {!deadline?.passed && <SubmitButton>{rsvp ? "Änderungen speichern" : "Antwort absenden"}</SubmitButton>}
      </fieldset>
    </form>

    {participant?.editToken && (
      <div className="pt-4 border-t border-gray-100 dark:border-gray-700 flex flex-wrap gap-2 justify-center">
        <PushSubscribeToggle editToken={participant.editToken} vapidPublicKey={vapidPublicKey} />
        <DeleteMyDataButton editToken={participant.editToken} eventId={eventId} isSeriesShared={isSeriesShared} />
      </div>
    )}
    </div>
  )
}

/** Erinnerung bei „Vielleicht“ auf der Erfolgsseite. `household`: nur einzelne Personen stehen auf vielleicht. */
function MaybeNote({ remindAt, verify, cutoff, household = false }: { remindAt: string | null; verify: boolean; cutoff: string | null; household?: boolean }) {
  const when = remindAt ? formatMaybeTime(new Date(remindAt)) : null
  return (
    <div className="w-full text-sm bg-white/70 dark:bg-gray-800/70 p-4 rounded border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200 space-y-1 mb-4" data-testid="maybe-note">
      <p>{household ? 'Wer „vielleicht“ angegeben hat, ist notiert. ' : ''}Wir erinnern dich {when ? <>am <strong>{when}</strong></> : 'zum gewählten Zeitpunkt'}, dich zu entscheiden.</p>
      {cutoff && <p>Wer bis {cutoff} nicht zu- oder absagt, gilt als abgesagt.</p>}
      {verify && <p className="font-medium">✉️ Bitte bestätige vorher deine E-Mail-Adresse über den Link, den wir dir gerade geschickt haben - sonst können wir dich nicht erinnern.</p>}
    </div>
  )
}

/** Sitzplatzwahl erst nach Zahlung (Event.seatingRequiresPayment): statt "Sitzplatz wählen". Farbe lime = Sitzplatz. */
function SeatAfterPaymentHint() {
  return (
    <p className="w-full mt-4 p-3 rounded-lg border border-lime-300 bg-lime-50 text-lime-900 dark:bg-lime-950 dark:border-lime-800 dark:text-lime-100 text-sm text-center">
      🪑 Deinen Sitzplatz kannst du wählen, sobald deine Zahlung eingegangen ist. Du bekommst dann eine Mail mit dem Link.
    </p>
  )
}

/** Nach dem Antworten ohne Konto: anmelden und zurück zum persönlichen Link - dort steht der Knopf zum Speichern (SaveAnswerBox). */
function SaveToAccountLink({ state, editToken }: { state: 'login' | 'save' | null; editToken: string }) {
  if (!state) return null
  const page = `${window.location.pathname}?token=${editToken}`
  return (
    <p className="mt-6 text-sm text-center" data-testid="save-to-account">
      Lieber ohne Link? <a href={state === 'save' ? page : `/mein-konto/login?next=${encodeURIComponent(page)}`} className="font-medium underline">
        {state === 'save' ? 'In „Mein Konto“ speichern' : 'Anmelden und in „Mein Konto“ speichern'}
      </a>
    </p>
  )
}
