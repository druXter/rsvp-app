import type { Server } from 'node:http'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { parseGuestList, parseOverviewResponse } from 'suite-kit'
import { KONTO_BASE_URL, KONTO_ISSUER } from '../../playwright.config'
import { createAccount, createEvent, createGuestUser, createRsvp, createSeries, createTermin, prisma, unique } from './helpers'
import { answerRequest, guestsRequest, overviewRequest, startKonto } from './konto-server'

// Öffentliche Gästeliste (app/lib/guest-list.ts): Seite und Android-App (über das Tool "Konto") zeigen dasselbe, nie Kontaktdaten
// oder Allergien, und die App nur bei eigenen Terminen mit sichtbarer Liste.
test.use({ baseURL: KONTO_BASE_URL })

let servers: Server[] = []
test.beforeAll(async () => { servers = await startKonto() })
test.afterAll(async () => { await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))) })

async function person() {
  const guest = await createGuestUser({ password: null })
  const sub = 'sub-' + unique()
  await prisma.guestIdentity.create({ data: { issuer: KONTO_ISSUER, subject: sub, guestUserId: guest.id } })
  return { guest, sub }
}
const post = (request: APIRequestContext, body: string, path = 'guests') =>
  request.post(`${KONTO_BASE_URL}/api/suite/${path}`, { data: body, headers: { 'Content-Type': 'text/plain' } })
const status = async (request: APIRequestContext, sub: string, item: string) => (await post(request, guestsRequest(sub, item))).status()
const offered = async (request: APIRequestContext, sub: string) =>
  parseOverviewResponse(await (await post(request, overviewRequest(sub), 'overview')).json(), KONTO_BASE_URL)!.flatMap(item => item.guests ?? [])

test('Reihe: Zusagen, Warteliste, Vielleicht und Absagen mit Grund, auf der Seite wie in der App', async ({ page, request }) => {
  const series = await createSeries(await createAccount(), { isGuestListVisible: true })
  const termin = await createTermin(series)
  const { guest, sub } = await person()
  await prisma.guestUserSeries.create({ data: { guestUserId: guest.id, seriesId: series.id } })

  const ada = await createRsvp(termin, { name: 'Ada', bringingItem: 'Kuchen' })
  await prisma.rsvpPerson.createMany({ data: [
    { rsvpId: ada.rsvp.id, position: 0, name: 'Ada', isAttending: true, allergies: 'Geheimnuss' }, { rsvpId: ada.rsvp.id, position: 1, name: 'Eva', isAttending: true }, { rsvpId: ada.rsvp.id, position: 2, name: 'Leo', isAttending: true }
  ] })
  await prisma.participant.update({ where: { id: ada.participant.id }, data: { email: 'ada-geheim@example.test', phone: '0151 999', allergies: 'Geheimnuss' } })
  await createRsvp(termin, { name: 'Ben', isAttending: false, declineReason: 'Bin im Urlaub' })
  await createRsvp(termin, { name: 'Cem', isOnWaitlist: true })
  // Ein Grund steht nur bei Absagen, auch wenn noch einer gespeichert ist
  await createRsvp(termin, { name: 'Dora', isAttending: false, isMaybe: true, declineReason: 'Alter Grund' })

  expect(await offered(request, sub)).toEqual([termin.id])
  const response = await post(request, guestsRequest(sub, termin.id))
  expect(response.status()).toBe(200)
  expect(response.headers()['cache-control']).toBe('no-store')
  const text = await response.text()
  for (const secret of ['Geheimnuss', '0151 999', 'ada-geheim', ada.participant.editToken, 'Alter Grund']) expect(text).not.toContain(secret)
  // Genau diese Felder: Kommt eins dazu, muss es auch in Hinweis und Datenschutzerklärung
  expect(JSON.parse(text)).toEqual({ version: 1, guests: [
    { name: 'Ada', state: 'yes', count: 3, with: '+ Eva, Leo', brings: 'Kuchen' }, { name: 'Ben', state: 'no', note: 'Bin im Urlaub' },
    { name: 'Cem', state: 'waitlist' }, { name: 'Dora', state: 'maybe' }
  ] })
  expect(parseGuestList(JSON.parse(text))).toEqual(JSON.parse(text))

  await page.goto(`/reihe/${series.slug}/${termin.slug}`)
  const row = (name: string) => page.locator('li').filter({ hasText: name })
  await expect(row('Ada')).toHaveText('Ada(+ Eva, Leo)🍕 Bringt mit: KuchenDabei')
  await expect(row('Ben')).toHaveText('Ben"Bin im Urlaub"Abgesagt')
  await expect(row('Cem')).toHaveText('CemWarteliste')
  await expect(row('Dora')).toHaveText('DoraVielleicht')
  expect(await page.content()).not.toContain('Geheimnuss')
  // Vor dem Absenden steht da, was andere sehen, auch beim Grund
  await expect(page.getByText('Die Gästeliste ist für andere Gäste sichtbar')).toContainText('bei einer Absage auch den Grund')
  await page.locator('input[name="isAttending"][value="false"]').check()
  await expect(page.getByLabel('Warum klappt es leider nicht?')).toHaveAccessibleDescription('Den Grund sehen auch andere Gäste in der Gästeliste.')

  // Ausgeschaltet: sofort weg, auch der Hinweis
  await prisma.eventSeries.update({ where: { id: series.id }, data: { isGuestListVisible: false } })
  expect(await status(request, sub, termin.id)).toBe(404)
  expect(await offered(request, sub)).toEqual([])
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Gästeliste' })).toHaveCount(0)
  await page.locator('input[name="isAttending"][value="false"]').check()
  await expect(page.getByLabel('Warum klappt es leider nicht?')).toBeVisible()
  await expect(page.getByText('sehen auch andere Gäste')).toHaveCount(0)
})

test('nur eigene Termine, nur gültige Anfragen, nicht im Einladungsmodus', async ({ request }) => {
  const owner = await createAccount()
  const event = await createEvent(owner, { isGuestListVisible: true })
  const { rsvp } = await createRsvp(event, { name: 'Geheimname' })
  const { guest, sub } = await person()
  // Kennt nur die Kennung des Termins
  expect(await status(request, sub, event.id)).toBe(404)
  await prisma.guestUserEvent.create({ data: { guestUserId: guest.id, eventId: event.id } })
  expect(await status(request, sub, event.id)).toBe(200)

  expect(await status(request, 'sub-unbekannt', event.id)).toBe(404)
  expect(await status(request, sub, rsvp.id)).toBe(404)
  for (const body of ['', 'x', guestsRequest(sub, event.id, { audience: 'https://x.example' }), guestsRequest(sub, event.id, { issuer: 'https://x.example' }), overviewRequest(sub), answerRequest(sub, { action: 'form', item: event.id })]) {
    const response = await post(request, body)
    expect(response.status()).toBe(401)
    expect(await response.text()).not.toContain('Geheimname')
  }
  await prisma.guestUser.update({ where: { id: guest.id }, data: { isVerified: false } })
  expect(await status(request, sub, event.id)).toBe(404)
  await prisma.guestUser.update({ where: { id: guest.id }, data: { isVerified: true } })

  // Bei einem Termin einer Reihe zählt nur die Einstellung der Reihe
  const series = await createSeries(owner, { isGuestListVisible: false })
  const termin = await createTermin(series, { isGuestListVisible: true })
  await prisma.guestUserSeries.create({ data: { guestUserId: guest.id, seriesId: series.id } })
  expect(await status(request, sub, termin.id)).toBe(404)
  await prisma.eventSeries.update({ where: { id: series.id }, data: { isGuestListVisible: true } })
  expect(await status(request, sub, termin.id)).toBe(200)
  // Dort öffnet auch die Seite nur mit dem Link des Haushalts
  await prisma.event.update({ where: { id: termin.id }, data: { inviteOnly: true } })
  expect(await status(request, sub, termin.id)).toBe(404)
  expect(await offered(request, sub)).toEqual([event.id])
})
