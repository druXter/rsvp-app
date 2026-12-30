import { describe, expect, it, vi } from 'vitest'
import { accountToolLinks } from '../../app/lib/account-tools'
import { pollDeadlineText, readPollStatus } from '../../app/lib/poll-status'

vi.mock('../../app/lib/prisma', () => ({ prisma: {} }))

describe('readPollStatus (Antwort des Abstimmungstools)', () => {
  it('offen, mit und ohne Ende', () => {
    expect(readPollStatus({ open: true, closesAt: null, voted: false })).toEqual({ closesAt: null, voted: false })
    expect(readPollStatus({ open: true, closesAt: '2027-01-02T17:00:00.000Z', voted: null })).toEqual({ closesAt: new Date('2027-01-02T17:00:00Z'), voted: null })
  })
  it.each([
    null, 'offen', [], {}, { open: false, closesAt: null, voted: null }, { open: 1, closesAt: null, voted: false },
    { open: true, closesAt: 'morgen', voted: false }, { open: true, closesAt: 5, voted: false }, { open: true, closesAt: null, voted: 'nein' }, { open: true }
  ])('nicht offen oder unbrauchbar: %o', value => {
    expect(readPollStatus(value)).toBeNull()
  })
})

it('Frist in Berliner Zeit, auch in der Sommerzeit', () => {
  expect(pollDeadlineText(new Date('2027-01-02T17:00:00Z'))).toBe('Abstimmen bis Sa., 02.01., 18:00 Uhr')
  expect(pollDeadlineText(new Date('2027-07-02T22:30:00Z'))).toBe('Abstimmen bis Sa., 03.07., 00:30 Uhr')
  expect(pollDeadlineText(null)).toBe('Du hast noch nicht abgestimmt')
})

it('accountToolLinks: Die Abstimmung steht vorn, ohne sie ändert sich nichts', () => {
  const event = {
    id: 'ev', toolLinks: [], requireVerification: false, seatingRequiresPayment: false, photoUrl: null, date: new Date(), duration: 2, datePending: false
  }
  const rsvp = { isAttending: true, isOnWaitlist: false, wichtelnOptOut: false, amountCents: null, paidAt: null }
  const poll = { label: '🍕 Wohin?', href: '/api/poll-link/ev' }
  expect(accountToolLinks(event, rsvp, { isVerified: true }, undefined, poll)).toEqual([{ key: 'poll', ...poll }])
  expect(accountToolLinks(event, rsvp, { isVerified: true })).toEqual([])
})
