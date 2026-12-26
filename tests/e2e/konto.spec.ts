import type { Server } from 'node:http'
import { execFileSync } from 'node:child_process'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { parseOverviewResponse } from 'suite-kit'
import { BASE_URL, KONTO_BASE_URL, KONTO_ISSUER, TEST_PARTICIPANT_APPS, TEST_TIMELINE_BASE_URL, UNREACHABLE_IDP } from '../../playwright.config'
import {
  createAccount, createEvent, createGuestUser, createSeries, createTermin, GUEST_SESSION_COOKIE, linkTool, PASSWORD, plantGuestSession, prisma, SESSION_COOKIE,
  sha256, unique, uniqueEmail, uniqueIp
} from './helpers'
import { lastRedirectToApp, overviewRequest, setPerson, startKonto } from './konto-server'

// "Mein Konto" mit einem Konto aus dem Tool "Konto" (README "Anmelden mit Konto"): Anmelden, Verknüpfen, Übersicht -
// gegen die dritte Instanz aus playwright.config.ts und ein Test-Doppel. Dass alles ohne Anbieter weiterläuft, belegen
// die übrigen Tests (erste Instanz ohne SUITE_IDPS); hier steht nur die Gegenprobe, dass dort kein Knopf erscheint.
test.use({ baseURL: KONTO_BASE_URL })

let servers: Server[] = []
test.beforeAll(async () => { servers = await startKonto() })
test.afterAll(async () => { await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))) })
test.beforeEach(async ({ page }) => { await page.setExtraHTTPHeaders({ 'x-forwarded-for': uniqueIp() }) })

const newPerson = () => ({ sub: 'sub-' + unique(), name: 'Kim ' + unique(), email: uniqueEmail('konto') })
const kontoButton = (page: Page) => page.getByRole('link', { name: 'Mit Konto anmelden' })
const at = (page: Page) => { const url = new URL(page.url()); return url.pathname + url.search }
const cookieNames = async (page: Page) => (await page.context().cookies()).map(c => c.name)

async function kontoLogin(page: Page, next?: string) {
  await page.goto(`/mein-konto/login${next ? `?next=${encodeURIComponent(next)}` : ''}`)
  await kontoButton(page).click()
}
async function passwordLogin(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel('E-Mail').fill(email)
  await page.getByLabel('Passwort').fill(password)
  await page.getByRole('button', { name: 'Einloggen' }).click()
  await page.waitForURL(url => url.pathname !== '/mein-konto/login' || url.searchParams.has('error'))
}
const identityOf = (sub: string) => prisma.guestIdentity.findUnique({ where: { issuer_subject: { issuer: KONTO_ISSUER, subject: sub } }, include: { guestUser: true } })

test('Erste Anmeldung legt ein Konto ohne Passwort an, die zweite trifft dasselbe', async ({ page }) => {
  const person = newPerson()
  setPerson(person)
  await kontoLogin(page)
  await expect(page.getByRole('heading', { name: 'Mein Konto' })).toBeVisible()
  await expect(page.getByText(person.email)).toBeVisible()
  const first = await identityOf(person.sub)
  expect(first?.guestUser).toMatchObject({ email: person.email, name: person.name, passwordHash: null, isVerified: true })

  // Sitzung über 30 Tage wie beim Login mit Passwort, und nur die Gast-Sitzung
  const cookies = await page.context().cookies()
  const session = cookies.find(c => c.name === GUEST_SESSION_COOKIE)!
  expect(session.expires - Date.now() / 1000).toBeGreaterThan(29 * 24 * 60 * 60)
  expect(cookies.map(c => c.name)).not.toContain(SESSION_COOKIE)

  // Der Name gehört hier zum Profil und wird nicht überschrieben
  await page.context().clearCookies()
  setPerson({ ...person, name: 'Anders' })
  await kontoLogin(page)
  await expect(page.getByText(person.email)).toBeVisible()
  expect((await identityOf(person.sub))?.guestUser).toMatchObject({ id: first!.guestUser.id, name: person.name })
})

test('Eine Anmeldung über Konto öffnet nie die Verwaltung', async ({ page }) => {
  // Schärfster Fall: gleiche Adresse wie ein Admin-Konto, das auch noch mit dem Teilnehmendenkonto verknüpft ist
  const person = newPerson()
  const admin = await createAccount('ADMIN', { email: person.email })
  setPerson(person)
  await kontoLogin(page)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  await prisma.user.update({ where: { id: admin.id }, data: { linkedGuestUserId: (await identityOf(person.sub))!.guestUserId } })
  await page.context().clearCookies()
  await kontoLogin(page)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  expect(await cookieNames(page)).not.toContain(SESSION_COOKIE)
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/login/)
  expect(await prisma.session.count({ where: { userId: admin.id } })).toBe(0)

  // Anbieter mit staff: false: kein Knopf im Verwaltungs-Login, und der direkte Aufruf wird abgelehnt
  await expect(page.getByRole('link', { name: /^Mit .* anmelden$/ })).toHaveCount(0)
  for (const mode of ['login', 'link', 'unfug']) {
    await page.goto(`/api/suite/login?mode=${mode}&idp=${encodeURIComponent(KONTO_ISSUER)}`)
    expect(at(page), mode).toBe('/admin/login?error=sso')
  }

  // Eine Verwaltungs-Bestätigung zählt auf dem Weg für Teilnehmende nicht
  await page.context().clearCookies()
  setPerson({ ...person, staff: true })
  await kontoLogin(page)
  await expect(page).toHaveURL(/\/mein-konto\/login\?error=sso/)
  expect(await cookieNames(page)).toEqual([])
})

test('Vorhandenes Konto wird nicht übernommen, sondern nach Anmeldung verknüpft und wieder gelöst', async ({ page }) => {
  const person = newPerson()
  const guest = await createGuestUser({ email: person.email })
  setPerson(person)
  await kontoLogin(page)
  await expect(page.getByRole('alert').filter({ hasText: 'gibt es hier bereits ein Konto' })).toBeVisible()
  expect(await identityOf(person.sub)).toBeNull()

  await passwordLogin(page, guest.email)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  await page.goto('/mein-konto/account')
  await page.getByRole('link', { name: 'Mit Konto verknüpfen' }).click()
  await expect(page.getByText('Verknüpft. Du kannst dich ab jetzt auch darüber anmelden.')).toBeVisible()
  expect((await identityOf(person.sub))?.guestUserId).toBe(guest.id)
  await expect(page.getByRole('link', { name: 'Mit Konto verknüpfen' })).toHaveCount(0)

  // Dieselbe Kennung an einem zweiten Konto, und eine zweite Kennung am selben Konto: beides nicht
  const other = await createGuestUser()
  await page.context().clearCookies()
  await plantGuestSession(page.context(), other)
  const link = `/api/suite/login?mode=participant-link&idp=${encodeURIComponent(KONTO_ISSUER)}`
  await page.goto(link)
  await expect(page.getByText('bereits mit einem anderen Konto hier verknüpft')).toBeVisible()
  await page.context().clearCookies()
  await plantGuestSession(page.context(), guest)
  setPerson(newPerson())
  await page.goto(link)
  await expect(page.getByText('bereits mit einem anderen Konto hier verknüpft')).toBeVisible()
  expect(await prisma.guestIdentity.count({ where: { guestUserId: { in: [guest.id, other.id] } } })).toBe(1)

  // Mit Passwort lässt sich die Verknüpfung lösen
  await page.goto('/mein-konto/account')
  await page.getByRole('button', { name: 'Verknüpfung entfernen' }).click()
  await expect(page.getByText('Verknüpfung entfernt.')).toBeVisible()
  expect(await identityOf(person.sub)).toBeNull()

  // Verknüpfen ohne Sitzung führt zum Login
  await page.context().clearCookies()
  await page.goto(link)
  expect(at(page)).toBe(`/mein-konto/login?next=${encodeURIComponent('/mein-konto/account')}`)
})

test('Nie bestätigte Registrierung blockiert die Adresse nicht; ohne Adresse entsteht kein Konto', async ({ page }) => {
  const person = newPerson()
  const squatter = await createGuestUser({ email: person.email, verified: false })
  setPerson(person)
  await kontoLogin(page)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  expect(await prisma.guestUser.findUnique({ where: { id: squatter.id } })).toBeNull()
  expect((await identityOf(person.sub))?.guestUser.passwordHash).toBeNull()

  await page.context().clearCookies()
  const nameless = { ...newPerson(), email: undefined }
  setPerson(nameless)
  await kontoLogin(page)
  await expect(page).toHaveURL(/\/mein-konto\/login\?error=sso/)
  expect(await identityOf(nameless.sub)).toBeNull()
})

test('Geänderte Adresse in Konto zieht mit, eine eigene hier bleibt', async ({ page }) => {
  const person = newPerson()
  const relogin = async (email: string) => {
    setPerson({ ...person, email })
    await page.context().clearCookies()
    await kontoLogin(page)
    await page.waitForURL(url => url.pathname === '/mein-konto')
    const { email: asserted, guestUser } = (await identityOf(person.sub))!
    return { asserted, local: guestUser.email }
  }
  await relogin(person.email)
  const moved = uniqueEmail('neu')
  expect(await relogin(moved)).toEqual({ asserted: moved, local: moved })

  // Belegt: bleibt, bis die Adresse frei ist
  const taken = await createGuestUser()
  expect(await relogin(taken.email)).toEqual({ asserted: moved, local: moved })

  // Hier selbst geändert: Konto überschreibt das nicht mehr
  const own = uniqueEmail('eigene')
  await prisma.guestUser.update({ where: { id: (await identityOf(person.sub))!.guestUserId }, data: { email: own } })
  const again = uniqueEmail('nochmal')
  expect(await relogin(again)).toEqual({ asserted: again, local: own })
})

test('Konto ohne Passwort: Hinweise statt Formulare, kein Bürgen für andere Tools, erstes Passwort per Mail', async ({ page }) => {
  const person = newPerson()
  setPerson(person)
  await kontoLogin(page, '/mein-konto/account')
  await expect(page.getByRole('heading', { name: 'Passwort und E-Mail-Adresse' })).toBeVisible()
  await expect(page.getByText('Du meldest dich über Konto an')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Passwort ändern' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Verknüpfung entfernen' })).toHaveCount(0)

  await page.goto(`/api/suite/authorize?${new URLSearchParams({ app: TEST_PARTICIPANT_APPS[0], state: 's'.repeat(43), kind: 'participant' })}`)
  await expect(page.getByText('Du meldest dich hier selbst über ein anderes Tool an.')).toBeVisible()

  // Login mit Passwort: dieselbe Antwort wie bei einer unbekannten Adresse
  await page.context().clearCookies()
  await page.goto('/mein-konto/login')
  await passwordLogin(page, person.email, 'irgendein langes Passwort')
  await expect(page.getByText('E-Mail oder Passwort falsch.')).toBeVisible()

  const token = unique() + unique()
  await prisma.guestUser.update({ where: { email: person.email }, data: { resetToken: sha256(token), resetTokenExpiresAt: new Date(Date.now() + 60_000) } })
  await page.goto(`/mein-konto/reset-password?token=${token}`)
  await page.locator('input[type=password]').first().fill(PASSWORD)
  await page.locator('button[type=submit]').click()
  await page.waitForURL(url => url.pathname === '/mein-konto/login')
  await passwordLogin(page, person.email)
  await expect(page.getByText(person.email)).toBeVisible()
})

test('Anbieter nicht erreichbar: Meldung, das Ziel bleibt, Login mit Passwort geht', async ({ page }) => {
  const guest = await createGuestUser()
  await page.goto(`/mein-konto/login?next=${encodeURIComponent('/mein-konto/account')}`)
  await page.getByRole('link', { name: 'Mit Nirgendwo anmelden' }).click()
  await expect(page.getByText('Das andere Tool ist gerade nicht erreichbar.')).toBeVisible()
  await passwordLogin(page, guest.email)
  await expect(page).toHaveURL(/\/mein-konto\/account$/)
  await page.getByRole('link', { name: 'Mit Nirgendwo verknüpfen' }).click()
  await expect(page).toHaveURL(/\/mein-konto\/account\?error=idp-unreachable/)
  await expect(page.getByText('Das andere Tool ist gerade nicht erreichbar.')).toBeVisible()
})

test('Doppelt geladener Rücksprung: angemeldet ohne Fehler weiter, sonst Meldung - nie eine neue Sitzung', async ({ page }) => {
  const person = newPerson()
  setPerson(person)
  await kontoLogin(page)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  const guestUserId = (await identityOf(person.sub))!.guestUserId
  const replay = lastRedirectToApp()!
  await page.goto(replay)
  expect(at(page)).toBe('/mein-konto')

  await page.context().clearCookies()
  await prisma.guestSession.deleteMany({ where: { guestUserId } })
  await page.goto(replay)
  expect(at(page)).toBe('/mein-konto/login?error=sso')
  expect(await cookieNames(page)).toEqual([])

  // Fremde Bestätigung in einem laufenden Vorgang: state passt nicht zum Cookie
  setPerson(null)
  await kontoLogin(page)
  await page.goto(replay)
  await expect(page).toHaveURL(/\/mein-konto\/login\?error=sso/)
  expect(await prisma.guestSession.count({ where: { guestUserId } })).toBe(0)

  // Kaputte Bestätigung ohne Cookie landet beim Verwaltungs-Login statt in einem Serverfehler
  await page.goto('/api/suite/callback?assertion=kaputt&state=x')
  expect(at(page)).toBe('/admin/login?error=sso')
})

test('Registrierungsseiten bieten Konto an und führen zurück zum Termin', async ({ page }) => {
  const owner = await createAccount()
  const event = await createEvent(owner, { requireGuestUser: true })
  const series = await createSeries(owner)
  for (const [path, target] of [[`/${event.slug}/registrieren`, `/${event.slug}`], [`/reihe/${series.slug}/registrieren`, `/reihe/${series.slug}`], ['/mein-konto/registrieren', '/mein-konto']]) {
    setPerson(newPerson())
    await page.context().clearCookies()
    await page.goto(path)
    await kontoButton(page).click()
    await page.waitForURL(url => url.pathname === target)
  }
})

test('Übersicht: Termine mit Antwort und Knöpfen, ohne fremde Angaben; Links melden an', async ({ page, request }) => {
  const person = newPerson()
  setPerson(person)
  await kontoLogin(page)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  const guestUserId = (await identityOf(person.sub))!.guestUserId
  const owner = await createAccount()
  const series = await createSeries(owner, { title: 'Spieleabende' })
  await prisma.guestUserSeries.create({ data: { guestUserId, seriesId: series.id } })
  const day = 24 * 60 * 60 * 1000
  const open = await createTermin(series, { title: 'Offen', date: new Date(Date.now() + 5 * day) })
  await createTermin(series, { title: 'Zu spät', date: new Date(Date.now() + 6 * day), rsvpDeadline: new Date(Date.now() - day) })
  await createTermin(series, { title: 'Vorbei', date: new Date(Date.now() - 5 * day) })
  await createTermin(series, { title: 'Ohne Datum', datePending: true, date: new Date(Date.now() + day) })
  const single = await createEvent(owner, { title: 'Sommerfest', date: new Date(Date.now() + 4 * day) })
  await linkTool(single, 'timeline', `${TEST_TIMELINE_BASE_URL}/rsvp/cmzeitplan${unique()}`)
  await linkTool(single, 'ticker', 'http://127.0.0.1:3113/t/abc')
  const participant = await prisma.participant.create({ data: { name: person.name, guestUserId, isVerified: true, email: person.email, allergies: 'Nüsse' } })
  await prisma.rsvp.create({ data: { eventId: single.id, participantId: participant.id, isAttending: true } })

  const ask = (body: string, base = KONTO_BASE_URL) => request.post(`${base}/api/suite/overview`, { data: body, headers: { 'Content-Type': 'text/plain' } })
  const response = await ask(overviewRequest(person.sub))
  expect(response.status()).toBe(200)
  expect(response.headers()['cache-control']).toBe('no-store')
  const raw = await response.text()
  expect(raw).not.toMatch(/Nüsse|editToken/)
  expect(raw).not.toContain(person.email)
  const items = parseOverviewResponse(JSON.parse(raw), KONTO_BASE_URL)!
  expect(items.map(i => i.title)).toEqual(['Sommerfest', 'Offen', 'Zu spät', 'Ohne Datum'])
  expect(items[0]).toMatchObject({ badge: 'Zugesagt', tone: 'positive', at: single.date.toISOString(), links: [{ label: '🕒 Zeitplan' }] })
  expect(items[0].links).toHaveLength(1)
  expect(items[0].todo).toBeUndefined()
  expect(items[1]).toMatchObject({ detail: 'Spieleabende', todo: true, at: open.date.toISOString() })
  expect(items[2].todo).toBeUndefined()
  expect(items[3]).toMatchObject({ detail: 'Spieleabende · Datum wird noch abgestimmt', todo: true })
  expect(items[3].at).toBeUndefined()

  // Antwort ohne Konto mit derselben Adresse: ein Hinweis vorneweg (app/lib/save-answer.ts), ohne Namen
  const early = await createEvent(owner, { title: 'Früh zugesagt', date: new Date(Date.now() + 2 * day) })
  const anonymous = await prisma.participant.create({ data: { name: 'Vorab', email: person.email } })
  await prisma.rsvp.create({ data: { eventId: early.id, participantId: anonymous.id, isAttending: true } })
  const withHint = parseOverviewResponse(await (await ask(overviewRequest(person.sub))).json(), KONTO_BASE_URL)!
  expect(withHint).toHaveLength(5)
  expect(withHint[0]).toMatchObject({ title: 'Eine Antwort ohne Anmeldung', detail: 'In „Mein Konto“ speichern', todo: true })

  // Der Link öffnet den Termin, auch wenn die Sitzung hier abgelaufen ist
  await page.context().clearCookies()
  await page.goto(items[1].url)
  await page.waitForURL(url => url.pathname === `/reihe/${series.slug}/${open.slug}`)
  expect(await cookieNames(page)).toContain(GUEST_SESSION_COOKIE)

  // Unbekannte Kennung: leer. Falsch adressiert, fremder Anbieter, Unsinn, Instanz ohne Anbieter: abgelehnt
  expect(await (await ask(overviewRequest('niemand'))).json()).toEqual({ version: 1, items: [] })
  expect((await ask(overviewRequest(person.sub, { audience: 'http://localhost:2999' }))).status()).toBe(401)
  expect((await ask(overviewRequest(person.sub, { issuer: UNREACHABLE_IDP }))).status()).toBe(401)
  expect((await ask('unfug')).status()).toBe(401)
  expect((await ask('x'.repeat(6_000))).status()).toBe(400)
  expect((await ask(overviewRequest(person.sub), BASE_URL)).status()).toBe(401)
})

test('Auskunft nennt die Verknüpfung, Löschen des Kontos entfernt sie', async ({ page }) => {
  const person = newPerson()
  setPerson(person)
  await kontoLogin(page)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  const run = (...args: string[]) => JSON.parse(execFileSync('node', ['auskunft.js', person.email, ...args], { env: { ...process.env, DATABASE_URL: 'file:./test.db' }, encoding: 'utf8' }))
  expect(run().daten.teilnehmendenkonten[0].identities[0]).toMatchObject({ issuer: KONTO_ISSUER, subject: person.sub })
  run('--loeschen', '--ja')
  expect(await identityOf(person.sub)).toBeNull()
})

test('Ohne Anbieter (erste Instanz) erscheint kein Knopf', async ({ page }) => {
  for (const path of ['/mein-konto/login', '/mein-konto/registrieren']) {
    await page.goto(BASE_URL + path)
    await expect(page.getByLabel('Passwort')).toBeVisible()
    await expect(page.getByTestId('participant-idps')).toHaveCount(0)
  }
  await plantGuestSession(page.context(), await createGuestUser())
  await page.goto(`${BASE_URL}/mein-konto/account`)
  await expect(page.getByRole('heading', { name: 'Passwort ändern' })).toBeVisible()
  await expect(page.getByTestId('guest-identities')).toHaveCount(0)
  await page.goto(`${BASE_URL}/api/suite/login?mode=participant&idp=${encodeURIComponent(KONTO_ISSUER)}`)
  expect(at(page)).toBe('/mein-konto/login?error=sso')
})

test('Barrierefreiheit: Anmeldung und Einstellungen, hell und dunkel', async ({ page }) => {
  test.setTimeout(90_000)
  const check = async (path: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      expect(violations.map(v => `${path} (${colorScheme}) ${v.id}: ${v.nodes[0].html.slice(0, 160)}`)).toEqual([])
    }
  }
  await check('/mein-konto/login?error=email-taken')
  await check('/mein-konto/registrieren')
  const person = newPerson()
  setPerson(person)
  await kontoLogin(page)
  await page.waitForURL(url => url.pathname === '/mein-konto')
  await check('/mein-konto/account?linked=1')
  await prisma.guestUser.update({ where: { email: person.email }, data: { passwordHash: 'x' } })
  await check('/mein-konto/account?unlinked=1')
})
