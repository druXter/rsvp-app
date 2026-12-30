// app/lib/guest-list-notice.ts
// Eigene Datei ohne Datenbank: Das Formular (Client-Komponente) braucht nur die Texte. Was die Liste zeigt: app/lib/guest-list.ts

/** Hinweis im Antwortformular (Seite und App), bevor jemand antwortet. */
export const guestListNotice = (maxCompanions: number) =>
  `Die Gästeliste ist für andere Gäste sichtbar: Sie sehen deinen Namen und deine Antwort${maxCompanions > 0 ? ', die Namen deiner Begleitungen' : ''}, was du mitbringst und bei einer Absage auch den Grund, wenn du einen angibst. Deine E-Mail-Adresse, Handynummer und Allergien sehen sie nicht.`
export const REASON_NOTICE = 'Den Grund sehen auch andere Gäste in der Gästeliste.'
