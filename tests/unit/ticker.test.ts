import { afterEach, describe, expect, it, vi } from 'vitest'
import { readTickerEventData } from 'suite-kit'

// app/lib/ticker.ts plant den Versand über next/server after() und liest über Prisma - hier geprüft werden nur die
// reinen Teile (Link, Daten der Meldung, Formular).
vi.mock('next/server', () => ({ after: (task: () => unknown) => task() }))
vi.mock('../../app/lib/prisma', () => ({ prisma: {} }))

const { parseToolUrl, toolDefinition, resolveToolSecret, TOOL_DEFINITIONS } = await import('../../app/lib/linked-tools')
const { presenceData, readTickerSettings, tickerLinkOf } = await import('../../app/lib/ticker')
const { CREATABLE_TOOLS } = await import('../../app/lib/linked-create')

const TICKER = 'https://ticker.example.test'
const ID = 'cmticker000000001'
const at = new Date('2026-12-11T18:00:00Z')

afterEach(() => vi.unstubAllEnvs())

describe('Live-Ticker als verknüpftes Tool', () => {
  const ticker = toolDefinition('ticker')

  it('nimmt den Link aus der Verwaltung des Tickers und den Einstieg /rsvp/<id>, beide in derselben Form', () => {
    const expected = { type: 'ticker', url: `${TICKER}/rsvp/${ID}`, origin: TICKER, remoteEventId: ID }
    expect(parseToolUrl(ticker, `${TICKER}/admin/ticker/${ID}`, TICKER)).toEqual(expected)
    expect(parseToolUrl(ticker, `${TICKER}/admin/ticker/${ID}/quellen?x=1#a`, TICKER)).toEqual(expected)
    expect(parseToolUrl(ticker, `${TICKER}/rsvp/${ID}`, TICKER)).toEqual(expected)
    expect(parseToolUrl(ticker, `${TICKER}/admin/ticker`, TICKER)).toBeNull()
    expect(parseToolUrl(ticker, `${TICKER}/admin/events/${ID}`, TICKER)).toBeNull()
    expect(parseToolUrl(ticker, `${TICKER}/admin/ticker/KAPUTT`, TICKER)).toBeNull()
    expect(parseToolUrl(ticker, `https://boese.example.test/admin/ticker/${ID}`, TICKER)).toBeNull()
    // Andere Tools ohne adminPrefix nehmen weiterhin nur ihre Form
    expect(parseToolUrl(toolDefinition('timeline'), `${TICKER}/admin/ticker/${ID}`, TICKER)).toBeNull()
  })

  it('eigenes Secret (TICKER_SECRET), „Im Ticker anlegen“, Link nur mit Einrichtung', () => {
    expect(ticker).toMatchObject({ secretEnv: 'TICKER_SECRET', baseUrlEnv: 'TICKER_BASE_URL', formField: 'tickerUrl' })
    const env = { TICKER_SECRET: 't'.repeat(40), TIMELINE_SECRET: 't'.repeat(40) }
    expect(resolveToolSecret(ticker, env, TOOL_DEFINITIONS)).toBeNull()
    expect(CREATABLE_TOOLS).toContain('ticker')
    const event = { id: 'cmrsvpevent000001', toolLinks: [{ type: 'ticker', url: `${TICKER}/rsvp/${ID}`, remoteEventId: ID }] }
    expect(tickerLinkOf(event)).toBeNull()
    vi.stubEnv('BASE_URL', 'https://rsvp.example.test')
    vi.stubEnv('TICKER_SECRET', 'x'.repeat(40))
    vi.stubEnv('TICKER_BASE_URL', `${TICKER}/`)
    expect(tickerLinkOf(event)).toMatchObject({ url: `${TICKER}/rsvp/${ID}`, remoteEventId: ID })
  })
})

describe('Kommen und Gehen an den Ticker', () => {
  it('zählt alle, Namen nur mit Freigabe und ohne namenlose Begleitungen - passt zum Vertrag', () => {
    const change = { arrived: ['Anna', null, ' Ben\n'], left: ['Carl'], at }
    const withNames = presenceData(31, change, true)
    expect(withNames).toEqual({ present: 31, arrived: 3, left: 1, undo: false, names: { arrived: ['Anna', 'Ben'], left: ['Carl'] } })
    expect(readTickerEventData('presence', withNames)).toEqual(withNames)
    const without = presenceData(31, change, false)
    expect(without).toEqual({ present: 31, arrived: 3, left: 1, undo: false, names: null })
    expect(readTickerEventData('presence', without)).toEqual(without)
    expect(presenceData(30, { arrived: ['Anna'], left: [], undo: true, at }, true)).toMatchObject({ arrived: 1, undo: true })
  })

  it('kürzt sehr lange Namen und Listen auf das, was der Vertrag annimmt', () => {
    const many = Array.from({ length: 60 }, (_, i) => `${'x'.repeat(150)}${i}`)
    const data = presenceData(60, { arrived: many, left: [], at }, true)
    expect(data.names!.arrived).toHaveLength(50)
    expect(data.names!.arrived[0]).toHaveLength(100)
    expect(readTickerEventData('presence', data)).not.toBeNull()
  })

  it('Formular: „Namen an den Ticker“ nur, wenn das Feld gezeigt wurde', () => {
    const form = new FormData()
    expect(readTickerSettings(form)).toEqual({})
    form.set('tickerShown', '1')
    expect(readTickerSettings(form)).toEqual({ tickerNames: false })
    form.set('tickerNames', 'on')
    expect(readTickerSettings(form)).toEqual({ tickerNames: true })
  })
})
