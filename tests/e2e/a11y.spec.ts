import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { createAccount, createEvent, createRsvp, createSeries, createTermin, login } from './helpers'

// Barrierefreiheit (Idee Q11, suite-kit docs/KONVENTIONEN.md „Tests“): axe prüft die wichtigsten Seiten für Gäste und
// Verwaltung nach WCAG 2.1 A/AA, hell und dunkel. Ein Befund lässt den Test scheitern - Ausnahmen nur mit Begründung
// hier im Test.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

/** Prüft jede Seite hell und dunkel und meldet alle Befunde auf einmal (Seite, Schema, Regel, Elemente). */
async function check(page: Page, paths: string[]) {
  const found: string[] = []
  for (const path of paths) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
      for (const v of violations) {
        found.push(`${path} (${colorScheme}) ${v.id}: ${v.help}\n${v.nodes.slice(0, 6).map(n => `    ${n.target.join(' ')} | ${n.html.slice(0, 160)} | ${n.failureSummary?.split('\n').slice(1).join(' ')}`).join('\n')}`)
      }
    }
  }
  expect(found).toEqual([])
}

// Je Seite zwei axe-Läufe (hell und dunkel) - auf einem ausgelasteten Rechner reichen 30 Sekunden nicht.
test.describe.configure({ timeout: 90_000 })

test('Seiten für Gäste', async ({ page }) => {
  const owner = await createAccount()
  const event = await createEvent(owner, { description: 'Grillen im Garten.', location: 'Garten', maxCapacity: 20 })
  await createRsvp(event, { name: 'Anna' })
  const series = await createSeries(owner)
  await createTermin(series)
  // Rückbestätigung (Idee L30): „Kommst du noch?“ über dem Formular
  const soon = await createEvent(owner, { date: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000), reconfirmDays: 3 })
  const { participant } = await createRsvp(soon, { name: 'Ben' })
  await check(page, ['/', `/${event.slug}`, `/${event.slug}/registrieren`, `/reihe/${series.slug}`, `/${soon.slug}?token=${participant.editToken}`, '/impressum', '/datenschutz', '/mein-konto/login', '/mein-konto/registrieren', '/admin/login'])
})

test('Seiten der Verwaltung', async ({ page }) => {
  const owner = await createAccount()
  const event = await createEvent(owner, { enableCheckin: true })
  await createRsvp(event, { name: 'Anna' })
  // Auswertung einer Reihe (Idee L31) mit einem vergangenen Termin samt Einlass
  const series = await createSeries(owner)
  const past = await createTermin(series, { date: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), enableCheckin: true })
  await createRsvp(past, { name: 'Cleo' })
  await login(page, owner.email)
  await check(page, ['/admin', `/admin/events/${event.id}`, `/admin/events/${event.id}/gaeste`, `/admin/events/${event.id}/nachrichten`, `/admin/events/${event.id}/einstellungen`, `/admin/series/${series.id}/auswertung`, '/admin/create', '/admin/account'])
})
