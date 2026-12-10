import { expect, test, type Browser, type Page } from '@playwright/test'
import type { User } from '@prisma/client'
import { BASE_URL, cookieHeader, createAccount, createEvent, login, prisma, readForm, submitForm, unique, uniqueEmail } from './helpers'

// Gäste von Hand eintragen (Reiter „Gäste“, app/admin/manual-rsvp-actions.ts): Zusage, Vielleicht oder Absage mit
// optionaler Adresse, die nur mit Haken als bestätigt gilt, Mail nur auf Wunsch, dazu eine interne Notiz.

const DAY = 24 * 60 * 60 * 1000

async function pageFor(browser: Browser, user: User | null): Promise<Page> {
  const page = await browser.newPage()
  if (user) {
    await login(page, user.email)
    await expect(page).toHaveURL(`${BASE_URL}/admin`)
  }
  return page
}

async function addGuest(page: Page, fields: { name: string; status: 'Zusage' | 'Vielleicht' | 'Absage'; email?: string; verified?: boolean; sendMail?: boolean; note?: string }) {
  const panel = page.getByTestId('manual-rsvp')
  if (!(await panel.evaluate(el => (el as HTMLDetailsElement).open))) await panel.getByText('+ Gast eintragen').click()
  await panel.getByLabel('Name').fill(fields.name)
  await panel.getByLabel('Antwort').selectOption({ label: fields.status })
  await panel.getByLabel('E-Mail (optional)').fill(fields.email ?? '')
  await panel.getByLabel(/Adresse ist bestätigt/).setChecked(!!fields.verified)
  await panel.getByLabel('Mail an den Gast schicken').setChecked(!!fields.sendMail)
  await panel.getByLabel('Notiz (nur für euch)').fill(fields.note ?? '')
  await panel.getByRole('button', { name: 'Eintragen' }).click()
}

test('Zusage, Vielleicht und Absage eintragen - Adresse nur mit Haken bestätigt, doppelte Adresse abgelehnt', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner, { allowMaybe: true, requireVerification: true, date: new Date(Date.now() + 10 * DAY) })
  const page = await pageFor(browser, owner)
  await page.goto(`/admin/events/${event.id}/gaeste`)

  const unverified = uniqueEmail('hand')
  await addGuest(page, { name: 'Ulla Unbestätigt', status: 'Zusage', email: unverified })
  await expect(page.getByTestId('manual-rsvp-saved')).toBeVisible()
  await addGuest(page, { name: 'Bea Bestätigt', status: 'Zusage', email: uniqueEmail('hand'), verified: true })
  await expect(page.getByTestId('guest-row')).toHaveCount(2)
  await addGuest(page, { name: 'Vito Vielleicht', status: 'Vielleicht', email: uniqueEmail('hand') })
  await expect(page.getByTestId('guest-row')).toHaveCount(3)
  await addGuest(page, { name: 'Anton Absage', status: 'Absage' })
  await expect(page.getByTestId('guest-row')).toHaveCount(4)

  const rows = await prisma.rsvp.findMany({ where: { eventId: event.id }, include: { participant: true } })
  const byName = (name: string) => rows.find(r => r.participant.name === name)!
  expect(byName('Ulla Unbestätigt')).toMatchObject({ isAttending: true, isOnWaitlist: false, isMaybe: false })
  expect(byName('Ulla Unbestätigt').participant).toMatchObject({ email: unverified, isVerified: false, verifiedAt: null })
  expect(byName('Bea Bestätigt').participant.isVerified).toBe(true)
  expect(byName('Bea Bestätigt').participant.verifiedAt).not.toBeNull()
  expect(byName('Vito Vielleicht')).toMatchObject({ isAttending: false, isMaybe: true })
  expect(byName('Vito Vielleicht').maybeRemindAt).not.toBeNull()
  expect(byName('Vito Vielleicht').participant.isVerified).toBe(false)
  expect(byName('Anton Absage')).toMatchObject({ isAttending: false, isMaybe: false, maybeRemindAt: null })
  expect(byName('Anton Absage').participant.email).toBeNull()
  // Ohne „Mail an den Gast schicken“ auch kein Bestätigungslink
  expect(rows.every(r => r.participant.verifyToken === null)).toBe(true)

  // Nicht bestätigt mit Verifizierungs-Pflicht: wie bei einem Gast, der den Link noch nicht geklickt hat
  const ullaRow = page.getByTestId('guest-row').filter({ hasText: 'Ulla Unbestätigt' })
  await ullaRow.getByText('Details').click()
  await expect(ullaRow.getByText('Bestätigung ausstehend')).toBeVisible()

  // Dieselbe Adresse (andere Schreibweise) ein zweites Mal: Meldung, nichts gespeichert
  await addGuest(page, { name: 'Ulla Doppelt', status: 'Absage', email: unverified.toUpperCase() })
  await expect(page.getByTestId('settings-error')).toContainText('gibt es schon eine Antwort')
  expect(await prisma.rsvp.count({ where: { eventId: event.id } })).toBe(4)
  await page.close()
})

test('ohne „Vielleicht“ am Termin kein Vielleicht, im Einladungsmodus kein Formular', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner)
  const invite = await createEvent(owner, { inviteOnly: true })
  const page = await pageFor(browser, owner)

  await page.goto(`/admin/events/${event.id}/gaeste`)
  await page.getByText('+ Gast eintragen').click()
  await expect(page.getByLabel('Antwort').locator('option')).toHaveText(['Zusage', 'Absage'])
  const form = await readForm(page, '[data-testid="manual-rsvp"] form')
  await submitForm(page, form, { name: 'Erzwungen ' + unique(), status: 'maybe' })
  expect(await prisma.rsvp.count({ where: { eventId: event.id } })).toBe(0)
  // Positivkontrolle: dasselbe Formular mit Zusage wirkt
  await submitForm(page, form, { name: 'Erlaubt ' + unique(), status: 'yes' })
  expect(await prisma.rsvp.count({ where: { eventId: event.id } })).toBe(1)

  await page.goto(`/admin/events/${invite.id}/gaeste`)
  await expect(page.getByTestId('manual-rsvp')).toHaveCount(0)
  await submitForm(page, form, { eventId: invite.id, name: 'Uneingeladen ' + unique(), status: 'yes' })
  expect(await prisma.rsvp.count({ where: { eventId: invite.id } })).toBe(0)
  await page.close()
})

test('Rechte: fremdes Konto und ohne Sitzung wirkungslos, Moderator*in des Events schon', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const stranger = await createAccount('CREATOR')
  const moderator = await createAccount('MODERATOR')
  const event = await createEvent(owner)
  await prisma.resourceAccess.create({ data: { userId: moderator.id, eventId: event.id } })

  const ownerPage = await pageFor(browser, owner)
  await ownerPage.goto(`/admin/events/${event.id}/gaeste`)
  const form = await readForm(ownerPage, '[data-testid="manual-rsvp"] form')

  const strangerPage = await pageFor(browser, stranger)
  await submitForm(strangerPage, form, { name: 'Fremd', status: 'yes' })
  const anonymous = await pageFor(browser, null)
  await submitForm(anonymous, form, { name: 'Anonym', status: 'yes' })
  expect(await prisma.rsvp.count({ where: { eventId: event.id } })).toBe(0)

  const modPage = await pageFor(browser, moderator)
  const response = await submitForm(modPage, form, { name: 'Von Moderation', status: 'yes' })
  expect(response.status()).toBeLessThan(400)
  const rsvps = await prisma.rsvp.findMany({ where: { eventId: event.id }, include: { participant: true } })
  expect(rsvps.map(r => r.participant.name)).toEqual(['Von Moderation'])
  for (const p of [ownerPage, strangerPage, anonymous, modPage]) await p.close()
})

test('Mail auf Wunsch: unbestätigte Zusage mit Verifizierungs-Pflicht bekommt einen Bestätigungslink', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner, { requireVerification: true })
  const page = await pageFor(browser, owner)
  await page.goto(`/admin/events/${event.id}/gaeste`)

  await addGuest(page, { name: 'Tina Telefon', status: 'Zusage', email: uniqueEmail('telefon'), sendMail: true })
  // Im Test gibt es keinen Mailserver: eingetragen, mit Hinweis auf den gescheiterten Versand
  await expect(page.getByTestId('manual-rsvp-saved')).toContainText('Gast eingetragen')
  const participant = await prisma.participant.findFirstOrThrow({ where: { rsvps: { some: { eventId: event.id } } } })
  expect(participant).toMatchObject({ name: 'Tina Telefon', isVerified: false })
  expect(participant.verifyToken).not.toBeNull()
  await page.close()
})

test('Bearbeiten: geänderte Adresse ist ohne Haken unbestätigt, mit Haken bestätigt, unveränderte bleibt', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner, { requireVerification: true })
  const participant = await prisma.participant.create({
    data: { name: 'Vera Verifiziert', email: uniqueEmail('vera'), isVerified: true, verifiedAt: new Date(), verifyToken: null }
  })
  const rsvp = await prisma.rsvp.create({ data: { eventId: event.id, participantId: participant.id, isAttending: true } })
  const page = await pageFor(browser, owner)
  const save = async (email: string, verified: boolean) => {
    await page.goto(`/admin/edit-rsvp/${rsvp.id}`)
    await page.getByLabel('E-Mail').fill(email)
    await page.getByLabel(/Adresse ist bestätigt/).setChecked(verified)
    await page.getByRole('button', { name: 'Änderungen speichern' }).click()
    await expect(page).toHaveURL(`${BASE_URL}/admin/events/${event.id}/gaeste`)
    return prisma.participant.findUniqueOrThrow({ where: { id: participant.id } })
  }

  await page.goto(`/admin/edit-rsvp/${rsvp.id}`)
  await expect(page.getByTestId('email-status')).toContainText('bestätigt')
  expect(await save(participant.email!, false)).toMatchObject({ isVerified: true })
  const changed = uniqueEmail('neu')
  expect(await save(changed, false)).toMatchObject({ email: changed, isVerified: false, verifiedAt: null, verifyToken: null })
  await page.goto(`/admin/edit-rsvp/${rsvp.id}`)
  await expect(page.getByTestId('email-status')).toContainText('nicht bestätigt')
  const confirmed = await save(changed, true)
  expect(confirmed.isVerified).toBe(true)
  expect(confirmed.verifiedAt).not.toBeNull()
  await page.close()
})

test('Notiz: beim Eintragen und Bearbeiten, in Liste, Suche und CSV - nie auf der Gästeseite', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner)
  const page = await pageFor(browser, owner)
  await page.goto(`/admin/events/${event.id}/gaeste`)

  const note = 'telefonisch zugesagt ' + unique()
  await addGuest(page, { name: 'Paula Telefon', status: 'Zusage', email: uniqueEmail('paula'), note })
  await expect(page.getByTestId('guest-row')).toHaveCount(1)
  await addGuest(page, { name: 'Otto Ohne', status: 'Absage' })
  await expect(page.getByTestId('guest-row')).toHaveCount(2)
  await expect(page.getByTestId('guest-row').filter({ hasText: 'Paula Telefon' }).getByTestId('guest-note')).toContainText(note)
  await expect(page.getByTestId('guest-note')).toHaveCount(1)
  const rsvp = await prisma.rsvp.findFirstOrThrow({ where: { eventId: event.id, participant: { name: 'Paula Telefon' } }, include: { participant: true, note: true } })
  expect(rsvp.note?.text).toBe(note)

  // Suche findet auch die Notiz
  await page.goto(`/admin/events/${event.id}/gaeste?q=${encodeURIComponent('telefonisch')}`)
  await expect(page.getByTestId('guest-row')).toHaveCount(1)

  // CSV-Export der Verwaltung enthält sie
  const csv = await (await page.request.get(`/api/export?eventId=${event.id}`, { headers: await cookieHeader(page.context()) })).text()
  expect(csv).toContain('Notiz (intern)')
  expect(csv).toContain(note)

  // Der Gast sieht sie nicht - auch nicht im Seitenquelltext (Positivkontrolle: seine Antwort ist geladen)
  const guest = await pageFor(browser, null)
  const response = await guest.goto(`/${event.slug}?token=${rsvp.participant.editToken}`)
  const html = await response!.text()
  expect(html).toContain(rsvp.participant.email!)
  expect(html).not.toContain(note)
  await guest.close()

  // Bearbeiten: ändern, dann leeren löscht sie
  const edit = async (text: string) => {
    await page.goto(`/admin/edit-rsvp/${rsvp.id}`)
    await page.getByLabel('Notiz (nur für euch)').fill(text)
    await page.getByRole('button', { name: 'Änderungen speichern' }).click()
    await expect(page).toHaveURL(`${BASE_URL}/admin/events/${event.id}/gaeste`)
  }
  await page.goto(`/admin/edit-rsvp/${rsvp.id}`)
  await expect(page.getByLabel('Notiz (nur für euch)')).toHaveValue(note)
  await edit('zahlt bar an der Abendkasse')
  expect((await prisma.rsvpNote.findUniqueOrThrow({ where: { rsvpId: rsvp.id } })).text).toBe('zahlt bar an der Abendkasse')
  await edit('   ')
  expect(await prisma.rsvpNote.count({ where: { rsvpId: rsvp.id } })).toBe(0)
  await expect(page.getByTestId('guest-note')).toHaveCount(0)

  // Mit der Antwort verschwindet auch die Notiz
  await edit('bleibt nicht')
  await prisma.rsvp.delete({ where: { id: rsvp.id } })
  expect(await prisma.rsvpNote.count({ where: { rsvpId: rsvp.id } })).toBe(0)
  await page.close()
})

test('Zusatzfragen: beim Eintragen und Bearbeiten wie beim Gast - positionsbasiert, nur bei Zusage', async ({ browser }) => {
  const owner = await createAccount('CREATOR')
  const event = await createEvent(owner, {
    date: new Date(Date.now() + 10 * DAY),
    formConfig: JSON.stringify({ askEmail: false, askPhone: false, askDiet: false, askAlcohol: false, customQuestions: ['Lieblingsfarbe', 'Ankunftszeit'] })
  })
  const page = await pageFor(browser, owner)
  await page.goto(`/admin/events/${event.id}/gaeste`)

  const panel = page.getByTestId('manual-rsvp')
  const open = async () => { if (!(await panel.evaluate(el => (el as HTMLDetailsElement).open))) await panel.getByText('+ Gast eintragen').click() }
  await open()
  await expect(panel.getByTestId('manual-custom-answers')).toBeVisible()
  await panel.getByLabel('Lieblingsfarbe').fill('Grün')
  await addGuest(page, { name: 'Zora Zusage', status: 'Zusage' })
  await expect(page.getByTestId('manual-rsvp-saved')).toBeVisible()
  const zora = await prisma.rsvp.findFirstOrThrow({ where: { eventId: event.id, participant: { name: 'Zora Zusage' } } })
  expect(JSON.parse(zora.customAnswers!)).toEqual(['Grün', ''])
  // Die Gästeliste zeigt die Antwort wie bei einer Antwort über das Formular
  await expect(page.getByTestId('guest-row').filter({ hasText: 'Zora Zusage' })).toContainText('Grün')

  // Absage: wie beim Gast keine Antworten gespeichert
  await open()
  await panel.getByLabel('Lieblingsfarbe').fill('Rot')
  await addGuest(page, { name: 'Anja Absage', status: 'Absage' })
  await expect(page.getByTestId('guest-row')).toHaveCount(2)
  expect((await prisma.rsvp.findFirstOrThrow({ where: { eventId: event.id, participant: { name: 'Anja Absage' } } })).customAnswers).toBeNull()

  // Zu lang: abgelehnt, nichts gespeichert
  await open()
  await panel.getByLabel('Ankunftszeit').evaluate((input: HTMLInputElement) => { input.removeAttribute('maxlength'); input.value = 'x'.repeat(1001) })
  await addGuest(page, { name: 'Lars Lang', status: 'Zusage' })
  await expect(page.getByRole('alert').filter({ hasText: 'zu lang' })).toBeVisible()
  expect(await prisma.rsvp.count({ where: { eventId: event.id, participant: { name: 'Lars Lang' } } })).toBe(0)

  // Bearbeiten: vorhandene Antworten stehen im Formular und lassen sich ändern
  await page.goto(`/admin/edit-rsvp/${zora.id}`)
  await expect(page.getByLabel('Lieblingsfarbe')).toHaveValue('Grün')
  await page.getByLabel('Ankunftszeit').fill('19 Uhr')
  await page.getByRole('button', { name: 'Änderungen speichern' }).click()
  await expect(page).toHaveURL(`${BASE_URL}/admin/events/${event.id}/gaeste`)
  expect(JSON.parse((await prisma.rsvp.findUniqueOrThrow({ where: { id: zora.id } })).customAnswers!)).toEqual(['Grün', '19 Uhr'])
})
