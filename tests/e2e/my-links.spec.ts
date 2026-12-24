import { expect, test, type Page } from '@playwright/test'
import { personalLinksFor } from '../../app/lib/my-links'
import {
  createAccount, createEvent, createGuestUser, createRsvp, createSeries, createTermin, prisma, uniqueEmail, uniqueIp, unique
} from './helpers'

// „Meine Links zuschicken“ (Idee Q17 der Suite): Formular auf der Startseite. Mails gehen in den Tests nirgendwohin -
// was drinstünde, liefert personalLinksFor (app/lib/my-links.ts) direkt.

const DAY = 24 * 60 * 60 * 1000

async function request(page: Page, email: string, ip = uniqueIp()) {
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': ip })
  await page.goto('/')
  await page.getByLabel('Deine E-Mail-Adresse').fill(email)
  await page.getByRole('button', { name: 'Meine Links zuschicken' }).click()
  return page.getByTestId('my-links-form')
}

async function answer(event: Awaited<ReturnType<typeof createEvent>>, email: string, isVerified = false) {
  const { participant } = await createRsvp(event)
  return prisma.participant.update({ where: { id: participant.id }, data: { email, isVerified } })
}

test('Startseite: gleiche Antwort für bekannte und unbekannte Adressen, der Link steht nie auf der Seite', async ({ page }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner)
  const known = uniqueEmail('bekannt')
  const participant = await answer(event, known)
  for (const email of [known, uniqueEmail('fremd')]) {
    const form = await request(page, email.toUpperCase())
    await expect(form.getByRole('status').filter({ hasText: `Falls es zu ${email} aktuelle Termine oder ein Konto gibt` })).toBeVisible()
    expect(await page.content()).not.toContain(participant.editToken)
    expect(await page.content()).not.toContain(event.title)
  }
  // Bisherige Links gelten weiter
  expect((await prisma.participant.findUniqueOrThrow({ where: { id: participant.id } })).editToken).toBe(participant.editToken)
})

test('Startseite: höchstens drei Anfragen je Adresse und Stunde', async ({ page }) => {
  const email = uniqueEmail('oft')
  for (let i = 0; i < 3; i++) await expect((await request(page, email)).getByText('ist eine Mail mit deinen Links unterwegs')).toBeVisible()
  await expect((await request(page, email)).getByText('Zu viele Versuche')).toBeVisible()
})

test('Links: Einzel-Event und Reihe, Schreibweise der Adresse egal, nur Aktuelles, nie Fremdes', async () => {
  const owner = await createAccount('CREATOR')
  const email = uniqueEmail('viele')
  const soon = await createEvent(owner, { date: new Date(Date.now() + 5 * DAY) })
  const past = await createEvent(owner, { date: new Date(Date.now() - 5 * DAY) })
  const strict = await createEvent(owner, { requireVerification: true })
  const series = await createSeries(owner)
  await createTermin(series, { date: new Date(Date.now() - 5 * DAY) })
  const next = await createTermin(series, { date: new Date(Date.now() + 2 * DAY) })
  await createTermin(series, { date: new Date(Date.now() + 9 * DAY) })

  const own = await answer(soon, ` ${email.replace('viele', 'Viele')} `)
  await answer(past, email)
  const unverified = await answer(strict, email)
  const member = await answer(next, email)
  const stranger = await answer(soon, uniqueEmail('fremd'))

  const { items, accountLink } = await personalLinksFor(email)
  expect(accountLink).toBeNull()
  expect(items.map(i => i.title)).toEqual([series.title, soon.title])
  expect(items[0].link).toContain(`/reihe/${series.slug}?token=${member.editToken}`)
  expect(items[1].link).toContain(`/${soon.slug}?token=${own.editToken}`)
  expect(JSON.stringify(items)).not.toContain(stranger.editToken)

  // Positivkontrolle: bestätigt ist auch der Termin mit E-Mail-Bestätigung dabei
  await prisma.participant.update({ where: { id: unverified.id }, data: { isVerified: true } })
  expect((await personalLinksFor(email)).items.map(i => i.title)).toContain(strict.title)
})

test('Links: Antworten über das Konto nur bei bestätigtem Konto', async () => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner)
  for (const verified of [true, false]) {
    const guest = await createGuestUser({ verified })
    await createRsvp(event, { guestUserId: guest.id })
    const { items, accountLink } = await personalLinksFor(guest.email)
    expect(items.map(i => i.title)).toEqual(verified ? [event.title] : [])
    expect(accountLink === null).toBe(!verified)
  }
})

test('Links: Einladungen erst nach dem Verschicken, bei Reihen nur mit Terminen des Haushalts', async () => {
  const owner = await createAccount('CREATOR')
  const email = uniqueEmail('haushalt')
  const series = await createSeries(owner, { inviteOnly: true })
  const invited = await createTermin(series, { inviteOnly: true, date: new Date(Date.now() + 9 * DAY) })
  const other = await createTermin(series, { inviteOnly: true, date: new Date(Date.now() + 2 * DAY) })
  const label = 'Familie ' + unique()
  const participant = await prisma.participant.create({ data: { name: label, email, seriesId: series.id } })
  const invitation = await prisma.invitation.create({
    data: { seriesId: series.id, participantId: participant.id, label, email, allEvents: false, events: { create: { eventId: invited.id } } }
  })
  expect((await personalLinksFor(email)).items).toEqual([])

  await prisma.invitation.update({ where: { id: invitation.id }, data: { sentAt: new Date() } })
  const { items } = await personalLinksFor(email)
  expect(items).toHaveLength(1)
  expect(items[0].link).toContain(participant.editToken)
  // Der Termin, zu dem der Haushalt nicht eingeladen ist, taucht auch nicht als „nächster“ auf
  const day = (date: Date) => date.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: 'long' })
  expect(items[0].when).toContain(day(invited.date))
  expect(items[0].when).not.toContain(day(other.date))
})
