// app/lib/suite-flow.ts
import { NextResponse } from 'next/server'
import { selfOrigin } from './suite'

const isProduction = process.env.NODE_ENV === 'production'

/**
 * Cookie des Empfängers für einen laufenden Anmeldevorgang bei einem anderen Tool
 * (Inhalt: `state`, Anbieter, Rücksprungziel, Modus). `__Host-`-Präfix aus demselben
 * Grund wie beim Session-Cookie (siehe app/lib/auth.ts).
 */
export const SUITE_STATE_COOKIE = isProduction ? '__Host-suite-state' : 'suite-state'
export const SUITE_STATE_MAX_AGE_SECONDS = 10 * 60

/**
 * login/link: Verwaltungskonto (Anmelden bzw. Verknüpfen aus einer Sitzung heraus). participant/participant-link:
 * dasselbe für ein Teilnehmendenkonto ("Mein Konto") - eigene Bestätigungsart, eigene Sitzung, eigene Tabelle.
 */
export const SUITE_MODES = ['login', 'link', 'participant', 'participant-link'] as const
export type SuiteMode = (typeof SUITE_MODES)[number]
export type SuiteFlow = { state: string; issuer: string; next: string; mode: SuiteMode }

export const isSuiteMode = (value: unknown): value is SuiteMode => SUITE_MODES.some(mode => mode === value)
export const isParticipantMode = (mode: SuiteMode) => mode === 'participant' || mode === 'participant-link'

/** Wohin es ohne (gültiges) `next` geht. */
export const DEFAULT_NEXT: Record<SuiteMode, string> = {
  login: '/admin', link: '/admin/account', participant: '/mein-konto', 'participant-link': '/mein-konto/account'
}

export function parseFlow(raw: string | undefined): SuiteFlow | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<SuiteFlow>
    if (
      typeof value.state === 'string' && typeof value.issuer === 'string' &&
      typeof value.next === 'string' && isSuiteMode(value.mode)
    ) {
      return { state: value.state, issuer: value.issuer, next: value.next, mode: value.mode }
    }
  } catch {
    // Kaputtes Cookie - wie "kein Cookie" behandeln.
  }
  return null
}

/**
 * Absolute Weiterleitung innerhalb dieses Tools. Hinter einem Reverse Proxy zeigt
 * request.url auf die interne Adresse des Containers, deshalb wird der öffentliche
 * Origin aus BASE_URL genommen. Die Antworten der Föderations-Endpunkte tragen
 * Einmal-Werte in der URL und dürfen weder gecacht werden noch per Referer an Dritte gehen.
 */
export function redirectResponse(target: string | URL, requestOrigin: string): NextResponse {
  const url = typeof target === 'string' ? new URL(target, selfOrigin() ?? requestOrigin) : target
  const response = NextResponse.redirect(url, 303)
  response.headers.set('Cache-Control', 'no-store')
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}
