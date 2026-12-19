import { describe, expect, it } from 'vitest'
import { createGuestsReply, createWichtelOpenLink, isWichtelnConfirmed, readWichtelnChoice, readWichtelnSettings, verifyGuestsRequest, wichtelnGuestOf, wichtelnRsvpChange } from '../../app/lib/wichteln'

// Vertrag mit Wichteln (app/lib/wichteln.ts). Dieselben festen Nachrichten prüft Wichteln in tests/unit/rsvp-token.test.ts -
// so sprechen beide Seiten dasselbe Format, nicht nur diese Implementierung mit sich.
const secret = 'test-wichteln-secret-0123456789abcdef0123'
const now = new Date('2026-12-01T12:00:00Z')
const RSVP = 'https://rsvp.example.test'
const WICHTELN = 'https://wichteln.example.test'
const ids = { wichtelnEventId: 'cmwichtelevent0001', rsvpEventId: 'cmrsvpevent00000001' }

const REQUEST = 'eyJ0eXAiOiJ3aWNodGVsLWd1ZXN0cy1yZXF1ZXN0IiwiYXVkIjoiaHR0cHM6Ly9yc3ZwLmV4YW1wbGUudGVzdCIsIndpY2h0ZWxuRXZlbnRJZCI6ImNtd2ljaHRlbGV2ZW50MDAwMSIsInJzdnBFdmVudElkIjoiY21yc3ZwZXZlbnQwMDAwMDAwMSIsImlhdCI6MTc5NjEyNjQwMCwiZXhwIjoxNzk2MTI3MDAwfQ.Eqii8Zil5GboBkTm-lOe5QTA8AquwHVpb4erSn0HA-o'
const GUESTS = 'eyJ0eXAiOiJ3aWNodGVsLWd1ZXN0cyIsImF1ZCI6Imh0dHBzOi8vd2ljaHRlbG4uZXhhbXBsZS50ZXN0Iiwid2ljaHRlbG5FdmVudElkIjoiY213aWNodGVsZXZlbnQwMDAxIiwicnN2cEV2ZW50SWQiOiJjbXJzdnBldmVudDAwMDAwMDAxIiwiZ3Vlc3RzIjpbeyJyc3ZwSWQiOiJjbXJzdnBhbm5hMDAwMDAwMDEiLCJuYW1lIjoiQW5uYSIsImVtYWlsIjoiYW5uYUBleGFtcGxlLnRlc3QifV0sImlhdCI6MTc5NjEyNjQwMCwiZXhwIjoxNzk2MTI2NzAwfQ.UAwlpgCp_J-1OoYolo7_4a1Mi8EPrBjDhn2EScr-bvs'
// Seit 2026-12-19: joined bei „Häkchen gilt als Zusage“ (Anna), Bert ohne
const GUESTS_JOINED = 'eyJ0eXAiOiJ3aWNodGVsLWd1ZXN0cyIsImF1ZCI6Imh0dHBzOi8vd2ljaHRlbG4uZXhhbXBsZS50ZXN0Iiwid2ljaHRlbG5FdmVudElkIjoiY213aWNodGVsZXZlbnQwMDAxIiwicnN2cEV2ZW50SWQiOiJjbXJzdnBldmVudDAwMDAwMDAxIiwiZ3Vlc3RzIjpbeyJyc3ZwSWQiOiJjbXJzdnBhbm5hMDAwMDAwMDEiLCJuYW1lIjoiQW5uYSIsImVtYWlsIjoiYW5uYUBleGFtcGxlLnRlc3QiLCJqb2luZWQiOnRydWV9LHsicnN2cElkIjoiY21yc3ZwYmVydDAwMDAwMDAxIiwibmFtZSI6IkJlcnQiLCJlbWFpbCI6ImJlcnRAZXhhbXBsZS50ZXN0In1dLCJpYXQiOjE3OTYxMjY0MDAsImV4cCI6MTc5NjEyNjcwMH0.UAU3psCRm2TZL4P8jx8_I8Bm8Y_jIFWGhD-gYp1zTiY'
// „🎁 Zum Wichteln“ (wichtel-open, seit 2026-12-19) - dieselbe Nachricht prüft Wichteln
const OPEN = 'eyJ0eXAiOiJ3aWNodGVsLW9wZW4iLCJhdWQiOiJodHRwczovL3dpY2h0ZWxuLmV4YW1wbGUudGVzdCIsIndpY2h0ZWxuRXZlbnRJZCI6ImNtd2ljaHRlbGV2ZW50MDAwMSIsInJzdnBFdmVudElkIjoiY21yc3ZwZXZlbnQwMDAwMDAwMSIsInJzdnBJZCI6ImNtcnN2cGFubmEwMDAwMDAwMSIsImlhdCI6MTc5NjEyNjQwMCwiZXhwIjoxNzk2MTI2NTIwfQ.OyxIJzVoPB1PzAgmOZZQaeShwvj8lbdcRwml1QpMNsI'
const CHANGE = 'eyJ0eXAiOiJyc3ZwLWNoYW5nZSIsImF1ZCI6Imh0dHBzOi8vd2ljaHRlbG4uZXhhbXBsZS50ZXN0Iiwid2ljaHRlbG5FdmVudElkIjoiY213aWNodGVsZXZlbnQwMDAxIiwicnN2cEV2ZW50SWQiOiJjbXJzdnBldmVudDAwMDAwMDAxIiwiaWF0IjoxNzk2MTI2NDAwLCJleHAiOjE3OTYxMjcwMDB9.2uE_YWKrcp2OS1wwi54Zlk5T4TvHbkZ6CdZbcmaiT00'

describe('wichtel-guests-request', () => {
  it('liest die feste Anfrage von Wichteln', () => {
    expect(verifyGuestsRequest(REQUEST, { secret, audience: RSVP, now })).toEqual(ids)
  })

  it('lehnt falsches Secret, falschen Empfänger, andere Arten und Ablauf ab', () => {
    expect(verifyGuestsRequest(REQUEST, { secret: 'x'.repeat(40), audience: RSVP, now })).toBeNull()
    expect(verifyGuestsRequest(REQUEST, { secret, audience: WICHTELN, now })).toBeNull()
    expect(verifyGuestsRequest(CHANGE, { secret, audience: WICHTELN, now })).toBeNull()
    expect(verifyGuestsRequest(REQUEST, { secret, audience: RSVP, now: new Date('2026-12-01T12:10:01Z') })).toBeNull()
  })
})

describe('wichtel-guests und rsvp-change', () => {
  it('feste Antworten wie in Wichteln', () => {
    expect(createGuestsReply({ aud: WICHTELN, ...ids, guests: [{ rsvpId: 'cmrsvpanna00000001', name: 'Anna', email: 'anna@example.test' }] }, secret, now)).toBe(GUESTS)
    expect(createGuestsReply({ aud: WICHTELN, ...ids, guests: [
      { rsvpId: 'cmrsvpanna00000001', name: 'Anna', email: 'anna@example.test', joined: true }, { rsvpId: 'cmrsvpbert00000001', name: 'Bert', email: 'bert@example.test' }
    ] }, secret, now)).toBe(GUESTS_JOINED)
    const link = { type: 'wichteln', url: `${WICHTELN}/rsvp/${ids.wichtelnEventId}`, origin: WICHTELN, remoteEventId: ids.wichtelnEventId }
    expect(wichtelnRsvpChange({ link, secret, rsvpEventId: ids.rsvpEventId, now })).toBe(CHANGE)
  })
})

describe('wichtelnGuestOf', () => {
  const rsvp = { id: 'r1', isAttending: true, isOnWaitlist: false }
  const participant = { name: ' Anna ', email: 'Anna@Example.test', isVerified: false }

  it('Zusage mit Adresse zählt, Adresse klein, Name ohne Leerraum', () => {
    expect(wichtelnGuestOf(rsvp, participant, false)).toEqual({ rsvpId: 'r1', name: 'Anna', email: 'anna@example.test' })
  })

  it('nicht ohne Zusage, auf der Warteliste, ohne Adresse oder unbestätigt bei Bestätigungspflicht', () => {
    expect(wichtelnGuestOf({ ...rsvp, isAttending: false }, participant, false)).toBeNull()
    expect(wichtelnGuestOf({ ...rsvp, isOnWaitlist: true }, participant, false)).toBeNull()
    expect(wichtelnGuestOf(rsvp, { ...participant, email: null }, false)).toBeNull()
    expect(wichtelnGuestOf(rsvp, participant, true)).toBeNull()
    expect(wichtelnGuestOf(rsvp, { ...participant, isVerified: true }, true)).not.toBeNull()
  })
})

describe('Häkchen gilt als Zusage (Event.wichtelnDirectJoin)', () => {
  const rsvp = { id: 'r1', isAttending: true, isOnWaitlist: false }
  const participant = { name: 'Anna', email: 'anna@example.test', isVerified: false }
  const form = (entries: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(entries)) f.set(k, v); return f }

  it('joined nur mit directJoin UND selbst gesetztem Häkchen', () => {
    expect(wichtelnGuestOf({ ...rsvp, wichtelnOptIn: true }, participant, false, true)).toEqual({ rsvpId: 'r1', name: 'Anna', email: 'anna@example.test', joined: true })
    expect(wichtelnGuestOf({ ...rsvp, wichtelnOptIn: true }, participant, false, false)).not.toHaveProperty('joined')
    expect(wichtelnGuestOf({ ...rsvp, wichtelnOptIn: false }, participant, false, true)).not.toHaveProperty('joined')
  })

  it('Formular: Opt-in nur im Ablauf „direct“, ohne Häkchen keine Einladung, ohne Feld unverändert', () => {
    expect(readWichtelnChoice(form({ wichtelnShown: 'direct', wichtelnJoin: 'on' }))).toEqual({ wichtelnOptOut: false, wichtelnOptIn: true })
    expect(readWichtelnChoice(form({ wichtelnShown: 'direct' }))).toEqual({ wichtelnOptOut: true, wichtelnOptIn: false })
    expect(readWichtelnChoice(form({ wichtelnShown: '1', wichtelnJoin: 'on' }))).toEqual({ wichtelnOptOut: false, wichtelnOptIn: false })
    expect(readWichtelnChoice(form({}))).toEqual({})
    expect(readWichtelnSettings(form({ wichtelnSettingsShown: '1', wichtelnDirectJoin: 'on' }))).toEqual({ wichtelnDirectJoin: true })
    expect(readWichtelnSettings(form({ wichtelnSettingsShown: '1' }))).toEqual({ wichtelnDirectJoin: false })
    expect(readWichtelnSettings(form({}))).toEqual({})
  })
})

describe('wichtel-open („🎁 Zum Wichteln“)', () => {
  it('feste Nachricht wie in Wichteln, 2 Minuten gültig', () => {
    const link = { type: 'wichteln', url: `${WICHTELN}/rsvp/${ids.wichtelnEventId}`, origin: WICHTELN, remoteEventId: ids.wichtelnEventId }
    expect(createWichtelOpenLink({ link, rsvpEventId: ids.rsvpEventId, rsvpId: 'cmrsvpanna00000001' }, secret, { now })).toBe(OPEN)
  })

  it('zählt nur Zusagen, die beim Wichteln nicht abgewählt sind', () => {
    const rsvp = { isAttending: true, isOnWaitlist: false, wichtelnOptOut: false }
    expect(isWichtelnConfirmed(rsvp, { isVerified: false }, false)).toBe(true)
    expect(isWichtelnConfirmed({ ...rsvp, wichtelnOptOut: true }, { isVerified: false }, false)).toBe(false)
    expect(isWichtelnConfirmed({ ...rsvp, isOnWaitlist: true }, { isVerified: false }, false)).toBe(false)
    expect(isWichtelnConfirmed(rsvp, { isVerified: false }, true)).toBe(false)
  })
})
