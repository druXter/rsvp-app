// app/links-actions.ts
'use server'

import { powError } from 'suite-kit'
import { formString } from './lib/form'
import { sendPersonalLinksLater } from './lib/my-links'
import { isSingleEmail, RSVP_LIMITS } from './lib/rsvp-input'
import { clientIp, myLinksRules, reserve } from './lib/throttle'

export type MyLinksState = { error?: string; ok?: string; email?: string } | null

/**
 * „Meine Links zuschicken“ (Startseite, Idee Q17 der Suite): Gleiche Antwort, ob es zu der Adresse etwas gibt oder
 * nicht; gesucht und verschickt wird erst danach (app/lib/my-links.ts).
 */
export async function requestMyLinks(_previous: MyLinksState, formData: FormData): Promise<MyLinksState> {
  const email = formString(formData, 'email', RSVP_LIMITS.email + 1).toLowerCase()
  if (!isSingleEmail(email)) return { error: 'Bitte gib eine gültige E-Mail-Adresse ein.', email }
  const bot = powError(formData)
  if (bot) return { error: bot, email }
  if (!(await reserve(myLinksRules(await clientIp(), email)))) {
    return { error: 'Zu viele Versuche. Bitte warte eine Stunde und versuch es dann noch einmal.', email }
  }
  sendPersonalLinksLater(email)
  return { ok: `Falls es zu ${email} aktuelle Termine oder ein Konto gibt, ist eine Mail mit deinen Links unterwegs.` }
}
