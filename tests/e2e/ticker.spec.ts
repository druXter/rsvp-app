import { createServer, type Server } from 'node:http'
import { expect, test, type Page } from '@playwright/test'
import { LINKED_CREATE, verifyLinkedCreate, verifyTickerEvent, type LinkedCreateMessage, type TickerEvent } from 'suite-kit'
import { TEST_TICKER_BASE_URL, TEST_TICKER_SECRET, TICKER_PORT } from '../../playwright.config'
import { createAccount, createEvent, createRsvp, login, prisma, readForm, submitForm } from './helpers'

// Live-Ticker (app/lib/ticker.ts): Ein Termin mit Kommen und Gehen meldet jeden Wechsel an den verknüpften Ticker
// (Vertrag ticker-event aus suite-kit), Namen nur mit „Namen an den Ticker“. Ein Schein-Ticker prüft jede Nachricht mit
// suite-kit, schreibt sie mit und beantwortet „Im Ticker anlegen“.

const TICKER = new URL(TEST_TICKER_BASE_URL).origin
const TICKER_ID = 'cmticker00000e2e1'
const events: TickerEvent[] = []
const creates: LinkedCreateMessage[] = []
let reply: (message: LinkedCreateMessage) => object = () => ({ status: 'ready' })
let server: Server

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      if (req.url === '/api/sources/event') {
        const result = verifyTickerEvent(body, { audience: TICKER, secret: TEST_TICKER_SECRET })
        if (!result.ok) return res.writeHead(401).end()
        events.push(result.event)
        return res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"created"}')
      }
      const message = req.url === '/api/rsvp-create' ? verifyLinkedCreate(body, { audience: TICKER, secret: TEST_TICKER_SECRET }) : null
      if (!message) return res.writeHead(401).end()
      creates.push(message)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply(message)))
    })
  })
  await new Promise<void>(resolve => server.listen(TICKER_PORT, '127.0.0.1', resolve))
})

test.afterAll(async () => {
  await new Promise(resolve => server.close(resolve))
})

test.beforeEach(() => {
  events.length = 0
  creates.length = 0
  reply = () => ({ status: 'ready' })
})

async function linkTicker(eventId: string) {
  await prisma.eventToolLink.create({ data: { eventId, type: 'ticker', url: `${TICKER}/rsvp/${TICKER_ID}`, remoteEventId: TICKER_ID } })
}

const forEvent = (eventId: string) => events.filter(e => e.source.id === eventId)

async function nextEvent(eventId: string, count: number) {
  await expect.poll(() => forEvent(eventId).length).toBe(count)
  return forEvent(eventId)[count - 1]
}

async function openLinks(page: Page, eventId: string) {
  await page.goto(`/admin/events/${eventId}/einstellungen?abschnitt=verknuepfungen`)
}

test('Verknüpfen mit dem Link aus der Verwaltung des Tickers, „Namen an den Ticker“, Knopf und Hinweis für Gäste', async ({ page }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner, { enableCheckin: true, trackPresence: true })
  await login(page, owner.email)
  await openLinks(page, event.id)
  await expect(page.locator('#tickerUrl')).toHaveAttribute('placeholder', `${TICKER}/admin/ticker/…`)

  const save = async (fields: Record<string, string>) => submitForm(page, await readForm(page, 'form:has(input[name="tickerUrl"])'), fields)
  expect((await save({ tickerUrl: `https://boese.example/admin/ticker/${TICKER_ID}` })).status()).not.toBe(303)
  expect(await prisma.eventToolLink.count({ where: { eventId: event.id } })).toBe(0)
  expect((await save({ tickerUrl: `${TICKER}/admin/ticker/${TICKER_ID}/quellen` })).status()).toBe(303)
  expect(await prisma.eventToolLink.findUniqueOrThrow({ where: { eventId_type: { eventId: event.id, type: 'ticker' } } }))
    .toMatchObject({ url: `${TICKER}/rsvp/${TICKER_ID}`, remoteEventId: TICKER_ID })
  expect((await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).tickerNames).toBe(false)

  // Gäste: nur ein Link zum Ticker, ohne Namen-Freigabe kein Hinweis
  await page.goto(`/${event.slug}`)
  await expect(page.getByRole('link', { name: '📰 Live-Ticker' })).toHaveAttribute('href', `${TICKER}/rsvp/${TICKER_ID}`)
  await expect(page.getByTestId('ticker-names-hint')).toHaveCount(0)

  await openLinks(page, event.id)
  expect((await save({ tickerNames: 'on' })).status()).toBe(303)
  expect((await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).tickerNames).toBe(true)
  await page.goto(`/${event.slug}`)
  await expect(page.getByTestId('ticker-names-hint')).toContainText('mit Namen')

  // Ohne Kommen und Gehen meldet der Termin nichts - dann auch kein Hinweis
  await prisma.event.update({ where: { id: event.id }, data: { trackPresence: false } })
  await page.reload()
  await expect(page.getByTestId('ticker-names-hint')).toHaveCount(0)
})

test('Kommen und Gehen an den Ticker: Zahlen, Namen nur mit Freigabe, Rückgängig', async ({ page }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner, { enableCheckin: true, trackPresence: true, maxCompanions: 1 })
  await linkTicker(event.id)
  const { rsvp } = await createRsvp(event, { name: 'Anna Abgeordnete' })
  await prisma.rsvpPerson.createMany({ data: [
    { rsvpId: rsvp.id, position: 0, name: 'Anna Abgeordnete', isAttending: true },
    { rsvpId: rsvp.id, position: 1, name: null, isAttending: true }
  ] })
  await login(page, owner.email)

  // Scan: beide kommen; ohne Freigabe nur Zahlen
  await page.goto(`/admin/checkin/${rsvp.id}`)
  await expect(page.getByRole('heading', { name: 'Eingecheckt!' })).toBeVisible()
  const first = await nextEvent(event.id, 1)
  expect(first).toMatchObject({ tickerId: TICKER_ID, source: { type: 'rsvp', id: event.id }, kind: 'presence' })
  expect(first.data).toEqual({ present: 2, arrived: 2, left: 0, undo: false, names: null })
  expect(JSON.stringify(events)).not.toContain('Anna')

  // Mit Freigabe: Namen dabei, die Begleitung ohne Namen zählt nur mit
  await prisma.event.update({ where: { id: event.id }, data: { tickerNames: true } })
  await page.getByTestId('checkin-leave').click()
  await page.waitForURL(`**/admin/checkin/${rsvp.id}?ansicht=1`)
  expect((await nextEvent(event.id, 2)).data).toEqual({ present: 0, arrived: 0, left: 2, undo: false, names: { arrived: [], left: ['Anna Abgeordnete'] } })

  // Versehentlich: zurücknehmen
  await page.getByRole('button', { name: 'Letzte Änderung zurücknehmen' }).click()
  await page.waitForURL(`**/admin/checkin/${rsvp.id}?ansicht=1`)
  expect((await nextEvent(event.id, 3)).data).toEqual({ present: 2, arrived: 0, left: 2, undo: true, names: { arrived: [], left: ['Anna Abgeordnete'] } })

  // Ohne Kommen und Gehen meldet der Termin nichts
  await prisma.event.update({ where: { id: event.id }, data: { trackPresence: false } })
  await page.goto(`/admin/events/${event.id}/gaeste`)
  await page.getByTestId('guest-checkin').getByRole('button').first().click()
  await page.waitForTimeout(1000)
  expect(forEvent(event.id)).toHaveLength(3)
})

test('Im Ticker anlegen: Nachricht mit Titel und Konto, Link eingetragen, Hinweis mit Link in die Verwaltung', async ({ page }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner, { title: 'Mitgliederversammlung' })
  reply = m => m.kind === LINKED_CREATE
    ? { status: 'created', eventId: TICKER_ID, linkUrl: `${TICKER}/rsvp/${TICKER_ID}`, adminUrl: `${TICKER}/admin/ticker/${TICKER_ID}`, title: 'Mitgliederversammlung' }
    : { status: 'ready' }
  await login(page, owner.email)
  await openLinks(page, event.id)
  await expect(page.getByText('Legt im Ticker einen Ticker mit dem Titel dieses Termins an')).toBeVisible()
  await page.getByRole('button', { name: 'Im Ticker anlegen' }).click()
  await expect(page.getByText('Im Ticker angelegt und verknüpft')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Im Ticker öffnen' })).toHaveAttribute('href', `${TICKER}/admin/ticker/${TICKER_ID}`)
  await expect(page.locator('#tickerUrl')).toHaveValue(`${TICKER}/rsvp/${TICKER_ID}`)
  await expect(page.getByRole('button', { name: 'Im Ticker anlegen' })).toHaveCount(0)
  expect(creates.find(m => m.kind === LINKED_CREATE)).toMatchObject({ title: 'Mitgliederversammlung', request: { rsvpEventId: event.id, rsvpUserId: owner.id } })
})
