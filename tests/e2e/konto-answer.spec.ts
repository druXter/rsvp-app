import type { Server } from 'node:http'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { parseAnswerForm, parseAnswerResult, parseOverviewResponse, type AnswerForm, type AnswerValues } from 'suite-kit'
import type { Event } from '@prisma/client'
import { BASE_URL, KONTO_BASE_URL, KONTO_ISSUER, TEST_WICHTELN_BASE_URL, UNREACHABLE_IDP } from '../../playwright.config'
import { createAccount, createEvent, createGuestUser, createRsvp, createSeries, createTermin, linkTool, prisma, unique } from './helpers'
import { answerRequest, overviewRequest, startKonto } from './konto-server'

// Antworten aus dem Tool "Konto" (Android-App, app/lib/account-answer.ts): Formular als Daten, Prüfung der Angaben und vor
// allem, wer was beantworten darf.
test.use({ baseURL: KONTO_BASE_URL })

let servers: Server[] = []
test.beforeAll(async () => { servers = await startKonto() })
test.afterAll(async () => { await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))) })

const DAY = 24 * 60 * 60 * 1000

async function person(data: { allergies?: string; dietaryOption?: string } = {}) {
  const guest = await createGuestUser({ password: null })
  if (Object.keys(data).length) await prisma.guestUser.update({ where: { id: guest.id }, data })
  const sub = 'sub-' + unique()
  await prisma.guestIdentity.create({ data: { issuer: KONTO_ISSUER, subject: sub, guestUserId: guest.id } })
  return { guest, sub }
}
const invite = (guestUserId: string, event: Event) => prisma.guestUserEvent.create({ data: { guestUserId, eventId: event.id } })
const post = (request: APIRequestContext, body: string, base = KONTO_BASE_URL) =>
  request.post(`${base}/api/suite/answer`, { data: body, headers: { 'Content-Type': 'text/plain' } })
async function form(request: APIRequestContext, sub: string, event: Event): Promise<AnswerForm> {
  const response = await post(request, answerRequest(sub, { action: 'form', item: event.id }))
  expect(response.status()).toBe(200)
  expect(response.headers()['cache-control']).toBe('no-store')
  // Mit der Prüfung, die auch Konto anwendet
  const parsed = parseAnswerForm(await response.json(), KONTO_BASE_URL)
  expect(parsed).not.toBeNull()
  return parsed!
}
async function submit(request: APIRequestContext, sub: string, event: Event, values: AnswerValues) {
  const response = await post(request, answerRequest(sub, { action: 'submit', item: event.id, values }))
  expect(response.status()).toBe(200)
  return parseAnswerResult(await response.json(), KONTO_BASE_URL)!
}
const rsvpOf = (guestUserId: string, event: Event) => prisma.rsvp.findFirst({
  where: { eventId: event.id, participant: { guestUserId } },
  include: { participant: true, persons: { orderBy: { position: 'asc' }, include: { menuChoices: true } }, bringClaims: true }
})
const ids = (f: AnswerForm) => f.fields.map(field => field.id)
const field = (f: AnswerForm, id: string) => f.fields.find(x => x.id === id) as Record<string, unknown> | undefined

test('einfacher Termin: zusagen, ändern, absagen', async ({ request }) => {
  const { guest, sub } = await person({ dietaryOption: 'Vegan', allergies: 'Nüsse' })
  const event = await createEvent(await createAccount(), { title: 'Spieleabend', location: 'Küche' })
  await invite(guest.id, event)
  const items = parseOverviewResponse(await (await request.post('/api/suite/overview', { data: overviewRequest(sub), headers: { 'Content-Type': 'text/plain' } })).json(), KONTO_BASE_URL)!
  expect(items).toMatchObject([{ title: 'Spieleabend', todo: true, answer: event.id }])

  const first = await form(request, sub, event)
  expect(first).toMatchObject({ title: 'Spieleabend', detail: 'Küche', submitLabel: 'Antwort absenden', at: event.date.toISOString() })
  expect(ids(first)).toEqual(['answer', 'note', 'reason'])
  expect(field(first, 'answer')!.value).toBeUndefined()

  expect(await submit(request, sub, event, { answer: 'yes', note: 'Zeile 1\nZeile 2', reason: 'zählt nicht' })).toMatchObject({ ok: true, title: 'Danke für deine Zusage' })
  const saved = (await rsvpOf(guest.id, event))!
  expect(saved).toMatchObject({ isAttending: true, additionalInfo: 'Zeile 1\nZeile 2', declineReason: null })
  expect(saved.participant).toMatchObject({ name: guest.name, email: guest.email, isVerified: true })
  // Der Termin fragt nicht danach: Die Veranstaltung erfährt es nicht, das Profil behält es
  expect(saved.participant).toMatchObject({ dietaryOption: null, allergies: null })
  expect(await prisma.guestUser.findUnique({ where: { id: guest.id } })).toMatchObject({ dietaryOption: 'Vegan', allergies: 'Nüsse' })

  const second = await form(request, sub, event)
  expect(second.submitLabel).toBe('Änderungen speichern')
  expect(field(second, 'answer')!.value).toBe('yes')
  expect(await submit(request, sub, event, { answer: 'no', reason: 'Urlaub' })).toMatchObject({ ok: true, detail: 'Deine Absage ist gespeichert.' })
  expect(await rsvpOf(guest.id, event)).toMatchObject({ id: saved.id, isAttending: false, declineReason: 'Urlaub', additionalInfo: null })
  expect(await prisma.rsvp.count({ where: { eventId: event.id } })).toBe(1)
})

test('alles, was das Web-Formular fragt: Profil, Menü, Begleitungen, Mitbringen, Zusatzfragen, Wichteln', async ({ request }) => {
  const { guest, sub } = await person({ dietaryOption: 'Vegan', allergies: 'Nüsse' })
  const event = await createEvent(await createAccount(), {
    isGuestListVisible: true, maxCompanions: 2, wichtelnDirectJoin: true,
    formConfig: JSON.stringify({ askEmail: true, askPhone: true, askDiet: true, askAllergies: true, askAlcohol: true, askBringingItem: true, customQuestions: ['Schlafplatz?', 'Musikwunsch?'] })
  })
  await linkTool(event, 'wichteln', `${TEST_WICHTELN_BASE_URL}/rsvp/cmwichteln${unique()}`)
  await invite(guest.id, event)
  const course = await prisma.menuCourse.create({ data: { eventId: event.id, position: 0, label: 'Hauptgang', options: '["Fisch","Pilze"]' } })
  const [salad, bread] = await Promise.all([['Salat', 1], ['Brot', 1]].map(([label, quantity], position) => prisma.bringSlot.create({ data: { eventId: event.id, label: label as string, quantity: quantity as number, position } })))
  const { rsvp: other } = await createRsvp(event)
  await prisma.bringClaim.create({ data: { slotId: bread.id, rsvpId: other.id } })

  const f = await form(request, sub, event)
  const menu = `menu_${course.id}`
  expect(ids(f)).toEqual(['guestlist', 'answer', 'phone', 'diet', 'allergies', menu, 'companions', 'alcohol', 'bring', 'wichteln', 'item', 'custom_0', 'custom_1', 'note', 'reason'])
  expect(field(f, 'diet')!.value).toBe('Vegan')
  expect(field(f, 'allergies')!.value).toBe('Nüsse')
  expect(field(f, 'bring')!.options).toMatchObject([{ label: 'Salat' }, { label: 'Brot', disabled: true }])
  expect(field(f, 'guestlist')!.label).toContain('Gästeliste ist für andere Gäste sichtbar')
  expect(field(f, 'reason')!.hint).toContain('sehen auch andere Gäste')

  const good: AnswerValues = {
    answer: 'yes', phone: '0151 1', diet: 'Vegetarisch', allergies: 'Laktose', [menu]: 'Pilze', alcohol: 'false', bring: [salad.id], wichteln: ['join'], item: 'Kuchen', custom_0: 'ja', custom_1: '',
    companions: [{ name: 'Eva', age: 'ADULT', diet: 'Vegan', allergies: '', alcohol: 'true', [menu]: 'Fisch' }, { name: 'Leo', age: 'INFANT', diet: '', alcohol: 'true', [menu]: 'Fisch' }]
  }
  const errors: [AnswerValues, string][] = [
    [{ ...good, phone: '' }, 'Handynummer'], [{ ...good, alcohol: '' }, 'Trinkst du Alkohol?'], [{ ...good, [menu]: 'Steak' }, 'Hauptgang'],
    [{ ...good, bring: [bread.id] }, 'Mitbringliste'], [{ ...good, companions: [{ name: 'Eva', age: 'ADULT', [menu]: 'Fisch' }] }, 'Trinkt Alkohol?'],
    [{ ...good, companions: [1, 2, 3].map(n => ({ name: `P${n}`, age: 'INFANT' })) }, 'höchstens 2']
  ]
  for (const [values, message] of errors) {
    const result = await submit(request, sub, event, values)
    expect(result.ok === false && result.error, message).toContain(message)
  }
  expect(await rsvpOf(guest.id, event)).toBeNull()

  expect((await submit(request, sub, event, good)).ok).toBe(true)
  const saved = (await rsvpOf(guest.id, event))!
  expect(saved).toMatchObject({ isAttending: true, drinksAlcohol: false, bringingItem: 'Kuchen', customAnswers: '["ja",""]', wichtelnOptIn: true, wichtelnOptOut: false })
  expect(saved.participant).toMatchObject({ phone: '0151 1', dietaryOption: 'Vegetarisch', allergies: 'Laktose' })
  expect(saved.persons.map(p => [p.name, p.ageGroup, p.drinksAlcohol, p.menuChoices.map(c => c.option).join()])).toEqual([
    [guest.name, 'ADULT', false, 'Pilze'], ['Eva', 'ADULT', true, 'Fisch'], ['Leo', 'INFANT', null, '']
  ])
  expect(saved.bringClaims.map(c => c.slotId)).toEqual([salad.id])

  // Gespeichertes kommt vorausgefüllt zurück und lässt sich unverändert wieder speichern.
  const again = await form(request, sub, event)
  const values = Object.fromEntries(again.fields.flatMap(x => ('value' in x && x.value !== undefined ? [[x.id, x.value]] : []))) as AnswerValues
  expect((await submit(request, sub, event, values)).ok).toBe(true)
  expect((await rsvpOf(guest.id, event))!.persons).toHaveLength(3)

  // Geleerte Allergien sind gelöscht, auch im Profil. Eine Absage lässt das Profil in Ruhe.
  expect((await submit(request, sub, event, { ...values, allergies: '' })).ok).toBe(true)
  expect(await prisma.guestUser.findUnique({ where: { id: guest.id } })).toMatchObject({ allergies: null, dietaryOption: 'Vegetarisch', phone: '0151 1' })
  expect((await submit(request, sub, event, { answer: 'no' })).ok).toBe(true)
  expect(await prisma.guestUser.findUnique({ where: { id: guest.id } })).toMatchObject({ dietaryOption: 'Vegetarisch', phone: '0151 1' })
})

test('Tickets, Warteliste, Zahlung und „Vielleicht“', async ({ request }) => {
  const { guest, sub } = await person()
  const owner = await createAccount()
  const event = await createEvent(owner, { maxCapacity: 1, allowMaybe: true, paymentRecipient: 'Verein', paymentIban: 'DE02120300000000202051' })
  await invite(guest.id, event)
  const [paid, free] = await Promise.all([['Normal', 1200], ['Helfer', 0]].map(([label, priceCents], position) => prisma.ticketCategory.create({ data: { eventId: event.id, label: label as string, priceCents: priceCents as number, position } })))
  const f = await form(request, sub, event)
  expect(field(f, 'ticket')!.options).toMatchObject([{ value: paid.id, label: expect.stringContaining('12,00') }, { value: free.id, label: 'Helfer, kostenlos' }])

  const remind = field(f, 'remind')!
  expect(await submit(request, sub, event, { answer: 'maybe', remind: '2020-01-01T10:00' })).toMatchObject({ ok: false })
  expect(await submit(request, sub, event, { answer: 'maybe', remind: remind.value as string })).toMatchObject({ ok: true, title: 'Notiert: vielleicht' })
  expect(await rsvpOf(guest.id, event)).toMatchObject({ isAttending: false, isMaybe: true })
  expect(field(await form(request, sub, event), 'answer')!.value).toBe('maybe')

  expect(await submit(request, sub, event, { answer: 'yes' })).toMatchObject({ ok: false, error: 'Bitte ausfüllen: Ticket' })
  const result = await submit(request, sub, event, { answer: 'yes', ticket: paid.id })
  expect(result).toMatchObject({ ok: true, link: { label: 'Zur Zahlung', url: f.url } })
  await prisma.rsvp.updateMany({ where: { eventId: event.id }, data: { paidAt: new Date(), paymentMethod: 'TRANSFER' } })
  const locked = await form(request, sub, event)
  expect(field(locked, 'ticket')!.options).toMatchObject([{ value: paid.id }, { value: free.id, disabled: true }])
  expect(ids(locked)).toContain('paid')
  expect(await submit(request, sub, event, { answer: 'yes', ticket: free.id })).toMatchObject({ ok: false })

  const late = await person()
  await invite(late.guest.id, event)
  expect(await submit(request, late.sub, event, { answer: 'yes', ticket: free.id })).toMatchObject({ ok: true, title: 'Du stehst auf der Warteliste' })
  expect(await rsvpOf(late.guest.id, event)).toMatchObject({ isOnWaitlist: true })
})

test('beantworten geht nur, was die Person selbst sieht, und nur rechtzeitig', async ({ request }) => {
  const { guest, sub } = await person()
  const owner = await createAccount()
  const series = await createSeries(owner, { eventPin: '1234', requireGuestUser: true })
  const member = await createTermin(series)
  const foreignSeries = await createTermin(await createSeries(owner))
  const status = async (event: { id: string }, who = sub) => {
    const codes = await Promise.all([post(request, answerRequest(who, { action: 'form', item: event.id })), post(request, answerRequest(who, { action: 'submit', item: event.id, values: { answer: 'yes' } }))])
    expect(codes[0].status()).toBe(codes[1].status())
    return codes[0].status()
  }
  expect(await status(member)).toBe(404)
  await prisma.guestUserSeries.create({ data: { guestUserId: guest.id, seriesId: series.id } })
  expect(await status(member)).toBe(200) // Positivkontrolle, trotz PIN: Mitglied

  const invited = async (data: Partial<Event>) => { const event = await createEvent(owner, data); await invite(guest.id, event); return event }
  const hidden = await invited({})
  await prisma.guestUserEvent.updateMany({ where: { eventId: hidden.id }, data: { hiddenAt: new Date() } })
  const denied = {
    'fremder Termin': await createEvent(owner), 'fremde Reihe': foreignSeries, 'ausgeblendet': hidden, 'gibt es nicht': { id: 'cmgibtesnicht' },
    'vorbei': await invited({ date: new Date(Date.now() - 60_000) }), 'Frist abgelaufen': await invited({ rsvpDeadline: new Date(Date.now() - 60_000) }),
    'Einladungsmodus': await invited({ inviteOnly: true })
  }
  for (const [label, event] of Object.entries(denied)) expect(await status(event), label).toBe(404)
  expect(await status(member, 'niemand')).toBe(404)
  expect(await prisma.rsvp.count({ where: { eventId: { in: Object.values(denied).map(e => e.id) } } })).toBe(0)
  // Ohne festes Datum ist `date` nur ein Platzhalter
  expect(await status(await invited({ datePending: true, date: new Date(Date.now() - DAY) }))).toBe(200)

  // Zwei Personen, ein Termin: jede sieht und ändert nur ihre Antwort
  const second = await person()
  await prisma.guestUserSeries.create({ data: { guestUserId: second.guest.id, seriesId: series.id } })
  await submit(request, sub, member, { answer: 'no', reason: 'Privates' })
  expect(JSON.stringify(await form(request, second.sub, member))).not.toMatch(/Privates|editToken/)
  await submit(request, second.sub, member, { answer: 'yes' })
  expect(await rsvpOf(guest.id, member)).toMatchObject({ isAttending: false })

  // Unbestätigtes Konto
  await prisma.guestUser.update({ where: { id: second.guest.id }, data: { isVerified: false } })
  expect(await status(member, second.sub)).toBe(404)
})

test('nur gültig signierte Anfragen von Konto', async ({ request }) => {
  const { guest, sub } = await person()
  const event = await createEvent(await createAccount())
  await invite(guest.id, event)
  const good = { action: 'submit', item: event.id, values: { answer: 'yes' } } as const
  const [head, , signature] = answerRequest(sub, good).split('.')
  const forged = Buffer.from(JSON.stringify({ iss: KONTO_ISSUER, aud: KONTO_BASE_URL, sub, nonce: 'answer', ...good, iat: 1, exp: 2 })).toString('base64url')
  for (const bad of ['', 'unfug', `${head}.${forged}.${signature}`, overviewRequest(sub), answerRequest(sub, good, { audience: 'http://localhost:2999' }), answerRequest(sub, good, { issuer: UNREACHABLE_IDP })]) {
    expect((await post(request, bad)).status()).toBe(401)
  }
  expect((await post(request, 'x'.repeat(60_001))).status()).toBe(400)
  expect((await post(request, answerRequest(sub, good), BASE_URL)).status()).toBe(401) // Instanz ohne Anbieter
  expect(await rsvpOf(guest.id, event)).toBeNull()
  // Umgekehrt ist eine Antwort-Anfrage keine Übersichts-Anfrage
  expect((await request.post('/api/suite/overview', { data: answerRequest(sub, { action: 'form', item: event.id }), headers: { 'Content-Type': 'text/plain' } })).status()).toBe(401)
  expect((await submit(request, sub, event, good.values)).ok).toBe(true)
})

test('Einzelheiten für die Terminseite der App: Ort, eigene Angaben, Einlass-Code - nur auf Wunsch', async ({ request }) => {
  const { guest, sub } = await person({ dietaryOption: 'Vegan', allergies: 'Nüsse' })
  const read = async (details = true) => {
    const response = await request.post('/api/suite/overview', { data: overviewRequest(sub, { details }), headers: { 'Content-Type': 'text/plain' } })
    const body = await response.text()
    // Allergien und Namen anderer legt die App nicht auf dem Gerät ab
    for (const secret of ['Nüsse', 'Laktose', 'Eva']) expect(body).not.toContain(secret)
    return { body, items: parseOverviewResponse(JSON.parse(body), KONTO_BASE_URL)! }
  }
  const event = await createEvent(await createAccount(), {
    title: 'Winterball', location: 'Hütte, Waldweg 1', description: 'Einlass ab 19 Uhr\nBitte warm anziehen', duration: 5, enableCheckin: true, maxCompanions: 2,
    formConfig: JSON.stringify({ askDiet: true, askAllergies: true, askBringingItem: true })
  })
  await invite(guest.id, event)

  // Noch ohne Antwort: nur, was auch auf der Seite des Termins steht
  const end = new Date(event.date.getTime() + 5 * 60 * 60 * 1000).toISOString()
  const base = { end, place: 'Hütte, Waldweg 1', about: 'Einlass ab 19 Uhr\nBitte warm anziehen' }
  expect((await read()).items[0].more).toEqual(base)
  const plain = await read(false)
  expect(plain.items).toMatchObject([{ title: 'Winterball', todo: true }])
  expect(plain.body).not.toContain('Waldweg')

  expect((await submit(request, sub, event, { answer: 'yes', diet: 'Vegan', allergies: 'Nüsse', item: 'Punsch', companions: [{ name: 'Eva', age: 'ADULT', diet: 'Vegetarisch', allergies: 'Laktose' }] })).ok).toBe(true)
  const saved = (await rsvpOf(guest.id, event))!
  const category = await prisma.ticketCategory.create({ data: { eventId: event.id, label: 'Studierende', priceCents: 2500, position: 0 } })
  const update = (data: Parameters<typeof prisma.rsvp.update>[0]['data']) => prisma.rsvp.update({ where: { id: saved.id }, data })
  await update({ ticketCategoryId: category.id, amountCents: 2500, paymentDueAt: new Date('2027-05-01T10:00:00Z'), seatingLabel: 'Tisch 7' })
  const pass = { code: `${KONTO_BASE_URL}/admin/checkin/${saved.id}`, hint: 'Gilt für 2 Personen' }
  const first = (await read()).items[0].more!
  expect(first).toMatchObject({ ...base, pass })
  expect(first.facts!.map(f => [f.label, f.value.replace(/\u00a0/g, ' ')])).toEqual([
    ['Ticket', 'Studierende'], ['Noch zu bezahlen', '25,00 € bis 01.05.2027'], ['Begleitungen', '1'], ['Essenswunsch', 'Vegan'], ['Du bringst mit', 'Punsch'], ['Sitzplatz', 'Tisch 7']
  ])
  expect((await read(false)).body).not.toContain('checkin')

  await update({ paidAt: new Date() })
  expect((await read()).items[0].more!.facts).toContainEqual({ label: 'Bezahlung', value: 'Bezahlt' })

  // Kein Code ohne festen Platz, ohne bestätigte Adresse, ohne Einlass oder nach einer Absage
  await update({ isOnWaitlist: true })
  const waiting = (await read()).items[0].more!
  expect(waiting.pass).toBeUndefined()
  expect(waiting.facts!.map(f => f.label)).not.toContain('Sitzplatz')
  await update({ isOnWaitlist: false })
  await prisma.event.update({ where: { id: event.id }, data: { requireVerification: true } })
  await prisma.participant.update({ where: { id: saved.participantId }, data: { isVerified: false } })
  expect((await read()).items[0].more!.pass).toBeUndefined()
  await prisma.participant.update({ where: { id: saved.participantId }, data: { isVerified: true } })
  expect((await read()).items[0].more!.pass).toEqual(pass)
  await prisma.event.update({ where: { id: event.id }, data: { enableCheckin: false } })
  expect((await read()).items[0].more!.pass).toBeUndefined()
  await prisma.event.update({ where: { id: event.id }, data: { enableCheckin: true, datePending: true } })
  await update({ isAttending: false })
  expect((await read()).items[0].more).toEqual({ place: base.place, about: base.about })
})
