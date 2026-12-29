// app/lib/rsvp-submission.ts
import type { GuestUser, Participant, Rsvp } from '@prisma/client'
import { prisma } from './prisma'
import { revalidatePath } from 'next/cache'
import { randomUUID } from 'crypto'
import { sendConfirmationEmail, sendVerificationEmail, sendWaitlistEmail } from './mail'
import { generateCheckinQrDataUrl } from './qrcode'
import { sendPushToUser, sendConfirmationPush } from './push'
import { notifyPollOfAttendanceChange } from './poll-notify'
import { notifyLinkedToolsOfRsvps } from './linked-tools-notify'
import { TOOL_LINKS } from './linked-tools-store'
import { isTimelineConfirmed, timelineLinkOf } from './timeline'
import { isSeatingConfirmed, seatingLinkOf } from './seating'
import { hasEventPinAccess } from './pin'
import { isInvited } from './guest-invites'
import { findAccountParticipant } from './account-participant'
import { syncBringClaims } from './bring-list'
import { hasRoom, loadCapacity } from './tickets'
import { generatePaymentReference, paymentInfoOf, syncPaymentDue } from './payment'
import { fillFreeSeats, shouldSuppressConfirmationEmail } from './waitlist'
import { alcoholFor, companionsOf, menuOf, seatsOf, type CompanionInput } from './persons'
import { courseOptions, isCompleteSelection, validSelection, type MenuSelection } from './menu'
import { householdAttends, resolveHousehold, type HouseholdPersonInput } from './invitations'
import { invitationOf } from './invitation-store'
import { deadlinePassed, formatDeadline } from './rsvp-deadline'
import { syncRsvpCheckin } from './checkin'
import { checkMaybeReminder, maybeAvailable } from './maybe'
import { reconfirmRunning } from './reconfirm'
import { sendMaybeVerificationEmail } from './mail'
import { singleLine } from 'suite-kit/web'
import { isSingleEmail, RSVP_LIMITS, tooLongField } from './rsvp-input'
import { clientIp, emailChangeRules, reserve } from './throttle'
import { withEventLock } from './event-lock'
import { participantForLink } from './edit-link'


/**
 * Eine abgegebene Antwort, unabhängig davon, ob sie aus dem Web-Formular (FormData, siehe
 * submitRsvp in app/actions.ts) oder von einem selbstgebauten Client über die Client-API
 * (app/api/v1/) stammt.
 */
export type RsvpSubmissionInput = {
  eventId: string
  editToken: string | null
  name: string
  isAttending: boolean
  /**
   * Antwort „Vielleicht“ (docs/KONZEPT-VIELLEICHT.md, app/lib/maybe.ts) - nur zusammen mit isAttending false. Im
   * Einladungsmodus steht „vielleicht“ stattdessen pro Person in `household`.
   */
  isMaybe?: boolean
  /** Erinnerungszeitpunkt bei „Vielleicht“ (wird auf die volle Stunde abgerundet und gegen den Stichtag geprüft). */
  maybeRemindAt?: Date | null
  phone?: string | null
  dietaryOption?: string | null
  allergies?: string | null
  emailInput?: string | null
  drinksAlcohol?: boolean | null
  additionalInfo?: string | null
  declineReason?: string | null
  /**
   * Begleitungen (app/lib/persons.ts, docs/KONZEPT-EINLADUNGEN.md). undefined = nicht gesendet (Formular ohne
   * Begleitungen, Client-API ohne Feld) - dann bleiben die bisherigen der Antwort.
   */
  companions?: CompanionInput[]
  /** Menüwahl der anmeldenden Person (app/lib/menu.ts). undefined = nicht gesendet, die bisherige bleibt. */
  menu?: MenuSelection
  /**
   * Einladungsmodus: die Personen des Haushalts mit Zu-/Absage pro Person (app/lib/invitations.ts). Ersetzt dort
   * name/isAttending/companions/menu.
   */
  household?: HouseholdPersonInput[]
  bringingItem?: string | null
  customAnswers?: string[]
  /**
   * Angekreuzte Einträge der Mitbringliste (app/lib/bring-list.ts). undefined = die Liste wurde gar nicht
   * angezeigt bzw. gesendet (Client-API) - dann bleiben bestehende Beanspruchungen unangetastet.
   */
  bringSlotIds?: string[]
  /**
   * Gewählte Ticketkategorie (app/lib/tickets.ts). undefined = nicht gesendet (Formular ohne Kategorien,
   * Client-API ohne Feld) - dann gilt die bisherige Kategorie der Antwort.
   */
  ticketCategoryId?: string | null
  /**
   * Nicht zum verknüpften Wichteln einladen (app/lib/wichteln.ts). undefined = das Formular hat das Häkchen nicht
   * gezeigt (kein Wichteln verknüpft, Client-API) - dann bleibt die bisherige Wahl.
   */
  wichtelnOptOut?: boolean
  /** Häkchen selbst gesetzt, als es als Zusage galt (Event.wichtelnDirectJoin) - undefined wie bei wichtelnOptOut. */
  wichtelnOptIn?: boolean
  /**
   * NUR für die Client-API (app/api/v1/): Der Aufrufer ist dort per API-Token ein Mitglied der Reihe
   * (GuestUserSeries, wird vor dem Aufruf geprüft), das die Reihe über die PIN-geschützte Registrierung
   * bzw. durch einen Creator betreten hat. Das Web-Formular setzt das NIE.
   */
  skipPinCheck?: boolean
}

/**
 * Eingabefehler, die Gäste selbst beheben können (Kategorie fehlt oder ist ausgebucht). submitRsvp gibt die
 * Meldung als { error } ans Formular zurück, die Client-API als 400 - eine gewöhnliche Exception käme im
 * Produktivbetrieb nur als generische Fehlermeldung an.
 */
export class RsvpInputError extends Error {}

const ACCOUNT_REQUIRED_MESSAGE = 'Für dieses Event/diese Reihe ist ein Teilnehmendenkonto erforderlich. Bitte logge dich unter /mein-konto ein oder registriere dich zuerst.'

/**
 * Die eigentliche Antwort-Logik (Identität auflösen, Kapazität/Warteliste, Verifizierung,
 * E-Mails und Push) - EINMAL vorhanden, damit Web-Formular und Client-API sich niemals
 * auseinanderentwickeln können. Der Aufrufer reicht mit `guestUserCandidate` nur die von
 * IHM festgestellte Identität herein (Cookie-Session beim Formular, API-Token bei der
 * Client-API); ob sie überhaupt zum Zug kommt, entscheidet weiterhin ausschließlich diese
 * Funktion anhand derselben Bedingung wie vorher: nur ohne editToken und nur bei einem
 * Termin, der zu einer Reihe gehört. Deshalb darf ein Aufrufer die Identität auch niemals
 * aus vom Client geschickten Daten ableiten.
 */
export async function performRsvpSubmission(
  input: RsvpSubmissionInput,
  guestUserCandidate: GuestUser | null
) {
  const {
    eventId, editToken: sentEditToken,
    phone = null, dietaryOption = null, allergies = null, emailInput: rawEmailInput = null,
    drinksAlcohol = null, additionalInfo = null, declineReason = null,
    bringingItem = null
  } = input
  const emailInput = rawEmailInput?.trim() || null

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: { series: true, toolLinks: TOOL_LINKS, ticketCategories: true, menuCourses: { orderBy: { position: 'asc' } } }
  })
  if (!event) throw new Error('Event nicht gefunden')

  // Ein persönlicher Link zählt nur für seinen eigenen Termin bzw. seine Reihe (app/lib/edit-link.ts) - ein fremder
  // wie keiner: Es entsteht eine eigene Antwort, statt den Participant eines anderen Termins umzuhängen.
  const linkedParticipant = await participantForLink(sentEditToken, event)
  const editToken = linkedParticipant ? sentEditToken : null

  // Die PIN wurde früher nur beim Rendern der Seite geprüft - jeder, der die Event-ID kannte, konnte
  // die Server Action direkt aufrufen und die PIN umgehen (siehe app/lib/pin.ts).
  // Antwortfrist (docs/KONZEPT-EINLADUNGEN.md, Abschnitt 5): danach ändert nur noch die Verwaltung etwas
  if (deadlinePassed(event)) {
    throw new RsvpInputError(`Die Antwortfrist ist am ${formatDeadline(event.rsvpDeadline)} abgelaufen. Änderungen bitte direkt an die Veranstaltung.`)
  }

  // Ein zu diesem Termin eingeladenes Teilnehmendenkonto (app/lib/guest-invites.ts) braucht keine PIN und antwortet
  // mit seinem Konto - auch bei einem Einzel-Event ohne Konto-Pflicht.
  const invitedAccount = !editToken && !!guestUserCandidate && !event.inviteOnly && (await isInvited(guestUserCandidate.id, event.id))

  // Im Einladungsmodus ersetzt die Einladung (weiter unten geprüft) die PIN
  if (!input.skipPinCheck && !event.inviteOnly && !invitedAccount && !(await hasEventPinAccess(event))) {
    throw new Error('Für dieses Event/diese Reihe ist ein Zugangscode erforderlich. Bitte öffne die Seite und gib ihn ein.')
  }

  // Ist der Termin Teil einer Reihe, gelten die Profil-/Zugangs-Einstellungen der Reihe
  const requireVerification = event.series ? event.series.requireVerification : event.requireVerification
  const requireGuestUser = event.series ? event.series.requireGuestUser : event.requireGuestUser

  // Der Participant trägt die reihenweit (bzw. bei Einzel-Events: einmalig) geteilte Identität.
  // Ohne editToken wird bei einem Reihen-Termin zusätzlich versucht, die Identität über eine
  // eingeloggte Gast-Session (Nutzer-Konto, siehe #12) aufzulösen - so muss ein eingeloggter
  // Nutzer keinen Link mehr kennen, um seine reihenweite Identität wiederzufinden. Ist
  // requireGuestUser gesetzt, gilt das ausnahmsweise auch für ein Einzel-Event ohne Reihe,
  // da eine Anmeldung dort ausschließlich über ein Nutzer-Konto möglich sein soll.
  // Wer angemeldet ist, antwortet immer mit seinem Konto - nur im Einladungsmodus eines Einzel-Events zählt allein der
  // persönliche Link (Reihen im Einladungsmodus prüfen die Einladung des Kontos-Participants weiter unten).
  const guestUser = !editToken && (event.seriesId || requireGuestUser || invitedAccount || !event.inviteOnly) ? guestUserCandidate : null

  // "Nur registrierte Teilnehmer"-Sperre: ohne editToken (also nicht über einen bereits
  // bestehenden persönlichen Link) MUSS eine eingeloggte Gast-Session vorliegen. Ein bereits
  // bestehender editToken bleibt bewusst immer gültig - er kann nur besitzen, wer den
  // Termin schon einmal (zwingend eingeloggt) beantwortet hat, bzw. bei einer nachträglich
  // umgestellten Reihe (siehe requireGuestUser-Kommentar in schema.prisma) schon vorher
  // anonym teilgenommen hat und diesen Zugang nicht verlieren soll.
  if (requireGuestUser && !editToken && !guestUser) {
    throw new Error(ACCOUNT_REQUIRED_MESSAGE)
  }

  const existingParticipant = editToken
    ? linkedParticipant
    : guestUser
      // Reihe: reihenweite Identität des Kontos; Einzel-Event: die mit einer Antwort auf GENAU dieses Event. Eine
      // frühere Antwort ohne Konto mit der Adresse des Kontos wird dabei übernommen (app/lib/account-participant.ts).
      ? await findAccountParticipant(guestUser, event, { adopt: true })
      : null

  // Die Antwort zu GENAU DIESEM Termin - kann fehlen, auch wenn der Participant schon existiert
  // (z.B. wenn er über seinen Reihen-Link zum ersten Mal auf einen NEUEN Termin antwortet)
  const existingRsvp = existingParticipant
    ? await prisma.rsvp.findUnique({
        where: { eventId_participantId: { eventId, participantId: existingParticipant.id } },
        include: { persons: { orderBy: { position: 'asc' }, include: { menuChoices: true } } }
      })
    : null

  // Ein editToken hebelt den Konto-Zwang nur aus, wenn er zu DIESEM Termin bzw. dieser Reihe
  // gehört (jemand, der hier schon vorher teilgenommen hat). Ohne diese Prüfung reichte ein
  // beliebiger nicht-leerer Wert - oder der Token eines ANDEREN, offenen Termins -, um die Sperre
  // zu umgehen, einen neuen Participant anzulegen und sich samt Einlass-QR-Code einzutragen.
  if (requireGuestUser && !guestUser) {
    const tokenBelongsHere = !!existingParticipant && (
      event.seriesId ? existingParticipant.seriesId === event.seriesId : !!existingRsvp
    )
    if (!tokenBelongsHere) throw new Error(ACCOUNT_REQUIRED_MESSAGE)
  }

  // Einladungsmodus (docs/KONZEPT-EINLADUNGEN.md, Abschnitt 3): nur über den Link einer Einladung zu GENAU diesem
  // Termin. Der Haushalt antwortet pro Person; er sagt zu, wenn mindestens eine Person (nicht nur Kleinkinder)
  // kommt. Name der Antwort ist die Bezeichnung der Einladung.
  const invitation = event.inviteOnly ? await invitationOf(existingParticipant?.id, event) : null
  if (event.inviteOnly && !invitation) {
    throw new RsvpInputError('Für diesen Termin braucht es eine persönliche Einladung. Bitte nutze den Link aus deiner Einladung.')
  }
  let householdRows: HouseholdPersonInput[] = []
  if (invitation) {
    if (!input.household) throw new RsvpInputError('Bitte gib für jede eingeladene Person an, ob sie kommt.')
    const resolved = resolveHousehold(invitation.persons, invitation.extraPersons, input.household)
    if ('error' in resolved) throw new RsvpInputError(resolved.error)
    householdRows = resolved.persons
    if (!householdAttends(householdRows) && householdRows.some(p => p.isAttending)) {
      throw new RsvpInputError('Kleinkinder können nur zusammen mit einer weiteren Person kommen.')
    }
  }
  const isAttending = invitation ? householdAttends(householdRows) : input.isAttending
  // Einzeilig (suite-kit singleLine): der Name landet in Mails an Gast und Verwaltung.
  const name = invitation ? invitation.label : singleLine(input.name ?? '')
  // Längen (app/lib/rsvp-input.ts): ablehnen statt still kürzen, damit niemand eine abgeschnittene Angabe gespeichert glaubt
  const tooLong = tooLongField([
    ['Der Name', invitation ? null : name, RSVP_LIMITS.name],
    ['Die Telefonnummer', phone, RSVP_LIMITS.phone],
    ['Der Essenswunsch', dietaryOption, RSVP_LIMITS.dietaryOption],
    ['Die Angabe zu Allergien', allergies, RSVP_LIMITS.allergies],
    ['Die Anmerkung', additionalInfo, RSVP_LIMITS.text],
    ['Das Mitbringsel', bringingItem, RSVP_LIMITS.text],
    ['Der Absagegrund', declineReason, RSVP_LIMITS.text],
    ...(input.customAnswers ?? []).map((answer, i): [string, string, number] => [`Die Antwort auf Zusatzfrage ${i + 1}`, answer, RSVP_LIMITS.text])
  ])
  if (tooLong) throw new RsvpInputError(tooLong)

  // „Vielleicht“ (docs/KONZEPT-VIELLEICHT.md): gespeichert als Absage, damit verknüpfte Tools es nie als Zusage sehen.
  // Ganze Antwort (offene Anmeldung) oder einzelne Personen eines Haushalts; braucht eine bestätigte Adresse und einen
  // Erinnerungszeitpunkt spätestens 24 h vor dem Stichtag.
  const maybePersons = invitation ? householdRows.some(p => p.isMaybe) : false
  const answerMaybe = invitation ? !isAttending && maybePersons : !input.isAttending && !!input.isMaybe
  const anyMaybe = answerMaybe || maybePersons
  let maybeRemindAt: Date | null = null
  if (anyMaybe) {
    if (!maybeAvailable(event)) throw new RsvpInputError('„Vielleicht“ ist für diesen Termin nicht (mehr) möglich. Bitte sag zu oder ab.')
    const checked = checkMaybeReminder(event, input.maybeRemindAt ?? null)
    if ('error' in checked) throw new RsvpInputError(checked.error)
    maybeRemindAt = checked.remindAt
  }
  // Helfer-Zusage aus Schichten (app/lib/shift-helpers-store.ts): Zusage und Kategorie folgen den Schichten, die
  // übrigen Angaben (Menü, Allergien …) pflegt der Gast selbst. Kapazität gilt für sie nicht.
  const shiftManaged = !!existingRsvp?.shiftHelperId && existingRsvp.isAttending
  if (shiftManaged && (!isAttending || anyMaybe)) {
    throw new RsvpInputError('Deine Zusage kommt von deinen Schichten. Absagen geht über Schichten: Trag dich dort aus oder biete deine Schichten in der Tauschbörse an.')
  }

  // Ticketkategorie (docs/KONZEPT-TICKETS.md): Pflicht für eine Zusage, sobald der Termin Kategorien hat. Nur
  // Kategorien DIESES Termins zählen. Eine Absage behält die bisherige (Erstattung, erneute Zusage).
  const categories = event.ticketCategories
  const previousCategoryId = existingRsvp?.ticketCategoryId ?? null
  let ticketCategoryId: string | null = previousCategoryId
  if (isAttending && categories.length > 0) {
    const requested = shiftManaged || input.ticketCategoryId === undefined ? previousCategoryId : input.ticketCategoryId
    const category = categories.find(c => c.id === requested)
    if (!category) throw new RsvpInputError('Bitte wähle eine Ticketkategorie.')
    if (existingRsvp?.paidAt && previousCategoryId !== null && category.id !== previousCategoryId) {
      throw new RsvpInputError('Nach der Zahlung kann nur noch die Veranstaltung die Kategorie ändern.')
    }
    ticketCategoryId = category.id
  }
  // Betrag aus dem Preis der Kategorie - festgeschrieben, bis der Gast (vor der Zahlung) die Kategorie wechselt,
  // damit eine spätere Preisänderung nur neue Zusagen trifft. Der Verwendungszweck bleibt für immer derselbe.
  let amountCents = existingRsvp?.amountCents ?? null
  if (isAttending && ticketCategoryId && !existingRsvp?.paidAt && (ticketCategoryId !== previousCategoryId || amountCents === null)) {
    amountCents = categories.find(c => c.id === ticketCategoryId)!.priceCents
  }
  const paymentReference = existingRsvp?.paymentReference ?? (amountCents ? generatePaymentReference(event.slug) : null)

  // Einmal verifizierte E-Mails sind gesperrt (siehe rsvp-form.tsx: Feld wird readOnly).
  // Bei einer Absage behalten wir eine evtl. vorhandene (auch unverifizierte) E-Mail,
  // da sie bei Reihen für weitere Termine relevant bleibt. Fragt der Termin gar keine
  // E-Mail ab (askEmail aus), liefert das Formular kein emailInput - für einen
  // eingeloggten Nutzer ist seine bereits bekannte, ggf. verifizierte Adresse aus dem
  // zentralen Konto (guestUser.email) trotzdem die richtige Angabe, nicht "keine E-Mail".
  const finalEmail = (existingParticipant && existingParticipant.isVerified && existingParticipant.email)
    ? existingParticipant.email
    : (isAttending || anyMaybe ? (emailInput || guestUser?.email || existingParticipant?.email || null) : (existingParticipant?.email ?? guestUser?.email ?? null))
  if (anyMaybe && !finalEmail) throw new RsvpInputError('Für „Vielleicht“ brauchen wir deine E-Mail-Adresse, damit wir dich erinnern können.')
  // Eine neue Adresse muss genau EINE sein (sonst verschickt nodemailer an eine ganze Liste, R-07). Eine schon
  // gespeicherte bleibt unangetastet, auch wenn sie aus der Zeit vor dieser Prüfung stammt.
  const sameEmail = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
  const emailChanged = !!finalEmail && !sameEmail(finalEmail, existingParticipant?.email)
  if (emailChanged && !isSingleEmail(finalEmail)) throw new RsvpInputError('Bitte gib genau eine gültige E-Mail-Adresse an.')

  // Ein eingeloggter Nutzer (GuestUser), dessen Konto bereits verifiziert ist, hat seine
  // E-Mail-Adresse schon bei der Kontoregistrierung bestätigt - für ihn braucht es beim
  // ersten Termin einer NEUEN Reihe keine zusätzliche, redundante Double-Opt-In-Mail mehr.
  // Aber nur für GENAU diese Adresse: Tippt er ins Formular eine andere, ist die so unbewiesen wie bei jedem anderen.
  const guestAlreadyVerified = !!(guestUser && guestUser.isVerified &&
    (finalEmail === null || finalEmail.trim().toLowerCase() === guestUser.email.trim().toLowerCase()))

  // „Vielleicht“ braucht immer eine bestätigte Adresse (sonst keine Erinnerung), auch ohne Verifizierungs-Pflicht
  let needsVerification = false
  if (((requireVerification && isAttending) || anyMaybe) && finalEmail !== null && !guestAlreadyVerified) {
    if (!existingParticipant) {
      needsVerification = true
    } else if (existingParticipant.email !== finalEmail || !existingParticipant.isVerified) {
      needsVerification = true
    }
  }

  // Begleitungen (docs/KONZEPT-EINLADUNGEN.md): Mit Ticketkategorien meldet sich jede Person selbst an (Kategorie,
  // Betrag und Einlass pro Person). Hat die Verwaltung das Höchstmaß gesenkt, darf eine Antwort ihre bisherigen
  // behalten, aber keine hinzufügen. Ohne Feld bleiben die bisherigen. Eine Absage behält sie für eine erneute Zusage.
  const existingPersons = existingRsvp?.persons ?? []
  const existingCompanions = companionsOf(existingPersons)
  const maxCompanions = categories.length > 0 ? 0 : Math.max(event.maxCompanions, existingCompanions.length)
  const menu = event.menuCourses.map(c => ({ id: c.id, label: c.label, options: courseOptions(c.options) }))
  const usesPersons = maxCompanions > 0 || existingPersons.length > 0 || menu.length > 0 || !!invitation
  // Im Einladungsmodus kommen die Personen aus der Haushalts-Antwort, Begleitungen gibt es dort nicht
  const companions = invitation ? [] : input.companions ?? existingCompanions
  if (companions.length > maxCompanions) {
    throw new RsvpInputError(maxCompanions === 0 ? 'Für diesen Termin sind keine Begleitungen vorgesehen.' : `Höchstens ${maxCompanions} Begleitung${maxCompanions === 1 ? '' : 'en'} möglich.`)
  }
  // Menü (docs/KONZEPT-EINLADUNGEN.md): Bei einer Zusage wählt jede Person außer Kleinkindern pro Gang eine Option.
  // Gespeichert wird nur, was es im Menü dieses Termins gibt.
  const ownMenu = validSelection(menu, input.menu ?? (existingPersons[0] ? menuOf(existingPersons[0]) : {}))
  // Alkohol pro Person (nur Erwachsene, alcoholFor) - bei einer Absage leer wie Rsvp.drinksAlcohol
  const companionRows = companions.map(c => ({ ...c, isAttending, menu: c.ageGroup === 'INFANT' ? {} : validSelection(menu, c.menu), drinksAlcohol: isAttending ? c.drinksAlcohol : null }))
  const householdPersons = householdRows.map(p => ({ ...p, menu: p.ageGroup === 'INFANT' ? {} : validSelection(menu, p.menu), drinksAlcohol: p.isAttending ? p.drinksAlcohol : null }))
  if (isAttending && menu.length > 0) {
    const eating = invitation
      ? householdPersons.filter(p => p.isAttending)
      : [{ name, ageGroup: 'ADULT', menu: ownMenu }, ...companionRows]
    const missing = eating.find(p => p.ageGroup !== 'INFANT' && !isCompleteSelection(menu, p.menu))
    if (missing) throw new RsvpInputError(`Bitte wähle das Menü für ${missing.name || 'alle Personen'} (jeder Gang).`)
  }
  const seats = invitation ? seatsOf(householdPersons) : usesPersons ? seatsOf([{ isAttending, ageGroup: 'ADULT' }, ...companionRows]) : 1
  const previousSeats = seatsOf(existingPersons)

  // Neue Adresse über einen bestehenden persönlichen Link: Jede löst eine Mail aus (Verifizierung oder Bestätigung).
  // Ohne Bremse verschickte ein einziger Link Mails unseres Absenders an beliebig viele fremde Adressen (R-07). Pro
  // Link und pro IP begrenzt; neue Antworten bremst der Bot-Schutz (submitRsvp).
  if (existingParticipant && emailChanged && !(await reserve(emailChangeRules(await clientIp(), existingParticipant.id)))) {
    throw new RsvpInputError('Die E-Mail-Adresse wurde zu oft geändert. Bitte versuche es in einer Stunde noch einmal.')
  }

  // Kapazitätsprüfung & Warteliste - ausschließlich pro Termin, Gesamtkapazität und Kontingent der Kategorie, Plätze
  // pro Person (hasRoom in app/lib/tickets.ts). Ein fester Platz bleibt, solange Kategorie gleich und Personen
  // nicht mehr werden; ein Wechsel in eine volle Kategorie oder zusätzliche Personen ohne Platz werden abgelehnt,
  // statt den Platz stillschweigend gegen die Warteliste zu tauschen.
  const wasFixed = !!existingRsvp && existingRsvp.isAttending && !existingRsvp.isOnWaitlist
  let isOnWaitlist = false
  let participant!: Participant
  let savedRsvp!: Rsvp
  // Prüfen und Vergeben unter der Sperre des Termins (app/lib/event-lock.ts): Gleichzeitige Zusagen sähen sonst alle
  // „noch frei“ (R-06). Die Sperre hält, bis Antwort und Personen (zählen als Plätze) gespeichert sind.
  await withEventLock(eventId, async () => {
    if (isAttending && !shiftManaged && !(wasFixed && previousCategoryId === ticketCategoryId && seats <= previousSeats)) {
      const { limits, rsvps } = await loadCapacity(eventId)
      if (!hasRoom(limits, rsvps, ticketCategoryId, existingRsvp?.id, seats)) {
        if (wasFixed && previousCategoryId !== ticketCategoryId) {
          const label = categories.find(c => c.id === ticketCategoryId)?.label ?? ''
          throw new RsvpInputError(`Die Kategorie „${label}“ ist ausgebucht. Deine bisherige Anmeldung bleibt bestehen.`)
        }
        if (wasFixed) {
          throw new RsvpInputError(`Für ${seats} Personen ist leider kein Platz mehr frei. Deine bisherige Anmeldung bleibt bestehen.`)
        }
        isOnWaitlist = true
      }
    }

    // Verknüpfung zu einem Nutzer-Konto (GuestUser) bleibt erhalten, auch wenn gerade z.B.
    // über den alten editToken-Link geantwortet wird, ohne aktuell eingeloggt zu sein.
    const linkedGuestUserId = guestUser?.id ?? existingParticipant?.guestUserId ?? null

    // Participant-Profil anlegen/aktualisieren. Felder, die im Formular nicht vorkamen
    // (z.B. weil gerade abgesagt wird), überschreiben ein vorhandenes Profil NICHT mit null -
    // sie bleiben für andere Termine der Reihe erhalten.
    const participantData = {
      name,
      seriesId: event.seriesId,
      guestUserId: linkedGuestUserId,
      email: finalEmail,
      phone: phone ?? existingParticipant?.phone ?? null,
      dietaryOption: dietaryOption ?? existingParticipant?.dietaryOption ?? null,
      // '' = gezeigt und geleert: löschen. null = nicht angegeben: bisherige behalten.
      allergies: allergies === '' ? null : allergies ?? existingParticipant?.allergies ?? null,
    }

    if (existingParticipant) {
      participant = await prisma.participant.update({
        where: { id: existingParticipant.id },
        data: {
          ...participantData,
          // Wenn eine Verifizierung nötig ist, setzen wir den Status sofort auf false zurück
          ...(needsVerification ? {
            isVerified: false,
            verifyToken: existingParticipant.verifyToken || randomUUID()
          } : {})
        }
      })
    } else {
      participant = await prisma.participant.create({
        data: {
          ...participantData,
          editToken: randomUUID(),
          // Ein bereits verifiziertes Nutzer-Konto vererbt seinen Verifizierungsstatus direkt
          // an den neuen Participant dieser Reihe (siehe guestAlreadyVerified oben) - sonst
          // würde die Kapazitäts-/Wartelisten-Logik ihn fälschlich als unverifiziert behandeln.
          isVerified: guestAlreadyVerified,
          verifiedAt: guestAlreadyVerified ? new Date() : null,
          verifyToken: needsVerification ? randomUUID() : null
        }
      })
    }

    // Zentrales Nutzer-Profil zurückspiegeln (gilt dann sofort für alle Reihen des Kontos)
    // und die Reihen-Mitgliedschaft sicherstellen, damit der Termin in "Mein Konto" auftaucht -
    // auch wenn noch niemand ihn dort explizit hinzugefügt hat.
    if (linkedGuestUserId) {
      await prisma.guestUser.update({
        where: { id: linkedGuestUserId },
        // Nur, was diese Antwort enthielt: Wonach der Termin nicht fragt, darf im Profil nicht verloren gehen
        data: {
          name: participant.name,
          ...(phone !== null ? { phone: participant.phone } : {}),
          ...(dietaryOption !== null ? { dietaryOption: participant.dietaryOption } : {}),
          ...(allergies !== null ? { allergies: participant.allergies } : {})
        }
      })
    }
    if (guestUser && event.seriesId) {
      await prisma.guestUserSeries.upsert({
        where: { guestUserId_seriesId: { guestUserId: guestUser.id, seriesId: event.seriesId } },
        update: {},
        create: { guestUserId: guestUser.id, seriesId: event.seriesId }
      })
    }

    // Antworten auf die frei definierten Zusatzfragen (positionsbasiert, siehe formConfig.customQuestions)
    const customQuestions: string[] = event.formConfig ? (JSON.parse(event.formConfig).customQuestions || []) : []
    const customAnswers = isAttending && customQuestions.length > 0
      ? JSON.stringify(customQuestions.map((_, i) => input.customAnswers?.[i] || ''))
      : null

    const rsvpData = {
      isAttending,
      ticketCategoryId,
      amountCents,
      paymentReference,
      // Die Frist läuft ab dem festen Platz: Wer ihn behält, behält sie; sonst setzt syncPaymentDue eine neue
      // (z. B. erneute Zusage nach einer Stornierung wegen abgelaufener Frist)
      paymentDueAt: wasFixed && isAttending && !isOnWaitlist ? existingRsvp!.paymentDueAt : null,
      // Im Einladungsmodus steht Alkohol nur pro Person
      drinksAlcohol: isAttending && !invitation ? drinksAlcohol : null,
      additionalInfo: isAttending ? additionalInfo : null,
      bringingItem: isAttending ? bringingItem : null,
      declineReason: isAttending || answerMaybe ? null : declineReason,
      customAnswers,
      isOnWaitlist,
      isMaybe: answerMaybe,
      maybeRemindAt,
      // Gleicher Zeitpunkt wie bisher: eine schon verschickte Erinnerung bleibt verschickt
      maybeRemindedAt: maybeRemindAt && existingRsvp?.maybeRemindAt?.getTime() === maybeRemindAt.getTime() ? existingRsvp.maybeRemindedAt : null,
      ...(input.wichtelnOptOut !== undefined ? { wichtelnOptOut: input.wichtelnOptOut } : {}),
      ...(input.wichtelnOptIn !== undefined ? { wichtelnOptIn: input.wichtelnOptIn } : {}),
      // Rückbestätigung (app/lib/reconfirm.ts): Wer seine feste Zusage im Zeitraum selbst speichert, hat damit bestätigt.
      // Eine Absage oder die Warteliste beendet die Bestätigung, eine neue Zusage die Markierung „verfallen“.
      reconfirmedAt: isAttending && !isOnWaitlist ? existingRsvp?.reconfirmedAt ?? (reconfirmRunning(event) ? new Date() : null) : null,
      reconfirmLapsedAt: isAttending ? null : existingRsvp?.reconfirmLapsedAt ?? null
    }

    if (existingRsvp) {
      savedRsvp = await prisma.rsvp.update({
        where: { id: existingRsvp.id },
        data: rsvpData
      })
    } else {
      savedRsvp = await prisma.rsvp.create({
        data: {
          ...rsvpData,
          eventId,
          participantId: participant.id
        }
      })
    }

    // Personen der Antwort: die anmeldende (Angaben vom Participant) und ihre Begleitungen, alle neu geschrieben
    if (invitation) {
      await savePersons(savedRsvp.id, householdPersons)
    } else if (usesPersons) {
      await savePersons(savedRsvp.id, [
        { name: participant.name, ageGroup: 'ADULT', isAttending, dietaryOption: participant.dietaryOption, allergies: participant.allergies, menu: ownMenu, drinksAlcohol: isAttending ? drinksAlcohol : null },
        ...companionRows
      ])
    }
  })

  // Event-Owner per Push benachrichtigen (nur bei brandneuen Antworten, nicht bei Änderungen) - nach der Sperre
  if (!existingRsvp) {
    try {
      await sendPushToUser(event.ownerId, {
        title: isAttending ? 'Neue Zusage 🎉' : answerMaybe ? 'Neues Vielleicht 🤔' : 'Neue Absage',
        body: `${name}${companions.length > 0 ? ` (+${companions.length})` : ''} - ${event.title}`,
        url: '/admin'
      })
    } catch (error) {
      console.error("Fehler beim Push-Versand:", error)
    }
  }

  // Zahlfrist setzen bzw. entfernen, bevor die Bestätigung (mit Frist) verschickt wird
  if (amountCents) {
    await syncPaymentDue({ rsvpIds: [savedRsvp.id] })
    savedRsvp = await prisma.rsvp.findUniqueOrThrow({ where: { id: savedRsvp.id } })
  }

  // Mitbringliste: nur eine Zusage, die zählt (nicht auf der Warteliste), hält Einträge
  await syncBringClaims(savedRsvp.id, eventId, input.bringSlotIds, isAttending && !isOnWaitlist)

  // Nachrücken, wenn ein fester Platz frei wird: Absage, Wechsel der Kategorie oder weniger Personen
  // (app/lib/waitlist.ts, benachrichtigt Nachrücker und verknüpfte Tools selbst)
  if (wasFixed && (!isAttending || previousCategoryId !== ticketCategoryId || seats < previousSeats)) {
    await fillFreeSeats(eventId)
  }

  // Verknüpfte Abstimmung (falls vorhanden) über die neue Zu-/Absage informieren -
  // siehe poll-notify.ts. Läuft für jede Antwort (nicht nur neue), damit eine
  // nachträgliche Absage auch dann durchschlägt, wenn schon vorher geantwortet wurde.
  try {
    await notifyPollOfAttendanceChange(event, participant, savedRsvp.isAttending)
  } catch (error) {
    console.error("Fehler bei der Abstimmungs-Benachrichtigung:", error)
  }

  // Verknüpfte Tools (z.B. Seating) über die Änderung informieren. Läuft erst nach der Antwort (siehe
  // linked-tools-notify.ts); Nachrücker meldet fillFreeSeats selbst.
  notifyLinkedToolsOfRsvps([savedRsvp.id])

  // E-Mail Logik für den GAST
  // Bestätigung der Adresse nur wegen „Vielleicht“ (ohne Pflicht für Zusagen): eigene Mail, die Zusage-Mails unten
  // laufen davon unabhängig wie bisher
  if (participant.email && needsVerification && !(requireVerification && savedRsvp.isAttending)) {
    try {
      await sendMaybeVerificationEmail(participant, event, maybeRemindAt!)
    } catch (error) {
      console.error("Fehler beim E-Mail-Versand:", error)
    }
  }
  if (participant.email && savedRsvp.isAttending) {
    try {
      if (needsVerification && requireVerification) {
        // Schickt die Verifizierungsmail auch bei einer neuen E-Mail-Adresse im Update-Fall
        await sendVerificationEmail(participant, event)
      } else if (participant.isVerified || !requireVerification) {

        const isNewFixed = !existingRsvp && !savedRsvp.isOnWaitlist
        const isNewWaitlist = !existingRsvp && savedRsvp.isOnWaitlist

        const changedFromDeclineToFixed = existingRsvp && !existingRsvp.isAttending && !savedRsvp.isOnWaitlist
        const changedFromDeclineToWaitlist = existingRsvp && !existingRsvp.isAttending && savedRsvp.isOnWaitlist

        // Wenn man durch das Update plötzlich in einen frei gewordenen Platz gerutscht ist
        const changedFromWaitlistToFixed = existingRsvp && existingRsvp.isOnWaitlist && !savedRsvp.isOnWaitlist

        if (isNewFixed || changedFromDeclineToFixed || changedFromWaitlistToFixed) {
          if (await shouldSuppressConfirmationEmail(participant)) {
            await sendConfirmationPush(event, participant)
          } else {
            await sendConfirmationEmail(participant, savedRsvp, event)
          }
        } else if (isNewWaitlist || changedFromDeclineToWaitlist) {
          await sendWaitlistEmail(participant, savedRsvp, event)
        }
      }
    } catch (error) {
      console.error("Fehler beim E-Mail-Versand:", error)
    }
  }

  revalidatePath(`/${event.slug}`)
  if (event.series) revalidatePath(`/reihe/${event.series.slug}`)
  revalidatePath('/admin', 'layout')

  // Einlass-QR-Code für die Erfolgsseite - nur für einen bestätigten, festen Platz
  // und nur, wenn der Check-in für diesen Termin aktiviert ist
  const qrCode = event.enableCheckin && savedRsvp.isAttending && !savedRsvp.isOnWaitlist
    ? await generateCheckinQrDataUrl(savedRsvp.id)
    : null

  // "Sitzplatz wählen" auf der Erfolgsseite - nur für eine Zusage, die bei Seating zählt
  const canChooseSeat = !!seatingLinkOf(event) && isSeatingConfirmed(savedRsvp, participant, requireVerification, event.seatingRequiresPayment)
  // ...oder erst nach Zahlungseingang (Event.seatingRequiresPayment) - dann ein Hinweis statt des Knopfs
  const seatAfterPayment = !!seatingLinkOf(event) && !canChooseSeat && isSeatingConfirmed(savedRsvp, participant, requireVerification, false)
  // "Zeitplan" ebenso - nur für eine Zusage, die dort zählt
  const canOpenTimeline = !!timelineLinkOf(event) && isTimelineConfirmed(savedRsvp, participant, requireVerification)

  // Zahlungsdaten (Betrag, IBAN, Verwendungszweck, GiroCode) für die Erfolgsseite
  const payment = await paymentInfoOf({ ...savedRsvp, ticketCategory: categories.find(c => c.id === savedRsvp.ticketCategoryId) ?? null }, event)

  return {
    editToken: participant.editToken,
    payment,
    needsVerification,
    isOnWaitlist: savedRsvp.isOnWaitlist,
    isMaybe: answerMaybe,
    maybeRemindAt: maybeRemindAt?.toISOString() ?? null,
    qrCode,
    canChooseSeat,
    seatAfterPayment,
    canOpenTimeline,
    // Antwort ohne Konto: lässt sich in "Mein Konto" speichern (app/lib/save-answer.ts)
    canSaveToAccount: !participant.guestUserId && !event.inviteOnly
  }}

/**
 * Ersetzt die Personen einer Antwort (Position = Reihenfolge) samt Menüwahl. `menu` muss schon geprüft sein
 * (validSelection): nur Gänge dieses Termins.
 */
export async function savePersons(
  rsvpId: string,
  persons: readonly { name: string | null; ageGroup: string; isAttending: boolean; isMaybe?: boolean; dietaryOption: string | null; allergies: string | null; menu?: MenuSelection; drinksAlcohol?: boolean | null; invitationPersonId?: string | null }[]
) {
  // Einlass bleibt bei einer Änderung erhalten (app/lib/checkin.ts): eingeladene Personen über ihre Einladung,
  // sonst über die Position - solange die Person weiter zusagt. Hatte die Antwort noch keine Personen, gilt ihr
  // eigener Haken für die anmeldende Person.
  const [rows, rsvp] = await Promise.all([
    prisma.rsvpPerson.findMany({ where: { rsvpId }, select: { position: true, invitationPersonId: true, checkedInAt: true, leftAt: true } }),
    prisma.rsvp.findUniqueOrThrow({ where: { id: rsvpId }, select: { checkedInAt: true, hasAttended: true, leftAt: true } })
  ])
  const previous = rows.length > 0 ? rows.filter(r => r.checkedInAt) : rsvp.hasAttended ? [{ position: 0, invitationPersonId: null, checkedInAt: rsvp.checkedInAt ?? new Date(), leftAt: rsvp.leftAt }] : []
  // Mit Kommen und Gehen (Idee L7) bleibt auch "gegangen um" erhalten
  const checkin = (p: (typeof persons)[number], position: number) => {
    if (!p.isAttending) return { checkedInAt: null, leftAt: null }
    const match = p.invitationPersonId ? previous.find(x => x.invitationPersonId === p.invitationPersonId) : previous.find(x => !x.invitationPersonId && x.position === position)
    return { checkedInAt: match?.checkedInAt ?? null, leftAt: match?.leftAt ?? null }
  }
  await prisma.$transaction([
    prisma.rsvpPerson.deleteMany({ where: { rsvpId } }),
    ...persons.map(({ menu = {}, ...p }, position) => prisma.rsvpPerson.create({
      data: {
        rsvpId, position, ...p, drinksAlcohol: alcoholFor(p.ageGroup, p.drinksAlcohol), ...checkin(p, position),
        menuChoices: { create: Object.entries(menu).map(([courseId, option]) => ({ courseId, option })) }
      }
    }))
  ])
  if (previous.length > 0) await syncRsvpCheckin(rsvpId)
}
