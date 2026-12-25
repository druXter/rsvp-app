import { describe, expect, it } from 'vitest'
import { answerState } from '../../app/lib/account-events'

describe('answerState (Antwort eines Termins in "Mein Konto" und in der Übersicht)', () => {
  const rsvp = (over = {}) => ({ isAttending: true, isOnWaitlist: false, isMaybe: false, ...over })

  it.each([
    [undefined, 'open'],
    [rsvp(), 'attending'],
    [rsvp({ isOnWaitlist: true }), 'waitlist'],
    [rsvp({ isAttending: false }), 'declined'],
    [rsvp({ isAttending: false, isMaybe: true }), 'maybe']
  ])('%o -> %s', (value, expected) => {
    expect(answerState(value)).toBe(expected)
  })
})
