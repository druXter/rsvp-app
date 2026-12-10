// app/lib/custom-answers.ts
//
// Antworten auf die frei definierten Zusatzfragen eines Termins (formConfig.customQuestions, bis zu 3), positionsbasiert
// in Rsvp.customAnswers (JSON-Array). Für die Verwaltung (Gast eintragen, Antwort bearbeiten) - der Gast antwortet über
// app/lib/rsvp-submission.ts mit denselben Formularfeldern `customAnswer_<i>`. Rein, ohne Datenbank.
import { singleLine } from 'suite-kit/web'
import { RSVP_LIMITS } from './rsvp-input'

/** Die Zusatzfragen eines Termins aus seinem formConfig (fehlend oder kaputt: keine). */
export function customQuestionsOf(formConfig: string | null): string[] {
  if (!formConfig) return []
  try {
    const questions = JSON.parse(formConfig).customQuestions
    return Array.isArray(questions) ? questions.filter((q): q is string => typeof q === 'string') : []
  } catch {
    return []
  }
}

/** Gespeicherte Antworten lesen (kaputt oder fehlend: keine). */
export function storedCustomAnswers(value: string | null): string[] {
  if (!value) return []
  try {
    const answers = JSON.parse(value)
    return Array.isArray(answers) ? answers.map(a => (typeof a === 'string' ? a : '')) : []
  } catch {
    return []
  }
}

/**
 * Antworten aus dem Formular, eine je Frage (einzeilig wie im Formular des Gastes). tooLong nennt die erste zu lange
 * Antwort - ablehnen statt still kürzen, wo die Aktion eine Meldung zeigen kann.
 */
export function readCustomAnswers(formData: FormData, questions: readonly string[]): { answers: string[]; tooLong: string | null } {
  const answers = questions.map((_, i) => {
    const value = formData.get(`customAnswer_${i}`)
    return typeof value === 'string' ? singleLine(value) : ''
  })
  const index = answers.findIndex(a => a.length > RSVP_LIMITS.text)
  return { answers, tooLong: index < 0 ? null : `Die Antwort auf „${questions[index]}“ ist zu lang (höchstens ${RSVP_LIMITS.text} Zeichen).` }
}

/** Was in Rsvp.customAnswers steht: nur bei Zusage und nur, wenn der Termin Zusatzfragen hat (wie beim Gast). */
export function customAnswersValue(answers: readonly string[], isAttending: boolean): string | null {
  return isAttending && answers.length > 0 ? JSON.stringify(answers) : null
}
