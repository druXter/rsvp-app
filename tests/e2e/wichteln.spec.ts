import { createHmac, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { expect, test } from '@playwright/test'
import { signLinkMessage } from 'suite-kit'
import { TEST_SEATING_SECRET, TEST_WICHTELN_BASE_URL, TEST_WICHTELN_SECRET, WICHTELN_PORT } from '../../playwright.config'
import { BASE_URL, createAccount, createEvent, createRsvp, decodeCouplingToken, linkTool, login, prisma, readForm, submitForm } from './helpers'

// Anbindung an Wichteln (app/lib/wichteln.ts, Gegenstück dort app/lib/rsvp/token.ts): Gästeliste nur für genau so
// verknüpfte Termine und nur gültige Zusagen mit E-Mail; Anstoß rsvp-change bei jeder Änderung - ohne Namen.

type Received = { path: string; body: string }
const toWichteln: Received[] = []
let server: Server

test.beforeAll(async () => {
  server = await new Promise<Server>(resolve => {
    const s = createServer((req, res) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        toWichteln.push({ path: req.url ?? '', body })
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
      })
    })
    s.listen(WICHTELN_PORT, '127.0.0.1', () => resolve(s))
  })
})

test.afterAll(async () => {
  await new Promise(resolve => server.close(resolve))
})

const OWN = new URL(BASE_URL).origin
const wichtelnId = () => 'cmwichtel' + randomBytes(10).toString('hex')

async function linkedEvent() {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner)
  const remote = wichtelnId()
  await linkTool(event, 'wichteln', `${TEST_WICHTELN_BASE_URL}/rsvp/${remote}`)
  return { event, remote }
}

function request(wichtelnEventId: string, rsvpEventId: string, options: { secret?: string; aud?: string; typ?: string } = {}) {
  return signLinkMessage(options.typ ?? 'wichtel-guests-request', options.aud ?? OWN, { wichtelnEventId, rsvpEventId }, options.secret ?? TEST_WICHTELN_SECRET)
}

test('Gästeliste: nur Zusagen mit E-Mail, nur für genau so verknüpfte Termine, signiert an Wichteln', async ({ request: http }) => {
  const { event, remote } = await linkedEvent()
  const anna = await createRsvp(event, { name: 'Anna' })
  await prisma.participant.update({ where: { id: anna.participant.id }, data: { email: 'Anna@Example.test' } })
  const waiting = await createRsvp(event, { isOnWaitlist: true })
  const declined = await createRsvp(event, { isAttending: false })
  await prisma.participant.updateMany({ where: { id: { in: [waiting.participant.id, declined.participant.id] } }, data: { email: 'andere@example.test' } })
  await createRsvp(event, { name: 'Ohne Adresse' })
  const post = (body: string) => http.post('/api/wichteln/guests', { data: body, headers: { 'content-type': 'text/plain' } })

  // Ungültig: falsches Secret (z.B. das von Seating), falscher Empfänger, andere Art, fremdes Wichteln, zu groß
  expect((await post(request(remote, event.id, { secret: TEST_SEATING_SECRET }))).status()).toBe(401)
  expect((await post(request(remote, event.id, { aud: TEST_WICHTELN_BASE_URL }))).status()).toBe(401)
  expect((await post(request(remote, event.id, { typ: 'rsvp-change' }))).status()).toBe(401)
  expect((await post(request(wichtelnId(), event.id))).status()).toBe(404)
  expect((await post('x'.repeat(6000))).status()).toBe(413)

  // Positivkontrolle
  const response = await post(request(remote, event.id))
  expect(response.status()).toBe(200)
  expect(response.headers()['cache-control']).toContain('no-store')
  const token = await response.text()
  const [payload, signature] = token.split('.')
  expect(signature).toBe(createHmac('sha256', TEST_WICHTELN_SECRET).update(payload).digest('base64url'))
  expect(decodeCouplingToken(token)).toEqual({
    typ: 'wichtel-guests', aud: TEST_WICHTELN_BASE_URL, wichtelnEventId: remote, rsvpEventId: event.id,
    guests: [{ rsvpId: anna.rsvp.id, name: 'Anna', email: 'anna@example.test' }],
    iat: expect.any(Number), exp: expect.any(Number)
  })
})

test('Anstoß rsvp-change bei einer Zusage - nur Kennungen, an Wichteln mit eigenem Secret', async ({ page }) => {
  const { event, remote } = await linkedEvent()
  const before = toWichteln.length
  await page.goto(`/${event.slug}`)
  await page.getByLabel('Dein Name').fill('Wichtel-Gast')
  await page.locator('input[name="isAttending"][value="true"]').check()
  await page.getByRole('button', { name: 'Antwort absenden' }).click()
  await expect(page.getByText('Deine Rückmeldung wurde erfolgreich gespeichert.')).toBeVisible()

  const mine = () => toWichteln.slice(before).filter(r => r.path === '/api/rsvp-webhook').map(r => r.body).filter(b => decodeCouplingToken(b).wichtelnEventId === remote)
  await expect.poll(() => mine().length).toBe(1)
  const [body] = mine()
  const [payload, signature] = body.split('.')
  expect(signature).toBe(createHmac('sha256', TEST_WICHTELN_SECRET).update(payload).digest('base64url'))
  expect(decodeCouplingToken(body)).toEqual({ typ: 'rsvp-change', aud: TEST_WICHTELN_BASE_URL, wichtelnEventId: remote, rsvpEventId: event.id, iat: expect.any(Number), exp: expect.any(Number) })
  expect(body).not.toContain(Buffer.from('Wichtel-Gast').toString('base64url'))

  // Ein nicht verknüpfter Termin stößt nichts an
  const owner = await createAccount('CREATOR')
  const unlinked = await createEvent(owner)
  const count = toWichteln.length
  await page.goto(`/${unlinked.slug}`)
  await page.getByLabel('Dein Name').fill('Ohne Wichteln')
  await page.locator('input[name="isAttending"][value="true"]').check()
  await page.getByRole('button', { name: 'Antwort absenden' }).click()
  await expect(page.getByText('Deine Rückmeldung wurde erfolgreich gespeichert.')).toBeVisible()
  await page.waitForTimeout(1000)
  expect(toWichteln.length).toBe(count)
})

test('Formular: „Beim Wichteln mitmachen“ ist vorausgewählt, abgewählt fehlt die Zusage in der Gästeliste', async ({ page, request: http }) => {
  const { event, remote } = await linkedEvent()
  const guests = async () => {
    const response = await http.post('/api/wichteln/guests', { data: request(remote, event.id), headers: { 'content-type': 'text/plain' } })
    return (decodeCouplingToken(await response.text()).guests as { name: string }[]).map(g => g.name)
  }
  await prisma.event.update({ where: { id: event.id }, data: { formConfig: JSON.stringify({ askEmail: true, askDiet: false, askAlcohol: false }) } })

  await page.goto(`/${event.slug}`)
  await page.getByLabel('Dein Name').fill('Opt-out-Gast')
  await page.locator('input[name="isAttending"][value="true"]').check()
  const box = page.getByRole('checkbox', { name: /Beim Wichteln mitmachen/ })
  await expect(box).toBeChecked()
  await box.uncheck()
  await page.getByLabel(/E-Mail/).first().fill(`optout-${randomBytes(4).toString('hex')}@example.test`)
  await page.getByRole('button', { name: 'Antwort absenden' }).click()
  await expect(page.getByText('Deine Rückmeldung wurde erfolgreich gespeichert.')).toBeVisible()
  const rsvp = await prisma.rsvp.findFirstOrThrow({ where: { eventId: event.id }, include: { participant: true } })
  expect(rsvp.wichtelnOptOut).toBe(true)
  expect(await guests()).toEqual([])

  // Wieder angehakt (persönlicher Link): dabei
  await page.goto(`/${event.slug}?token=${rsvp.participant.editToken}`)
  await expect(page.getByRole('checkbox', { name: /Beim Wichteln mitmachen/ })).not.toBeChecked()
  await page.getByRole('checkbox', { name: /Beim Wichteln mitmachen/ }).check()
  await page.getByRole('button', { name: 'Änderungen speichern' }).click()
  await expect(page.getByText('erfolgreich gespeichert')).toBeVisible()
  expect(await guests()).toEqual(['Opt-out-Gast'])

  // Ohne Wichteln-Verknüpfung kein Häkchen
  const other = await createEvent(await createAccount('CREATOR'))
  await page.goto(`/${other.slug}`)
  await page.locator('input[name="isAttending"][value="true"]').check()
  await expect(page.getByRole('checkbox', { name: /Beim Wichteln mitmachen/ })).toHaveCount(0)
})

test('„Häkchen gilt als Zusage“: startet leer, angehakt mit joined in der Gästeliste - im alten Ablauf nie', async ({ page, request: http }) => {
  const { event, remote } = await linkedEvent()
  const guests = async () => {
    const response = await http.post('/api/wichteln/guests', { data: request(remote, event.id), headers: { 'content-type': 'text/plain' } })
    return decodeCouplingToken(await response.text()).guests as { name: string; joined?: boolean }[]
  }
  await prisma.event.update({ where: { id: event.id }, data: { wichtelnDirectJoin: true, formConfig: JSON.stringify({ askEmail: true, askDiet: false, askAlcohol: false }) } })
  const answer = async (name: string, join: boolean) => {
    await page.goto(`/${event.slug}`)
    await page.getByLabel('Dein Name').fill(name)
    await page.locator('input[name="isAttending"][value="true"]').check()
    const box = page.getByRole('checkbox', { name: /Beim Wichteln mitmachen/ })
    await expect(box).not.toBeChecked()
    await expect(page.getByText('Mit Häkchen bist du beim Wichteln dabei')).toBeVisible()
    if (join) await box.check()
    await page.getByLabel(/E-Mail/).first().fill(`direkt-${randomBytes(4).toString('hex')}@example.test`)
    await page.getByRole('button', { name: 'Antwort absenden' }).click()
    await expect(page.getByText('Deine Rückmeldung wurde erfolgreich gespeichert.')).toBeVisible()
    await page.context().clearCookies()
  }
  await answer('Mit Häkchen', true)
  await answer('Ohne Häkchen', false)
  expect(await guests()).toEqual([expect.objectContaining({ name: 'Mit Häkchen', joined: true })])
  const ticked = await prisma.rsvp.findFirstOrThrow({ where: { eventId: event.id, participant: { name: 'Mit Häkchen' } } })
  expect(ticked).toMatchObject({ wichtelnOptIn: true, wichtelnOptOut: false })

  // Wieder aufgerufen bleibt es angehakt
  const participant = await prisma.participant.findUniqueOrThrow({ where: { id: ticked.participantId } })
  await page.goto(`/${event.slug}?token=${participant.editToken}`)
  await expect(page.getByRole('checkbox', { name: /Beim Wichteln mitmachen/ })).toBeChecked()

  // Alter Ablauf (bestehende Verknüpfung): nie joined, auch für das gespeicherte Häkchen
  await prisma.event.update({ where: { id: event.id }, data: { wichtelnDirectJoin: false } })
  expect((await guests()).map(g => g.joined)).toEqual([undefined])
})

test('Einstellung „Häkchen gilt als Zusage“: für neue Verknüpfungen an, bestehende bleiben beim alten Ablauf', async ({ page }) => {
  const owner = await createAccount('CREATOR')
  await login(page, owner.email)
  const links = (eventId: string) => page.goto(`/admin/events/${eventId}/einstellungen?abschnitt=verknuepfungen`)
  const box = () => page.getByRole('checkbox', { name: 'Häkchen gilt als Zusage zum Wichteln' })
  const save = async (fields: Record<string, string>) => submitForm(page, await readForm(page, 'form:has(input[name="wichtelnUrl"])'), fields)

  // Noch nicht verknüpft: vorausgewählt, mit dem Link gespeichert gilt es
  const fresh = await createEvent(owner)
  await links(fresh.id)
  await expect(box()).toBeChecked()
  expect((await save({ wichtelnUrl: `${TEST_WICHTELN_BASE_URL}/rsvp/${wichtelnId()}` })).status()).toBe(303)
  expect((await prisma.event.findUniqueOrThrow({ where: { id: fresh.id } })).wichtelnDirectJoin).toBe(true)

  // Schon verknüpft (wie vor der Einstellung): bleibt aus, auch beim Speichern anderer Angaben
  const event = await createEvent(owner)
  await linkTool(event, 'wichteln', `${TEST_WICHTELN_BASE_URL}/rsvp/${wichtelnId()}`)
  await links(event.id)
  await expect(box()).not.toBeChecked()
  expect((await save({})).status()).toBe(303)
  expect((await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).wichtelnDirectJoin).toBe(false)
})

test('„🎁 Zum Wichteln“: Knopf nur für Zusagen, die zählen; signierter Sprung mit der Zusage, abgewählt zurück zum Termin', async ({ page, request: http }) => {
  const { event, remote } = await linkedEvent()
  const anna = await createRsvp(event, { name: 'Anna' })
  const token = anna.participant.editToken!
  const jump = (t: string) => http.get(`/api/wichteln-link/${event.id}?token=${encodeURIComponent(t)}`, { maxRedirects: 0 })

  await page.goto(`/${event.slug}?token=${token}`)
  await expect(page.getByTestId('wichteln-box')).toBeVisible()
  const response = await jump(token)
  expect(response.status()).toBe(303)
  const target = new URL(response.headers()['location'])
  expect(`${target.origin}${target.pathname}`).toBe(`${TEST_WICHTELN_BASE_URL}/rsvp/${remote}`)
  const message = target.searchParams.get('t')!
  const [payload, signature] = message.split('.')
  expect(signature).toBe(createHmac('sha256', TEST_WICHTELN_SECRET).update(payload).digest('base64url'))
  expect(decodeCouplingToken(message)).toEqual({
    typ: 'wichtel-open', aud: TEST_WICHTELN_BASE_URL, wichtelnEventId: remote, rsvpEventId: event.id, rsvpId: anna.rsvp.id, iat: expect.any(Number), exp: expect.any(Number)
  })

  // Abgewählt: kein Knopf, der Sprung führt zurück zum Termin
  await prisma.rsvp.update({ where: { id: anna.rsvp.id }, data: { wichtelnOptOut: true } })
  await page.reload()
  await expect(page.getByTestId('wichteln-box')).toHaveCount(0)
  expect(new URL((await jump(token)).headers()['location']).pathname).toBe(`/${event.slug}`)
  // Fremder Link: ebenso
  expect(new URL((await jump('falsch')).headers()['location']).origin).toBe(OWN)
})
