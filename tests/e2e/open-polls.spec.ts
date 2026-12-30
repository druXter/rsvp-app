import { createHmac } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { expect, test } from '@playwright/test'
import type { GuestUser } from '@prisma/client'
import { parseOverviewResponse } from 'suite-kit'
import { KONTO_BASE_URL, KONTO_ISSUER, TEST_ABSTIMMUNGSTOOL_BASE_URL, TEST_POLL_SECRET, TEST_TIMELINE_BASE_URL } from '../../playwright.config'
import {
  createAccount, createEvent, createGuestUser, createRsvp, createSeries, createTermin, decodeCouplingToken, linkTool, plantGuestSession, prisma,
  unique, uniqueIp
} from './helpers'
import { overviewRequest, setPerson, startKonto } from './konto-server'

// Offene Abstimmungen unter „Mein Konto“ und in der Übersicht für Konto (app/lib/poll-status.ts). Das Abstimmungstool spielt
// ein Test-Doppel: Es prüft die Signatur und antwortet, was der Test je Abstimmung einstellt.
test.use({ baseURL: KONTO_BASE_URL })

const DAY = 24 * 60 * 60 * 1000
const answers = new Map<string, unknown>()
let asked: Record<string, unknown>[] = []
let servers: Server[] = []

test.beforeAll(async () => {
  const tool = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      if (req.url !== '/api/rsvp-poll-status') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Abstimmung</h1>')
      const [payload, signature] = body.split('.')
      if (signature !== createHmac('sha256', TEST_POLL_SECRET).update(payload).digest('base64url')) return res.writeHead(401).end()
      const message = decodeCouplingToken(body)
      asked.push(message)
      const answer = answers.get(message.pollId as string)
      // 'haengt': nie antworten
      if (answer === 'haengt') return
      if (answer === undefined) return res.writeHead(404).end()
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer))
    })
  })
  await new Promise<void>((resolve, reject) => {
    tool.once('error', reject)
    tool.listen(Number(new URL(TEST_ABSTIMMUNGSTOOL_BASE_URL).port), '127.0.0.1', resolve)
  })
  servers = [tool, ...await startKonto()]
})
test.afterAll(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => { server.close(resolve); server.closeAllConnections() })))
})
test.beforeEach(async ({ page }) => {
  asked = []
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': uniqueIp() })
})

/** Konto mit Verknüpfung zum Tool Konto und Mitgliedschaft in einer Reihe */
async function member() {
  const owner = await createAccount()
  const series = await createSeries(owner, { title: 'Stammtisch' })
  const guest = await createGuestUser()
  const subject = 'sub-' + unique()
  await prisma.guestIdentity.create({ data: { issuer: KONTO_ISSUER, subject, guestUserId: guest.id } })
  await prisma.guestUserSeries.create({ data: { guestUserId: guest.id, seriesId: series.id } })
  return { owner, series, guest, subject }
}
const pollUrl = (id: string) => `${TEST_ABSTIMMUNGSTOOL_BASE_URL}/${id}`
const open = (over: object = {}) => ({ open: true, closesAt: null, voted: false, ...over })
async function overview(request: import('@playwright/test').APIRequestContext, subject: string) {
  const response = await request.post('/api/suite/overview', { data: overviewRequest(subject), headers: { 'Content-Type': 'text/plain' } })
  expect(response.status()).toBe(200)
  return parseOverviewResponse(await response.json(), KONTO_BASE_URL)!
}
/** Ziel eines Links aus der Übersicht (hinter der Anmeldung) */
const target = (url: string) => new URL(url).searchParams.get('next')

test('noch nicht abgestimmt: eigene Aufgabe und Knopf am Termin, nach der Stimme nur noch der Knopf', async ({ page, request }) => {
  const { series, guest, subject } = await member()
  const id = 'poll' + unique()
  const termin = await createTermin(series, { title: 'Dezember', date: new Date(Date.now() + 5 * DAY), pollUrl: pollUrl(id), pollLabel: '🍕 Wohin essen?' })
  await linkTool(termin, 'timeline', `${TEST_TIMELINE_BASE_URL}/rsvp/cmzeitplan${unique()}`)
  answers.set(id, open({ closesAt: '2027-01-02T17:00:00.000Z' }))

  // Noch nicht geantwortet: nur der Termin, und das Abstimmungstool erfährt nichts
  expect((await overview(request, subject)).map(i => i.title)).toEqual(['Dezember'])
  expect(asked).toEqual([])

  const { rsvp } = await createRsvp(termin, { guestUserId: guest.id, isAttending: true })
  const items = await overview(request, subject)
  expect(items.map(i => i.title)).toEqual(['🍕 Wohin essen? – Dezember', 'Dezember'])
  expect(items[0]).toMatchObject({ todo: true, detail: 'Abstimmen bis Sa., 02.01., 18:00 Uhr' })
  expect(items[0].at).toBeUndefined()
  expect(target(items[0].url)).toBe(`/api/poll-link/${termin.id}`)
  expect(items[1].links!.map(l => l.label)).toEqual(['🍕 Wohin essen?', '🕒 Zeitplan'])
  expect(items[1].links![0].url).toBe(items[0].url)
  // Gefragt wird mit der bestätigten Adresse des Kontos, kurz gültig
  expect(asked).toHaveLength(1)
  expect(asked[0]).toMatchObject({ typ: 'poll-status', aud: TEST_ABSTIMMUNGSTOOL_BASE_URL, pollId: id, eventId: termin.id, email: guest.email })
  expect((asked[0].exp as number) - (asked[0].iat as number)).toBe(60)

  // Der Link meldet an und führt mit Nachweis zur Abstimmung
  setPerson({ sub: subject, name: 'Kim', email: guest.email })
  await page.goto(items[0].url)
  await page.waitForURL(url => url.origin === TEST_ABSTIMMUNGSTOOL_BASE_URL)
  const landed = new URL(page.url())
  expect(landed.pathname).toBe(`/${id}`)
  expect(decodeCouplingToken(landed.searchParams.get('verify')!)).toMatchObject({ email: guest.email, eventId: termin.id, attending: true })

  // „Mein Konto“ hier zeigt denselben Knopf
  await page.goto('/mein-konto')
  await expect(page.getByRole('navigation', { name: 'Tools zu Dezember' }).getByRole('link', { name: '🍕 Wohin essen?' })).toHaveAttribute('href', `/api/poll-link/${termin.id}`)

  answers.set(id, open({ voted: true }))
  const voted = await overview(request, subject)
  expect(voted.map(i => i.title)).toEqual(['Dezember'])
  expect(voted[0].links!.map(l => l.label)).toContain('🍕 Wohin essen?')

  answers.set(id, { open: false, closesAt: null, voted: null })
  expect((await overview(request, subject))[0].links!.map(l => l.label)).toEqual(['🕒 Zeitplan'])

  // Ergebnis schon da oder abgesagt: gar nicht erst fragen
  answers.set(id, open())
  asked = []
  await prisma.event.update({ where: { id: termin.id }, data: { pollResult: '{}' } })
  expect(await overview(request, subject)).toHaveLength(1)
  await prisma.event.update({ where: { id: termin.id }, data: { pollResult: null } })
  await prisma.rsvp.update({ where: { id: rsvp.id }, data: { isAttending: false } })
  expect(await overview(request, subject)).toHaveLength(1)
  expect(asked).toEqual([])
  // Gegenprobe
  await prisma.rsvp.update({ where: { id: rsvp.id }, data: { isAttending: true } })
  expect(await overview(request, subject)).toHaveLength(2)
})

test('Abstimmungstool hängt, kennt die Abstimmung nicht oder antwortet Unsinn: Die Termine kommen trotzdem rechtzeitig', async ({ page, request }) => {
  const { series, guest, subject } = await member()
  let participantId: string | undefined
  const bad: unknown[] = ['haengt', undefined, { open: 'ja', closesAt: null, voted: false }, { open: true, closesAt: 'morgen', voted: false }, { open: true }, null]
  for (const [index, answer] of [...bad, open()].entries()) {
    const id = 'poll' + unique()
    if (answer !== undefined) answers.set(id, answer)
    const termin = await createTermin(series, { title: `T${index}`, date: new Date(Date.now() + (index + 1) * DAY), pollUrl: pollUrl(id) })
    const { participant } = await createRsvp(termin, participantId ? { participantId, isAttending: true } : { guestUserId: guest.id, isAttending: true })
    participantId = participant.id
  }
  const started = Date.now()
  const items = await overview(request, subject)
  // Konto wartet höchstens 3 Sekunden
  expect(Date.now() - started).toBeLessThan(2_800)
  expect(items.map(i => i.title)).toEqual(['🗳️ Zur Abstimmung – T6', 'T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6'])
  expect(items[0].detail).toBe('Du hast noch nicht abgestimmt')

  await plantGuestSession(page.context(), guest as GuestUser)
  await page.goto('/mein-konto')
  await expect(page.getByRole('link', { name: '🗳️ Zur Abstimmung' })).toHaveCount(1)
})

test('fremde Adressen, Einzel-Events, Vergangenes, PIN und Einladungsmodus', async ({ page, request }) => {
  const { owner, series, guest, subject } = await member()
  const id = 'poll' + unique()
  answers.set(id, open())
  const single = await createEvent(owner, { title: 'Einzeln', date: new Date(Date.now() + DAY), pollUrl: pollUrl(id) })
  await createRsvp(single, { guestUserId: guest.id, isAttending: true })
  const elsewhere = await createTermin(series, { title: 'Woanders', date: new Date(Date.now() + 2 * DAY), pollUrl: `https://abstimmung.example/${id}` })
  const { participant } = await createRsvp(elsewhere, { guestUserId: guest.id, isAttending: true })
  answers.set(id, open({ voted: null }))

  // Einzel-Event: Dort weist sich ein Konto nicht aus, die Adresse geht nicht mit. Anderer Host: keine Anfrage
  let items = await overview(request, subject)
  expect(items.map(i => i.title)).toEqual(['Einzeln', 'Woanders'])
  expect(items[0].links!.map(l => l.label)).toEqual(['🗳️ Zur Abstimmung'])
  expect(items[1].links).toBeUndefined()
  expect(asked).toHaveLength(1)
  expect(asked[0]).toMatchObject({ eventId: single.id, email: null })

  // Schon begonnen: Knopf ja, Aufgabe nein
  const running = 'poll' + unique()
  answers.set(running, open())
  const begun = await createTermin(series, { title: 'Läuft', date: new Date(Date.now() - 60_000), pollUrl: pollUrl(running) })
  await createRsvp(begun, { participantId: participant.id, isAttending: true })
  items = await overview(request, subject)
  expect(items.map(i => i.title)).toEqual(['Läuft', 'Einzeln', 'Woanders'])
  expect(items[0].links!.map(l => l.label)).toEqual(['🗳️ Zur Abstimmung'])

  // PIN der Reihe: über die Seite des Termins (dort steht das PIN-Formular), mit eigenem Link
  await prisma.eventSeries.update({ where: { id: series.id }, data: { eventPin: '2468' } })
  await prisma.event.update({ where: { id: begun.id }, data: { date: new Date(Date.now() + DAY / 2) } })
  items = await overview(request, subject)
  expect(items[0].title).toBe('🗳️ Zur Abstimmung – Läuft')
  expect(target(items[0].url)).toBe(`/reihe/${series.slug}/${begun.slug}?abstimmung=1`)
  expect(new Set(items.map(i => i.url)).size).toBe(items.length)
  setPerson({ sub: subject, name: 'Kim', email: guest.email })
  await page.goto(items[0].url)
  await page.waitForURL(url => url.pathname === `/reihe/${series.slug}/${begun.slug}`)

  // Einladungsmodus: keine Anfrage
  await prisma.eventSeries.update({ where: { id: series.id }, data: { inviteOnly: true } })
  await prisma.event.updateMany({ where: { seriesId: series.id }, data: { inviteOnly: true } })
  asked = []
  await overview(request, subject)
  expect(asked.map(message => message.eventId)).toEqual([single.id])
})
