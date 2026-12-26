import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Browser, type Page } from '@playwright/test'
import type { Event, GuestUser } from '@prisma/client'
import { createAccount, createEvent, createGuestUser, createSeries, createTermin, PASSWORD, plantGuestSession, prisma, unique, uniqueEmail } from './helpers'

// Erst antworten, dann anmelden: Eine Antwort ohne Konto lässt sich per Knopf in "Mein Konto" speichern
// (app/lib/save-answer.ts) - über den persönlichen Link oder die gleiche Adresse, nie von selbst.

const FORM = JSON.stringify({ askEmail: true, askPhone: false, askDiet: false, askAlcohol: false })
const DAY = 24 * 60 * 60 * 1000
const soon = () => new Date(Date.now() + 3 * DAY)

async function asGuest(browser: Browser, guest: GuestUser) {
  const context = await browser.newContext()
  await plantGuestSession(context, guest)
  return context.newPage()
}

/** Antwort ohne Konto, wie nach dem Formular - die Adresse ist nicht bestätigt. */
async function anonymousAnswer(event: Event, data: { name?: string; email?: string | null; shiftHelperId?: string; isOnWaitlist?: boolean } = {}) {
  const participant = await prisma.participant.create({ data: { name: data.name ?? 'Anonym ' + unique(), email: data.email ?? null, seriesId: event.seriesId } })
  await prisma.rsvp.create({ data: { eventId: event.id, participantId: participant.id, isAttending: true, shiftHelperId: data.shiftHelperId ?? null, isOnWaitlist: data.isOnWaitlist ?? false } })
  return participant
}

const reload = (id: string) => prisma.participant.findUniqueOrThrow({ where: { id } })
const saveButton = (page: Page) => page.getByTestId('save-answer').getByRole('button', { name: 'In Mein Konto speichern' })

async function expectAccessible(page: Page) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.waitForTimeout(300) // Farbübergänge
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.html.slice(0, 160)).join(' | ')}`)).toEqual([])
  }
}

test('erst zusagen, dann anmelden: über die Erfolgsseite in Mein Konto speichern', async ({ page }) => {
  test.slow() // mehrere axe-Läufe
  const event = await createEvent(await createAccount('CREATOR'), { title: 'Erst zugesagt', formConfig: FORM, date: soon() })
  const guest = await createGuestUser()
  await page.goto(`/${event.slug}`)
  await page.getByLabel('Dein Name').fill('Anna Vorab')
  await page.locator('input[name="isAttending"][value="true"]').check()
  await page.locator('input[name="email"]').fill('anna.andere@example.test')
  await page.getByRole('button', { name: 'Antwort absenden' }).click()
  await expect(page.getByText('Danke für deine Anmeldung!')).toBeVisible()
  const before = await prisma.participant.findFirstOrThrow({ where: { rsvps: { some: { eventId: event.id } } } })
  await expectAccessible(page)

  await page.getByRole('link', { name: 'Anmelden und in „Mein Konto“ speichern' }).click()
  await page.getByLabel('E-Mail').fill(guest.email)
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Einloggen' }).click()
  await page.waitForURL(url => url.pathname === `/${event.slug}` && url.searchParams.get('token') === before.editToken)
  await expect(page.getByTestId('save-answer')).toContainText('Die Antwort von Anna Vorab')
  // Ansehen allein ordnet nichts zu
  expect((await reload(before.id)).guestUserId).toBeNull()
  await expectAccessible(page)
  await saveButton(page).click()

  await page.waitForURL(url => url.pathname === '/mein-konto')
  await expect(page.getByTestId('save-result')).toContainText('Gespeichert!')
  await expect(page.getByTestId('other-events').locator('a', { hasText: 'Erst zugesagt' })).toContainText('Zugesagt')
  const saved = await reload(before.id)
  expect(saved).toMatchObject({ guestUserId: guest.id, email: guest.email, isVerified: true, name: 'Anna Vorab' })
  expect(saved.verifiedAt).not.toBeNull()
  expect(saved.editToken).not.toBe(before.editToken)
  // Das Profil des Kontos bleibt, wie es ist
  expect((await prisma.guestUser.findUniqueOrThrow({ where: { id: guest.id } })).name).toBe(guest.name)

  // Alter Link: angemeldet die eigene Antwort, abgemeldet ein Hinweis statt einer stillen zweiten Antwort
  await page.goto(`/${event.slug}?token=${before.editToken}`)
  await expect(page.getByLabel('Dein Name')).toHaveValue('Anna Vorab')
  await expect(page.getByTestId('invalid-link')).toHaveCount(0)
  await page.context().clearCookies()
  await page.reload()
  await expect(page.getByTestId('invalid-link')).toContainText('Anmelden')
  await expect(page.getByLabel('Dein Name')).toHaveValue('')
  await expectAccessible(page)
})

test('Mein Konto bietet Antworten mit der eigenen Adresse an, mit Namen und nur aktuelle', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const guest = await createGuestUser()
  const event = await createEvent(owner, { title: 'Gleiche Adresse', formConfig: FORM, date: soon() })
  const past = await createEvent(owner, { title: 'Längst vorbei', formConfig: FORM, date: new Date(Date.now() - 9 * DAY) })
  const mine = await anonymousAnswer(event, { name: 'Ben', email: ` ${guest.email.toUpperCase()}` })
  const partner = await anonymousAnswer(event, { name: 'Carla', email: guest.email })
  await anonymousAnswer(past, { email: guest.email })
  await prisma.participantPushSubscription.create({ data: { participantId: mine.id, endpoint: `https://push.example.test/${unique()}`, p256dh: 'x', auth: 'y' } })
  // Früher ausgeblendete Einladung: nach dem Speichern wieder da
  await prisma.guestUserEvent.create({ data: { guestUserId: guest.id, eventId: event.id, hiddenAt: new Date() } })

  const page = await asGuest(browser, guest)
  await page.goto('/mein-konto')
  const box = page.getByTestId('savable-answers')
  await expect(box.getByRole('listitem')).toHaveCount(2)
  await expect(box).not.toContainText('Längst vorbei')
  await expectAccessible(page)
  await box.getByRole('button', { name: 'Antwort von Ben zu Gleiche Adresse speichern' }).click()

  await expect(page.getByTestId('save-result')).toContainText('Push-Nachrichten')
  await expect(page.getByTestId('other-events').locator('a', { hasText: 'Gleiche Adresse' })).toContainText('Zugesagt')
  // Die zweite Person bleibt, wie sie ist - das Konto hat zu diesem Termin jetzt seine Antwort
  await expect(box).toHaveCount(0)
  expect(await reload(mine.id)).toMatchObject({ guestUserId: guest.id, email: guest.email, isVerified: true })
  expect((await reload(partner.id)).guestUserId).toBeNull()
  expect(await prisma.participantPushSubscription.count({ where: { participantId: mine.id } })).toBe(0)

  // Ihr Link: ein Hinweis auf die eigene Antwort, kein Knopf
  await page.goto(`/${event.slug}?token=${partner.editToken}`)
  await expect(page.getByTestId('save-answer')).toContainText('Antwort von Carla')
  await expect(saveButton(page)).toHaveCount(0)
})

test('ohne Nachweis geht nichts: fremde Kennung, fremdes Konto, Helfer-Zusage aus Schichten', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const guest = await createGuestUser()
  const event = await createEvent(owner, { formConfig: FORM, date: soon() })
  const other = await createEvent(owner, { formConfig: FORM, date: soon() })
  await anonymousAnswer(event, { email: guest.email })
  const foreign = await anonymousAnswer(other, { email: uniqueEmail('fremd') })
  const owned = await prisma.participant.create({ data: { name: 'Vergeben', email: guest.email, guestUserId: (await createGuestUser()).id } })
  await prisma.rsvp.create({ data: { eventId: other.id, participantId: owned.id, isAttending: true } })

  const page = await asGuest(browser, guest)
  for (const target of [foreign, owned]) {
    await page.goto('/mein-konto')
    await page.locator('input[name="participantId"]').evaluate((input, id) => { (input as HTMLInputElement).value = id }, target.id)
    await page.getByTestId('savable-answers').getByRole('button').click()
    await expect(page.getByTestId('save-result')).toContainText('nicht geklappt')
    expect((await reload(target.id))).toMatchObject({ guestUserId: target.guestUserId, editToken: target.editToken })
  }

  // Schichten führt Name und Adresse: nur mit derselben Adresse, auch über den Link
  const helper = await anonymousAnswer(await createEvent(owner, { date: soon() }), { email: uniqueEmail('helfer'), shiftHelperId: unique() })
  const slug = (await prisma.rsvp.findFirstOrThrow({ where: { participantId: helper.id }, include: { event: true } })).event.slug
  await page.goto(`/${slug}?token=${helper.editToken}`)
  await expect(page.getByLabel('Dein Name')).toBeVisible()
  await expect(page.getByTestId('save-answer')).toHaveCount(0)
})

test('zwischen Ansehen und Speichern selbst geantwortet: die andere Antwort bleibt unverändert', async ({ browser }) => {
  const guest = await createGuestUser()
  const event = await createEvent(await createAccount('CREATOR'), { formConfig: FORM, date: soon() })
  const answer = await anonymousAnswer(event, { name: 'Dora' })
  const page = await asGuest(browser, guest)
  await page.goto(`/${event.slug}?token=${answer.editToken}`)
  await expect(saveButton(page)).toBeVisible()
  const own = await prisma.participant.create({ data: { name: guest.name, email: guest.email, guestUserId: guest.id, isVerified: true } })
  await prisma.rsvp.create({ data: { eventId: event.id, participantId: own.id, isAttending: false } })
  await saveButton(page).click()
  await expect(page.getByTestId('save-result')).toContainText('schon geantwortet')
  expect(await reload(answer.id)).toMatchObject({ guestUserId: null, editToken: answer.editToken, email: null, isVerified: false })
})

test('Reihe mit Verifizierungs-Pflicht: Speichern bestätigt die Adresse, vergibt den Platz und tritt der Reihe bei', async ({ browser }) => {
  const guest = await createGuestUser()
  const series = await createSeries(await createAccount('CREATOR'), { title: 'Reihe mit Pflicht', askEmail: true, requireVerification: true })
  const termin = await createTermin(series, { title: 'Erster Abend', date: soon(), maxCapacity: 1 })
  const answer = await anonymousAnswer(termin, { name: 'Emil', isOnWaitlist: true })
  const page = await asGuest(browser, guest)
  await page.goto(`/reihe/${series.slug}/${termin.slug}?token=${answer.editToken}`)
  await saveButton(page).click()
  await expect(page.getByTestId('save-result')).toContainText('Gespeichert!')
  await expect(page.getByRole('heading', { name: 'Reihe mit Pflicht' })).toBeVisible()
  await expect(page.locator('a', { hasText: 'Erster Abend' })).toContainText('Zugesagt')
  expect((await prisma.rsvp.findFirstOrThrow({ where: { participantId: answer.id } })).isOnWaitlist).toBe(false)
  expect(await prisma.guestUserSeries.count({ where: { guestUserId: guest.id, seriesId: series.id } })).toBe(1)

  // Ungültiger Link auf der Reihen-Seite
  const anonymous = await (await browser.newContext()).newPage()
  await anonymous.goto(`/reihe/${series.slug}/${termin.slug}?token=${answer.editToken}`)
  await expect(anonymous.getByTestId('invalid-link')).toBeVisible()
})

test('Einladungsmodus: kein Angebot', async ({ browser }) => {
  const guest = await createGuestUser()
  const event = await createEvent(await createAccount('CREATOR'), { date: soon(), inviteOnly: true })
  const answer = await anonymousAnswer(event, { email: guest.email })
  const page = await asGuest(browser, guest)
  await page.goto('/mein-konto')
  await expect(page.getByRole('heading', { name: 'Mein Konto' })).toBeVisible()
  await expect(page.getByTestId('savable-answers')).toHaveCount(0)
  expect((await reload(answer.id)).guestUserId).toBeNull()
})
