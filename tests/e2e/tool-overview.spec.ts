import { createServer, type Server } from 'node:http'
import { expect, test, type Browser } from '@playwright/test'
import type { GuestUser } from '@prisma/client'
import { verifyOverviewRequest } from 'suite-kit'
import { BASE_URL, createGuestUser, plantGuestSession, prisma } from './helpers'
import { TEST_PARTICIPANT_APPS } from '../../playwright.config'

// „Aus anderen Tools“ unter „Mein Konto“ (Idee Q15, suite-kit „Übersicht für Teilnehmende“): rsvp-app fragt nur Tools
// mit Freigabe, signiert, mit genau deren paarweiser Kennung. Zwei Schein-Tools prüfen die Anfrage wie ein echtes.

const ORIGIN = new URL(BASE_URL).origin
const [GOOD, BROKEN] = TEST_PARTICIPANT_APPS
const asked: { app: string; sub: string | null }[] = []
let servers: Server[] = []

test.beforeAll(async () => {
  const keys = async () => (await (await fetch(`${BASE_URL}/.well-known/suite-identity`)).json()).keys
  servers = await Promise.all(TEST_PARTICIPANT_APPS.map(app => new Promise<Server>((resolve, reject) => {
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', async () => {
        if (req.url !== '/api/suite/overview') return res.writeHead(404).end()
        const result = verifyOverviewRequest(body, { issuer: ORIGIN, audience: app, keys: await keys() })
        asked.push({ app, sub: result.ok ? result.claims.sub : null })
        if (!result.ok) return res.writeHead(401).end()
        if (app === BROKEN) return res.writeHead(500).end()
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          version: 1,
          items: [
            { title: 'Silvester-Hütte', url: `${app}/b/1`, detail: 'Du bekommst 23,40 €', badge: 'Gruppenkasse', tone: 'positive' },
            { title: 'Fremder Link', url: 'https://boese.example/b/1' }
          ]
        }))
      })
    })
    server.once('error', reject)
    server.listen(Number(new URL(app).port), '127.0.0.1', () => resolve(server))
  })))
})
test.afterAll(async () => {
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
})

async function asGuest(browser: Browser, guest: GuestUser) {
  const context = await browser.newContext()
  await plantGuestSession(context, guest)
  return context.newPage()
}

test('Mein Konto zeigt den Stand aus Tools mit Freigabe - signiert, paarweise Kennung, nur Links ins Tool', async ({ browser }) => {
  const guest = await createGuestUser()
  const page = await asGuest(browser, guest)
  // Ohne Freigabe fragt rsvp-app niemanden
  asked.length = 0
  await page.goto('/mein-konto')
  await expect(page.getByRole('heading', { name: 'Mein Konto' })).toBeVisible()
  await expect(page.getByTestId('tool-overviews')).toHaveCount(0)
  expect(asked).toEqual([])

  const subject = `paarweise-${Date.now().toString(36)}`
  await prisma.guestToolConsent.create({ data: { guestUserId: guest.id, app: GOOD, subject } })
  // Entzogen: wird nicht gefragt; das kaputte Tool fehlt einfach
  await prisma.guestToolConsent.create({ data: { guestUserId: guest.id, app: BROKEN, subject: `${subject}-b`, revokedAt: new Date() } })
  await page.reload()
  const section = page.getByTestId('tool-overviews')
  await expect(section.getByRole('link')).toHaveCount(1)
  await expect(section.getByRole('link', { name: /Silvester-Hütte/ })).toHaveAttribute('href', `${GOOD}/b/1`)
  await expect(section).toContainText('Du bekommst 23,40 €')
  expect(asked).toEqual([{ app: GOOD, sub: subject }])

  await prisma.guestToolConsent.updateMany({ where: { guestUserId: guest.id, app: BROKEN }, data: { revokedAt: null } })
  await page.reload()
  await expect(page.getByTestId('tool-overviews').getByRole('link')).toHaveCount(1)
  expect(asked.filter(a => a.app === BROKEN)).toEqual([{ app: BROKEN, sub: `${subject}-b` }])
})
