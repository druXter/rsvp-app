// app/lib/ticker.ts
//
// Live-Ticker (eigenes Repo, Idee N16 der Suite, dort docs/KONZEPT.md Abschnitt 16): Ein Termin mit „Kommen und Gehen“,
// der mit einem Ticker verknüpft ist (Typ `ticker` in app/lib/linked-tools.ts, beide Seiten eingetragen), meldet jeden
// Wechsel über den Vertrag `ticker-event` aus suite-kit (`presence`): wie viele kamen bzw. gingen und wie viele jetzt da
// sind. Den Beitrag formuliert der Ticker und fasst dabei 5 Minuten zu einem zusammen.
//
// Namen nur mit „Namen an den Ticker“ am Termin (Event.tickerNames) - und der Ticker zeigt sie nur, wenn er sie dort
// ebenfalls freigibt. Begleitungen ohne Namen zählen mit, stehen aber nicht in der Liste. Gesendet wird nach der
// Antwort (after), höchstens 5 Sekunden, ohne Wiederholung: Ein langsamer Ticker hält den Einlass nie auf.
import { after } from 'next/server'
import { sendTickerEvent, TICKER_NAME_MAX, TICKER_NAMES_MAX, type TickerEventData } from 'suite-kit'
import { singleLine } from 'suite-kit/web'
import { prisma } from './prisma'
import { configuredTool, resolveToolOrigin, toolDefinition, toolLinkOf, type StoredToolLink, type ToolLink } from './linked-tools'
import { TOOL_LINKS } from './linked-tools-store'
import { presentPersons } from './checkin'

/** Ein Wechsel: je Person ihr Name oder null (Begleitung ohne Namen). undo = falsch gescannt, wird zurückgenommen. */
export type PresenceChange = { arrived: (string | null)[]; left: (string | null)[]; undo?: boolean; at: Date }

function names(list: readonly (string | null)[]): string[] {
  return list
    .map(name => name ? singleLine(name).slice(0, TICKER_NAME_MAX).trim() : '')
    .filter(Boolean)
    .slice(0, TICKER_NAMES_MAX)
}

/** Daten der Meldung - Namen nur mit Freigabe am Termin. Rein. */
export function presenceData(present: number, change: PresenceChange, withNames: boolean): TickerEventData['presence'] {
  return {
    present,
    arrived: change.arrived.length,
    left: change.left.length,
    undo: !!change.undo,
    names: withNames ? { arrived: names(change.arrived), left: names(change.left) } : null
  }
}

/** Der einzige Origin, den ein Ticker-Link haben darf (TICKER_BASE_URL) - ohne kein Feld im Termin-Formular. */
export function allowedTickerOrigin(): string | null {
  return resolveToolOrigin(toolDefinition('ticker'))
}

/** Der Ticker-Link eines Termins, wenn die Anbindung eingerichtet ist und der Link gilt (Knopf „Live-Ticker“). */
export function tickerLinkOf(event: { id: string; toolLinks: StoredToolLink[] }): ToolLink | null {
  return toolLinkOf(event, 'ticker')
}

/** Termin-Formular: nur wenn das Feld gezeigt wurde (`tickerShown`), sonst bleibt es, wie es ist. */
export function readTickerSettings(formData: FormData): { tickerNames?: boolean } {
  if (!formData.has('tickerShown')) return {}
  return { tickerNames: formData.get('tickerNames') === 'on' }
}

async function sendPresence(eventId: string, change: PresenceChange) {
  const tool = configuredTool('ticker')
  if (!tool) return
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true, trackPresence: true, tickerNames: true, toolLinks: TOOL_LINKS,
      rsvps: { select: { isAttending: true, isOnWaitlist: true, hasAttended: true, leftAt: true, persons: { select: { isAttending: true, checkedInAt: true, leftAt: true } } } }
    }
  })
  const link = event?.trackPresence ? toolLinkOf(event, 'ticker') : null
  if (!event || !link) return
  const status = await sendTickerEvent({
    tickerId: link.remoteEventId, source: { type: 'rsvp', id: event.id }, ref: `presence:${change.at.getTime()}`, at: change.at,
    kind: 'presence', data: presenceData(presentPersons(event.rsvps), change, event.tickerNames)
  }, { baseUrl: tool.origin, secret: tool.secret })
  if (status !== 200) console.warn(`[ticker] Kommen und Gehen nicht gemeldet (${status ?? 'nicht erreichbar'})`)
}

/**
 * Nach einem Wechsel im Einlass (app/lib/checkin.ts): meldet ihn dem verknüpften Ticker, sobald die Antwort an den
 * Browser raus ist. Ohne eingerichtete Anbindung passiert nichts.
 */
export function notifyTickerPresence(eventId: string, change: PresenceChange) {
  if (change.arrived.length + change.left.length === 0 || !configuredTool('ticker')) return
  after(() => sendPresence(eventId, change))
}
