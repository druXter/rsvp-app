import { describe, expect, it } from 'vitest'
import { customAnswersValue, customQuestionsOf, readCustomAnswers, storedCustomAnswers } from '../../app/lib/custom-answers'

function form(values: Record<string, string>): FormData {
  const data = new FormData()
  for (const [name, value] of Object.entries(values)) data.append(name, value)
  return data
}

describe('Zusatzfragen für die Verwaltung', () => {
  it('liest Fragen und gespeicherte Antworten robust', () => {
    expect(customQuestionsOf(JSON.stringify({ customQuestions: ['A', 3, 'B'] }))).toEqual(['A', 'B'])
    expect(customQuestionsOf(null)).toEqual([])
    expect(customQuestionsOf('kaputt')).toEqual([])
    expect(storedCustomAnswers('["x",1]')).toEqual(['x', ''])
    expect(storedCustomAnswers('{"a":1}')).toEqual([])
  })

  it('eine Antwort je Frage, einzeilig, zu lange werden gemeldet', () => {
    expect(readCustomAnswers(form({ customAnswer_0: ' Grün\nBcc: x ', customAnswer_5: 'ignoriert' }), ['Farbe', 'Zeit'])).toEqual({ answers: ['Grün Bcc: x', ''], tooLong: null })
    expect(readCustomAnswers(form({ customAnswer_1: 'x'.repeat(1001) }), ['Farbe', 'Zeit']).tooLong).toBe('Die Antwort auf „Zeit“ ist zu lang (höchstens 1000 Zeichen).')
  })

  it('gespeichert nur bei Zusage und nur mit Fragen', () => {
    expect(customAnswersValue(['a', ''], true)).toBe('["a",""]')
    expect(customAnswersValue(['a'], false)).toBeNull()
    expect(customAnswersValue([], true)).toBeNull()
  })
})
