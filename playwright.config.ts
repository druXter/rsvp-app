import { defineConfig, devices } from '@playwright/test'
import { createHash } from 'node:crypto'

// E2E-Tests gegen eine echte, frisch gebaute Instanz (next build + next start) mit eigener
// Datenbank (prisma/test.db) - nie gegen die Entwicklungs- oder Produktivdatenbank.
//
// 127.0.0.1 statt localhost: Cookies sind nicht an Ports gebunden, eine parallel laufende
// Entwicklungsinstanz (localhost:3000) oder ein anderes Tool der Suite auf localhost würde
// sonst dieselben Cookies sehen.
const PORT = 3105
export const BASE_URL = `http://127.0.0.1:${PORT}`
export const TEST_CRON_SECRET = 'e2e-cron-secret'
// Gemeinsames HMAC-Geheimnis mit dem Abstimmungstool (POLL_VERIFICATION_SECRET) - hier ein
// reiner Testwert, damit die Tests Ergebnis-Meldungen signieren und Klick-Tokens prüfen können.
export const TEST_POLL_SECRET = 'e2e-poll-verification-secret'
// Schlüssel des PIN-Freischalt-Cookies (app/lib/pin.ts) - tests/e2e/helpers.ts unlockPin bildet den Wert damit nach
export const TEST_PIN_COOKIE_SECRET = 'e2e-pin-cookie-secret-mindestens-32-zeichen'
// Kopplung mit Seating (app/lib/seating.ts): eigenes Secret (mind. 32 Zeichen, nie das
// Abstimmungs-Secret) und ein Origin, unter dem tests/e2e/seating.spec.ts ein kleines
// Schein-Seating startet, das die Webhooks mitschreibt.
export const TEST_SEATING_SECRET = 'e2e-seating-secret-0123456789abcdef0123'
export const SEATING_PORT = 3106
export const TEST_SEATING_BASE_URL = `http://127.0.0.1:${SEATING_PORT}`
// Kopplung mit dem Zeitplan-Tool (app/lib/timeline.ts): wieder ein EIGENES Secret und ein Origin,
// unter dem tests/e2e/timeline.spec.ts ein Schein-Zeitplan startet.
export const TEST_TIMELINE_SECRET = 'e2e-timeline-secret-0123456789abcdef012'
export const TIMELINE_PORT = 3107
export const TEST_TIMELINE_BASE_URL = `http://127.0.0.1:${TIMELINE_PORT}`
// Schichten (app/lib/shift-helpers.ts): eigenes Secret; unter dem Origin läuft nichts - Schichten ruft rsvp-app auf,
// nicht umgekehrt. Die Tests spielen die Meldungen selbst (tests/e2e/shift-helpers.spec.ts).
export const TEST_SHIFTS_SECRET = 'e2e-shifts-secret-0123456789abcdef01234'
export const TEST_SHIFTS_BASE_URL = 'http://127.0.0.1:3110'
// Wichteln (app/lib/wichteln.ts): eigenes Secret und ein Origin, unter dem tests/e2e/wichteln.spec.ts einen
// Schein-Wichteln startet, der die Anstöße mitschreibt.
export const TEST_WICHTELN_SECRET = 'e2e-wichteln-secret-0123456789abcdef0123'
export const WICHTELN_PORT = 3111
export const TEST_WICHTELN_BASE_URL = `http://127.0.0.1:${WICHTELN_PORT}`
// Startseite (Idee L38, app/lib/infopage.ts): eigenes Secret; unter dem Origin läuft nichts - die Tests prüfen die
// Weiterleitung mit dem signierten Link (tests/e2e/infopage.spec.ts), Webhooks dorthin scheitern still.
export const TEST_STARTSEITE_SECRET = 'e2e-startseite-secret-0123456789abcdef01'
export const TEST_STARTSEITE_BASE_URL = 'http://127.0.0.1:3112'
// Live-Ticker (app/lib/ticker.ts): eigenes Secret und ein Origin, unter dem tests/e2e/ticker.spec.ts einen Schein-Ticker
// startet, der die Meldungen zu Kommen und Gehen mitschreibt und „Im Ticker anlegen“ beantwortet.
export const TEST_TICKER_SECRET = 'e2e-ticker-secret-0123456789abcdef012345'
export const TICKER_PORT = 3113
export const TEST_TICKER_BASE_URL = `http://127.0.0.1:${TICKER_PORT}`
// Origin des Abstimmungstools für die Terminabstimmung (app/lib/poll-date.ts): Dort läuft in den
// Tests nichts - rsvp-app prüft nur, ob eine pollUrl zu diesem Origin gehört. Ausgehende
// Zu-/Absage-Meldungen dorthin scheitern sofort (best-effort, siehe app/lib/poll-notify.ts).
export const TEST_ABSTIMMUNGSTOOL_BASE_URL = 'http://127.0.0.1:3108'
// Konto-Verbund, nur die Anbieter-Rolle für TEILNEHMENDENKONTEN (tests/e2e/suite-participant.spec.ts):
// fester Ed25519-Testschlüssel (PKCS#8 = fester Präfix + 32 Byte Seed aus einem Namen) und zwei
// Empfänger-Origins, unter denen nichts läuft - die Tests fangen die Weiterleitung dorthin im Browser ab.
export const TEST_SUITE_SIGNING_KEY = Buffer.concat([
  Buffer.from('302e020100300506032b657004220420', 'hex'),
  createHash('sha256').update('rsvp-e2e-suite').digest()
]).toString('base64url')
export const TEST_PARTICIPANT_APPS = ['http://127.0.0.1:3121', 'http://127.0.0.1:3122']
// Ein Origin, der zu keinem eingerichteten Tool gehört - für die Fälle "fremde Adresse".
export const FOREIGN_TOOL_BASE_URL = 'http://127.0.0.1:3199'
// Zweite Instanz mit demselben Build, derselben Datenbank und derselben BASE_URL, aber mit einem
// bevorzugten Anbieter (SUITE_LOGIN_REDIRECT), der nicht erreichbar ist: Die Login-Seite leitet
// weiter, die Anmeldung scheitert und landet mit Fehlermeldung beim Formular statt in einer Schleife
// (tests/e2e/login-redirect.spec.ts).
export const REDIRECT_PORT = 3109
export const UNREACHABLE_IDP = 'http://localhost:3198'
// Dritte Instanz (gleicher Build, gleiche Datenbank, EIGENE BASE_URL): "Mein Konto" nimmt zusätzlich Anmeldungen aus dem
// Tool "Konto" an (Test-Doppel in tests/e2e/konto-server.ts) und kennt einen zweiten Anbieter, der nicht erreichbar ist.
// Die erste Instanz bleibt ohne Anbieter - alle übrigen Tests belegen damit den Betrieb ohne Konto.
export const KONTO_PORT = 3114
export const KONTO_BASE_URL = `http://127.0.0.1:${KONTO_PORT}`
export const KONTO_ISSUER = 'http://localhost:3123'

// Gilt für den Server UND für die Testprozesse (tests/e2e/helpers.ts greift direkt auf die
// Datenbank zu). Relative SQLite-Pfade löst Prisma relativ zu prisma/schema.prisma auf.
process.env.DATABASE_URL = 'file:./test.db'

const SERVER_ENV: Record<string, string> = {
  DATABASE_URL: 'file:./test.db',
  BASE_URL,
  // Ein Proxy: Die Tests spielen ihn selbst und setzen X-Forwarded-For, um verschiedene
  // Besucher-IPs zu simulieren.
  TRUST_PROXY_HOPS: '1',
  CRON_SECRET: TEST_CRON_SECRET,
  PIN_COOKIE_SECRET: TEST_PIN_COOKIE_SECRET,
  // Kein Mailversand: Reset-/Bestätigungs-Mails gehen nirgendwohin (die Tests lesen Tokens
  // aus der Datenbank bzw. legen sie dort selbst an).
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  VAPID_PUBLIC_KEY: '',
  VAPID_PRIVATE_KEY: '',
  VAPID_SUBJECT: '',
  POLL_VERIFICATION_SECRET: TEST_POLL_SECRET,
  ABSTIMMUNGSTOOL_BASE_URL: TEST_ABSTIMMUNGSTOOL_BASE_URL,
  SEATING_SECRET: TEST_SEATING_SECRET,
  SEATING_BASE_URL: TEST_SEATING_BASE_URL,
  TIMELINE_SECRET: TEST_TIMELINE_SECRET,
  TIMELINE_BASE_URL: TEST_TIMELINE_BASE_URL,
  SHIFTS_SECRET: TEST_SHIFTS_SECRET,
  SHIFTS_BASE_URL: TEST_SHIFTS_BASE_URL,
  WICHTELN_SECRET: TEST_WICHTELN_SECRET,
  WICHTELN_BASE_URL: TEST_WICHTELN_BASE_URL,
  STARTSEITE_SECRET: TEST_STARTSEITE_SECRET,
  STARTSEITE_BASE_URL: TEST_STARTSEITE_BASE_URL,
  TICKER_SECRET: TEST_TICKER_SECRET,
  TICKER_BASE_URL: TEST_TICKER_BASE_URL,
  // Anbieter nur für Teilnehmendenkonten: SUITE_TRUSTED_APPS bleibt leer, Verwaltungskonten
  // werden also für niemanden bestätigt; als Empfänger (SUITE_IDPS) ist nichts eingerichtet.
  SUITE_SIGNING_KEY: TEST_SUITE_SIGNING_KEY,
  SUITE_PARTICIPANT_APPS: TEST_PARTICIPANT_APPS.join(','),
  SUITE_IDPS: '',
  SUITE_TRUSTED_APPS: '',
  TZ: 'Europe/Berlin'
}

export default defineConfig({
  testDir: './tests/e2e',
  // Alle Tests teilen sich eine Datenbank und die Drossel-Zähler - nacheinander ausführen.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  globalSetup: './tests/e2e/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    ...devices['Desktop Chrome'],
    locale: 'de-DE'
  },
  webServer: [{
    // Datenbank bei jedem Lauf frisch anlegen (nur die eigene Testdatei löschen - bewusst kein
    // `prisma db push --force-reset`, das bei falsch gesetzter DATABASE_URL eine fremde
    // Datenbank leeren würde), wie im Container migrieren, dann wie in Produktion bauen und starten.
    command: `rm -f prisma/test.db prisma/test.db-journal && node migrate-drop-seating-columns.js && npx prisma db push --skip-generate && node migrate-token-hashes.js && node migrate-tool-links.js && node migrate-persons.js && node migrate-person-details.js && node migrate-invitation-reminders.js && npx next build && npx next start -H 127.0.0.1 -p ${PORT}`,
    url: `${BASE_URL}/impressum`,
    reuseExistingServer: false,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
    // Next.js liest zusätzlich die lokale .env - bereits gesetzte Variablen (auch leere) überschreibt
    // sie aber nicht. Alles, was nach außen wirken würde (Mailversand, Push, Meldungen ans
    // Abstimmungstool, Konten-Verbund), wird deshalb hier ausdrücklich abgeschaltet.
    env: SERVER_ENV
  }, {
    // Startet nach der ersten Instanz (Playwright richtet die Server nacheinander ein) und nutzt deren Build.
    command: `npx next start -H 127.0.0.1 -p ${REDIRECT_PORT}`,
    url: `http://127.0.0.1:${REDIRECT_PORT}/impressum`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
    env: {
      ...SERVER_ENV,
      SUITE_IDPS: JSON.stringify([{ issuer: UNREACHABLE_IDP, label: 'Nirgendwo', autoProvision: false }]),
      SUITE_LOGIN_REDIRECT: UNREACHABLE_IDP
    }
  }, {
    command: `npx next start -H 127.0.0.1 -p ${KONTO_PORT}`,
    url: `${KONTO_BASE_URL}/impressum`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
    env: {
      ...SERVER_ENV,
      BASE_URL: KONTO_BASE_URL,
      SUITE_IDPS: JSON.stringify([
        { issuer: KONTO_ISSUER, label: 'Konto', participants: true, staff: false },
        { issuer: UNREACHABLE_IDP, label: 'Nirgendwo', participants: true, staff: false }
      ])
    }
  }]
})
