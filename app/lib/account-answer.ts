// app/lib/account-answer.ts
import type { Event, EventSeries, GuestUser, Participant, Rsvp } from '@prisma/client'
import { ANSWER_LIMITS, checkAnswer, type AnswerField, type AnswerForm, type AnswerOption, type AnswerResult, type AnswerRow, type AnswerSimpleField, type AnswerValues } from 'suite-kit'
import { loadAccountEvents } from './account-events'
import { accountLink, eventPath } from './account-link'
import { findAccountParticipant } from './account-participant'
import { bringSlotsForForm } from './bring-list'
import { customQuestionsOf, storedCustomAnswers } from './custom-answers'
import { DATE_PENDING_TEXT } from './event-date'
import { guestPersons } from './guest-persons'
import type { StoredToolLink } from './linked-tools'
import { formatMaybeTime, maybeForForm } from './maybe'
import type { MenuCourseForForm, MenuSelection } from './menu'
import { formatEuro } from './payment-state'
import { AGE_GROUPS, AGE_GROUP_LABEL, cleanCompanion, DIET_OPTIONS, type CompanionInput } from './persons'
import { prisma } from './prisma'
import { deadlinePassed, formatDeadline, parseBerlinDateTime } from './rsvp-deadline'
import { RSVP_LIMITS } from './rsvp-input'
import { performRsvpSubmission, RsvpInputError } from './rsvp-submission'
import { ticketCategoriesForForm } from './tickets'
import { wichtelnLinkOf } from './wichteln'

/**
 * Antworten aus dem Tool "Konto" (Android-App, Idee N17): beschreibt das Antwortformular eines Termins als Daten und nimmt
 * die ausgefüllte Antwort an. Gegenstück zu app/[slug]/rsvp-form.tsx - wer dort eine Frage ergänzt, ergänzt sie auch hier.
 * Gespeichert wird mit derselben performRsvpSubmission wie im Web und in der Client-API.
 *
 * Name und E-Mail-Adresse kommen immer aus dem Konto und stehen nicht im Formular.
 */

type AccountEvent = Event & { series: EventSeries | null; toolLinks: StoredToolLink[] }
export type Answerable = { guestUser: GuestUser; event: AccountEvent; participant: Participant | null; rsvp: Rsvp | null }

type AnswerableEvent = Pick<Event, 'inviteOnly' | 'date' | 'datePending' | 'rsvpDeadline'>

/** Geht eine Antwort über Konto? Nicht nach Frist oder Beginn, und nicht im Einladungsmodus (Haushalt, persönlicher Link). */
export function canAnswerByAccount(event: AnswerableEvent, now = new Date()): boolean {
  return !event.inviteOnly && !deadlinePassed(event, now) && (event.datePending || event.date > now)
}

/**
 * Der Termin, wenn die Person ihn unter "Mein Konto" sieht (eigene Reihe, eingeladen oder schon beantwortet) und gerade
 * beantworten kann. Damit ist auch der Zugang geprüft - eine PIN braucht es wie in der Client-API nicht noch einmal.
 */
export async function loadAnswerable(guestUser: GuestUser, eventId: string): Promise<Answerable | null> {
  const { memberships, otherEvents } = await loadAccountEvents(guestUser.id)
  const event: AccountEvent | undefined = memberships.flatMap(({ series }) => series.events.map(e => ({ ...e, series }))).find(e => e.id === eventId)
    ?? otherEvents.find(e => e.id === eventId)
  if (!event || !canAnswerByAccount(event)) return null
  const participant = await findAccountParticipant(guestUser, event)
  const rsvp = participant ? await prisma.rsvp.findUnique({ where: { eventId_participantId: { eventId, participantId: participant.id } } }) : null
  return { guestUser, event, participant, rsvp }
}

const YES = { field: 'answer', in: ['yes'] }
const options = (entries: readonly (readonly [string, string])[]): AnswerOption[] => entries.map(([value, label]) => ({ value, label }))
const yesNo = (value: boolean | null | undefined) => (typeof value === 'boolean' ? { value: String(value) } : {})
const ALCOHOL = options([['true', 'Ja'], ['false', 'Nein (nur alkoholfrei)']])
const ALLERGY_HINT = 'Freiwillig, zur Berücksichtigung bei der Verpflegung. Wir verarbeiten die Angabe nur mit deiner Einwilligung, die du durch das Ausfüllen gibst. Du kannst sie jederzeit wieder leeren.'

/** Ein Feld je Gang. `when` blendet die Wahl aus, wo niemand wählt (Absage, Kleinkind). */
function menuFields(menu: MenuCourseForForm[], selection: MenuSelection, when: AnswerSimpleField['when']): AnswerSimpleField[] {
  return menu.map(course => ({
    id: `menu_${course.id}`, type: 'choice', label: course.label, required: true, when, options: options(course.options.map(o => [o, o])),
    ...(course.options.includes(selection[course.id]) ? { value: selection[course.id] } : {})
  }))
}

function companionRow(companion: CompanionInput): AnswerRow {
  return {
    name: companion.name, age: companion.ageGroup, diet: DIET_OPTIONS.some(([value]) => value === companion.dietaryOption) ? companion.dietaryOption! : '', allergies: companion.allergies ?? '',
    ...(companion.drinksAlcohol === null ? {} : { alcohol: String(companion.drinksAlcohol) }),
    ...Object.fromEntries(Object.entries(companion.menu).map(([courseId, option]) => [`menu_${courseId}`, option]))
  }
}

export async function answerForm({ guestUser, event, participant, rsvp }: Answerable, link: { origin: string; issuer: string }): Promise<AnswerForm> {
  const config = event.formConfig ? JSON.parse(event.formConfig) : { askDiet: true, askAlcohol: true }
  const profile = participant ?? guestUser
  const [{ maxCompanions, companions, menu, ownMenu }, slots, categories] = await Promise.all([
    guestPersons(event, rsvp), bringSlotsForForm(event.id, rsvp?.id ?? null), ticketCategoriesForForm(event.id, rsvp?.id ?? null)
  ])
  const maybe = maybeForForm({ ...event, series: event.series }, rsvp)
  const shiftManaged = !!rsvp?.shiftHelperId && rsvp.isAttending
  const categoryLocked = (!!rsvp?.paidAt && !!rsvp.ticketCategoryId) || shiftManaged
  const guestList = event.series ? event.series.isGuestListVisible : event.isGuestListVisible
  const deadline = formatDeadline(event.rsvpDeadline)
  // Ein "Vielleicht", das nicht mehr geht, startet ohne Auswahl: Jetzt ist die Entscheidung fällig.
  const answer = !rsvp ? undefined : rsvp.isMaybe ? (maybe ? 'maybe' : undefined) : rsvp.isAttending ? 'yes' : 'no'

  const fields: AnswerField[] = []
  const info = (id: string, label: string, when?: AnswerSimpleField['when']) => fields.push({ id, type: 'info', label, ...(when ? { when } : {}) })
  const dietOptions = options(DIET_OPTIONS)
  const knownDiet = (value: string | null) => (DIET_OPTIONS.some(([v]) => v === value) ? { value: value! } : {})

  if (guestList) {
    info('guestlist', `Für diesen Termin ist eine öffentliche Gästeliste aktiv: Dein Name${maxCompanions > 0 ? ' und die Namen deiner Begleitungen sind' : ' ist'} für andere Gäste sichtbar, sobald du zusagst${maybe ? ' oder „vielleicht“ angibst' : ''}.`)
  }
  if (shiftManaged) info('shifts', 'Du bist über deine Schichten dabei. Absagen geht nur dort, deine übrigen Angaben kannst du hier ändern.')
  if (rsvp?.isMaybe && !maybe) info('decide', 'Du hast mit „vielleicht“ geantwortet. Jetzt ist es Zeit, dich zu entscheiden: Bitte sag zu oder ab.')
  fields.push({
    id: 'answer', type: 'choice', label: 'Bist du dabei?', required: true, ...(answer ? { value: answer } : {}),
    options: options(shiftManaged ? [['yes', 'Ja, ich komme']] : [['yes', 'Ja, ich komme'], ['no', 'Nein, leider nicht'], ...(maybe ? [['maybe', 'Vielleicht'] as const] : [])])
  })

  if (categories.length > 0) {
    const free = (c: (typeof categories)[number]) => (c.full ? 'ausgebucht, Warteliste' : c.capacity !== null ? `noch ${Math.max(c.capacity - c.taken, 0)} frei` : null)
    fields.push({
      id: 'ticket', type: 'choice', label: 'Ticket', required: true, when: YES,
      ...(rsvp?.ticketCategoryId ? { value: rsvp.ticketCategoryId } : {}),
      ...(categoryLocked ? { hint: shiftManaged ? 'Die Kategorie hängt an der Zahl deiner Schichten.' : 'Bezahlt. Die Kategorie kann nur noch die Veranstaltung ändern.' } : {}),
      options: categories.map(c => ({
        value: c.id, label: `${c.label}, ${c.priceCents > 0 ? formatEuro(c.priceCents) : 'kostenlos'}`,
        ...(free(c) ? { hint: free(c)! } : {}),
        ...(categoryLocked && c.id !== rsvp?.ticketCategoryId ? { disabled: true as const } : {})
      }))
    })
  }
  if (config.askPhone) fields.push({ id: 'phone', type: 'text', label: 'Handynummer', required: true, maxLength: RSVP_LIMITS.phone, value: profile.phone ?? '', when: YES })
  if (config.askDiet) fields.push({ id: 'diet', type: 'choice', label: 'Essenswunsch', required: true, options: dietOptions, when: YES, ...knownDiet(profile.dietaryOption) })
  if (config.askAllergies) fields.push({ id: 'allergies', type: 'text', label: 'Allergien oder Unverträglichkeiten', hint: ALLERGY_HINT, maxLength: RSVP_LIMITS.allergies, value: profile.allergies ?? '', when: YES })
  fields.push(...menuFields(menu, ownMenu, YES))
  if (maxCompanions > 0) {
    fields.push({
      id: 'companions', type: 'group', label: 'Begleitungen', hint: `Bis zu ${maxCompanions}`, max: Math.min(maxCompanions, ANSWER_LIMITS.rows), addLabel: 'Begleitung hinzufügen', when: YES,
      value: companions.map(companionRow),
      fields: [
        { id: 'name', type: 'text', label: 'Name', required: true, maxLength: 100 },
        { id: 'age', type: 'choice', label: 'Alter', required: true, value: 'ADULT', options: options(AGE_GROUPS.map(g => [g, AGE_GROUP_LABEL[g]])) },
        ...(config.askDiet ? [{ id: 'diet', type: 'choice', label: 'Essenswunsch', options: dietOptions } satisfies AnswerSimpleField] : []),
        ...(config.askAllergies ? [{ id: 'allergies', type: 'text', label: 'Allergien', maxLength: 300 } satisfies AnswerSimpleField] : []),
        ...(config.askAlcohol ? [{ id: 'alcohol', type: 'choice', label: 'Trinkt Alkohol?', required: true, options: ALCOHOL, when: { field: 'age', in: ['ADULT'] } } satisfies AnswerSimpleField] : []),
        ...menuFields(menu, {}, { field: 'age', in: ['ADULT', 'CHILD'] })
      ]
    })
  }
  if (config.askAlcohol) fields.push({ id: 'alcohol', type: 'choice', label: 'Trinkst du Alkohol?', required: true, options: ALCOHOL, when: YES, ...yesNo(rsvp?.drinksAlcohol) })
  if (slots.length > 0) {
    fields.push({
      id: 'bring', type: 'checks', label: 'Mitbringliste: Was übernimmst du?', when: YES, value: slots.filter(s => s.mine).map(s => s.id),
      options: slots.map(s => ({ value: s.id, label: s.label, hint: `${s.claimed} von ${s.quantity} vergeben`, ...(s.claimed >= s.quantity && !s.mine ? { disabled: true as const } : {}) }))
    })
  }
  if (wichtelnLinkOf(event)) {
    const joined = event.wichtelnDirectJoin ? !!rsvp?.wichtelnOptIn : !rsvp?.wichtelnOptOut
    fields.push({
      id: 'wichteln', type: 'checks', label: 'Wichteln', when: YES, value: joined ? ['join'] : [],
      options: [{
        value: 'join', label: 'Beim Wichteln mitmachen',
        hint: event.wichtelnDirectJoin
          ? 'Mit Häkchen bist du dabei und bekommst eine Mail mit deinem persönlichen Link. Schon dabei und doch keine Lust? Dann tritt bitte dort über deinen Link aus.'
          : 'Du bekommst eine Einladung per Mail und entscheidest dort. Schon dabei? Dann tritt bitte dort über deinen persönlichen Link aus.'
      }]
    })
  }
  if (config.askBringingItem) fields.push({ id: 'item', type: 'text', label: 'Bringst du etwas mit?', maxLength: RSVP_LIMITS.text, value: rsvp?.bringingItem ?? '', when: YES })
  const custom = storedCustomAnswers(rsvp?.customAnswers ?? null)
  customQuestionsOf(event.formConfig).forEach((question, i) => fields.push({ id: `custom_${i}`, type: 'text', label: question.slice(0, ANSWER_LIMITS.label), maxLength: RSVP_LIMITS.text, value: custom[i] ?? '', when: YES }))
  fields.push({ id: 'note', type: 'text', multiline: true, label: 'Sonstige Anmerkungen', maxLength: RSVP_LIMITS.text, value: rsvp?.additionalInfo ?? '', when: YES })

  if (maybe) {
    const when = { field: 'answer', in: ['maybe'] }
    info('maybe', [
      '„Vielleicht“ zählt erst einmal als Absage. Wir erinnern dich zum gewählten Zeitpunkt per Mail, dich zu entscheiden.',
      maybe.cutoff && `Wer bis ${maybe.cutoff} nicht zu- oder absagt, gilt als abgesagt.`,
      rsvp?.isAttending && `Damit gibst du deinen Platz${rsvp.isOnWaitlist ? ' auf der Warteliste' : ''} frei.`,
      maybe.capacity && 'Die Plätze sind begrenzt: Ist der Termin voll, wenn du zusagst, kommst du auf die Warteliste.'
    ].filter(Boolean).join(' '), when)
    fields.push({ id: 'remind', type: 'datetime', label: 'Erinnere mich am', hint: 'Zur vollen Stunde', required: true, when, value: maybe.value, min: maybe.min, ...(maybe.max ? { max: maybe.max } : {}) })
  }
  const NO = { field: 'answer', in: ['no'] }
  if (rsvp?.paidAt && !rsvp.refundedAt) info('paid', 'Du hast bereits bezahlt. Wenn du absagst, klärt die Veranstaltung die Erstattung mit dir.', NO)
  fields.push({ id: 'reason', type: 'text', multiline: true, label: 'Warum klappt es leider nicht?', maxLength: RSVP_LIMITS.text, value: rsvp?.declineReason ?? '', when: NO })

  const detail = [event.series?.title, event.datePending && DATE_PENDING_TEXT, event.location, deadline && `Antwort bis ${deadline}`].filter(Boolean).join(' · ')
  return {
    version: 1, title: event.title, ...(detail ? { detail } : {}), ...(event.datePending ? {} : { at: event.date.toISOString() }),
    url: accountLink(link, eventPath(event)), submitLabel: rsvp ? 'Änderungen speichern' : 'Antwort absenden', fields
  }
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const boolOf = (value: unknown): boolean | null => (value === 'true' ? true : value === 'false' ? false : null)
const menuOfRow = (row: Record<string, unknown>): MenuSelection =>
  Object.fromEntries(Object.entries(row).flatMap(([id, value]) => (id.startsWith('menu_') && typeof value === 'string' && value ? [[id.slice(5), value]] : [])))

/** Prüft die Angaben gegen das aktuelle Formular und speichert sie. */
export async function saveAccountAnswer(target: Answerable, sent: AnswerValues, link: { origin: string; issuer: string }): Promise<AnswerResult> {
  const { guestUser, event } = target
  const form = await answerForm(target, link)
  const checked = checkAnswer(form, sent)
  if (!checked.ok) return { version: 1, ok: false, error: checked.error }
  const { values } = checked
  const isAttending = values.answer === 'yes'
  const isMaybe = values.answer === 'maybe'
  const joined = Array.isArray(values.wichteln) ? (values.wichteln as string[]).includes('join') : null
  const hasField = (prefix: string) => form.fields.some(f => f.id.startsWith(prefix))

  let result
  try {
    result = await performRsvpSubmission({
      eventId: event.id,
      editToken: null,
      skipPinCheck: true, // Zugang ist in loadAnswerable geprüft
      name: guestUser.name,
      emailInput: guestUser.email,
      isAttending,
      isMaybe,
      maybeRemindAt: isMaybe ? parseBerlinDateTime(String(values.remind)) : null,
      // Nicht gezeigte Felder (Absage, nicht gefragt) sind null: Das Profil bleibt, wie es ist.
      phone: textOf(values.phone),
      dietaryOption: textOf(values.diet),
      // Bewusst geleert heißt gelöscht (Einwilligung widerrufen), nicht "unverändert"
      allergies: typeof values.allergies === 'string' ? values.allergies : null,
      drinksAlcohol: boolOf(values.alcohol),
      additionalInfo: textOf(values.note),
      declineReason: textOf(values.reason),
      bringingItem: textOf(values.item),
      customAnswers: customQuestionsOf(event.formConfig).map((_, i) => textOf(values[`custom_${i}`]) ?? ''),
      companions: isAttending && Array.isArray(values.companions)
        ? (values.companions as AnswerRow[])
            .map(row => cleanCompanion({ name: row.name, ageGroup: row.age, dietaryOption: row.diet, allergies: row.allergies, drinksAlcohol: row.alcohol, menu: menuOfRow(row) }))
            .filter(companion => companion !== null)
        : undefined,
      menu: isAttending && hasField('menu_') ? menuOfRow(values) : undefined,
      bringSlotIds: isAttending && Array.isArray(values.bring) ? (values.bring as string[]) : undefined,
      ticketCategoryId: textOf(values.ticket) ?? undefined,
      ...(joined === null ? {} : { wichtelnOptOut: !joined, wichtelnOptIn: event.wichtelnDirectJoin && joined })
    }, guestUser)
  } catch (error) {
    if (error instanceof RsvpInputError) return { version: 1, ok: false, error: error.message }
    throw error
  }

  const more = (label: string) => ({ link: { label, url: form.url } })
  if (result.isMaybe) {
    const remindAt = result.maybeRemindAt ? ` am ${formatMaybeTime(new Date(result.maybeRemindAt))}` : ''
    return { version: 1, ok: true, title: 'Notiert: vielleicht', detail: `Wir erinnern dich${remindAt}, dich zu entscheiden.` }
  }
  if (!isAttending) return { version: 1, ok: true, title: 'Schade, dass du nicht dabei bist', detail: 'Deine Absage ist gespeichert.' }
  if (result.isOnWaitlist) {
    return { version: 1, ok: true, title: 'Du stehst auf der Warteliste', detail: 'Der Termin ist gerade ausgebucht. Wird ein Platz frei, rückst du automatisch nach und wir sagen dir Bescheid.' }
  }
  if (result.payment?.state === 'open' || result.payment?.state === 'overdue') return { version: 1, ok: true, title: 'Danke für deine Zusage', detail: 'Es ist noch etwas zu bezahlen. Betrag und Überweisungsdaten stehen auf der Seite des Termins.', ...more('Zur Zahlung') }
  if (result.canChooseSeat) return { version: 1, ok: true, title: 'Danke für deine Zusage', detail: 'Du kannst jetzt deinen Sitzplatz wählen.', ...more('Sitzplatz wählen') }
  if (result.qrCode) return { version: 1, ok: true, title: 'Danke für deine Zusage', detail: 'Deinen QR-Code für den Einlass findest du auf der Seite des Termins.', ...more('Zum QR-Code') }
  return { version: 1, ok: true, title: 'Danke für deine Zusage', detail: 'Deine Antwort ist gespeichert.' }
}
