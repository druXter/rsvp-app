// app/mein-konto/account/page.tsx
import { SubmitButton, inputClass } from '../../ui/kit'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { prisma } from '../../lib/prisma'
import { getCurrentGuestUser } from '../../lib/guest-auth'
import { cookies } from 'next/headers'
import { unlinkGuestIdentity, changeGuestPassword, requestGuestEmailChange, cancelGuestEmailChange, updateConfirmationEmailPreference, createApiToken, revokeApiToken, revokeToolConsent, unlinkAdminAccount } from '../actions'
import { NEW_API_TOKEN_COOKIE } from '../../lib/api-auth'
import AuthError from '../../ui/auth-error'
import { ParticipantLinkButtons } from '../../ui/participant-idps'
import { getIdps, idpLabel, participantIdps } from '../../lib/suite'
import DeleteAccountButton from '../delete-account-button'
import { guestUserHasPush } from '../../lib/push-subscriptions'


/**
 * Konto-Einstellungen für Nutzer-Konten (GuestUser) - Passwort ändern, E-Mail-Adresse
 * ändern und Konto löschen, ausgelagert von /mein-konto (das bewusst Reihen/Termine als
 * Hauptinhalt behält) hinter einem einzelnen "⚙️ Konto-Einstellungen"-Button. Spiegelt
 * app/admin/account/page.tsx für Admin-seitige Konten.
 */
export default async function GuestAccountPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; passwordChanged?: string; emailChangeRequested?: string; confirmationPrefSaved?: string; tokenCreated?: string; tokenRevoked?: string; consentRevoked?: string; adminUnlinked?: string; linked?: string; unlinked?: string }>
}) {
  const guestUser = await getCurrentGuestUser()
  if (!guestUser) redirect('/mein-konto/login')

  const params = await searchParams
  const wrongPassword = params.error === 'wrongpassword'
  const emailTaken = params.error === 'emailtaken'
  const noPushSubscription = params.error === 'nopush'
  const passwordChanged = params.passwordChanged === '1'
  const emailChangeRequested = params.emailChangeRequested === '1'
  const confirmationPrefSaved = params.confirmationPrefSaved === '1'

  const hasPushSubscription = await guestUserHasPush(guestUser.id)

  const tokenCreated = params.tokenCreated === '1'
  const tokenRevoked = params.tokenRevoked === '1'
  const consentRevoked = params.consentRevoked === '1'
  // Freigaben für andere Tools der Suite (Teilnehmenden-Bestätigung, siehe /mein-konto/freigabe).
  const toolConsents = await prisma.guestToolConsent.findMany({
    where: { guestUserId: guestUser.id, revokedAt: null },
    orderBy: { grantedAt: 'asc' }
  })
  const adminUnlinked = params.adminUnlinked === '1'
  // Verwaltungskonto, dessen Login dieses Konto mit anmeldet (siehe linkGuestAccount in app/admin/actions.ts).
  const linkedUser = await prisma.user.findUnique({ where: { linkedGuestUserId: guestUser.id }, select: { email: true } })
  // Anmeldung hier über ein anderes Tool (GuestIdentity) - Name des Anbieters aus SUITE_IDPS, sonst seine Adresse.
  const identities = await prisma.guestIdentity.findMany({ where: { guestUserId: guestUser.id }, orderBy: { createdAt: 'asc' } })
  const linkedIssuers = identities.map(i => i.issuer)
  const issuerLabel = (issuer: string) => {
    const idp = getIdps().find(i => i.issuer === issuer)
    return idp ? idpLabel(idp) : new URL(issuer).host
  }
  const canLink = participantIdps().some(idp => !linkedIssuers.includes(idp.issuer))
  const hasPassword = !!guestUser.passwordHash
  const apiTokens = await prisma.guestApiToken.findMany({
    where: { guestUserId: guestUser.id },
    orderBy: { createdAt: 'desc' }
  })
  // Klartext des frisch erzeugten Tokens - steht nur die eine Minute im Cookie, die
  // createApiToken ihm gibt, und ist danach nirgends mehr abrufbar.
  const newToken = (await cookies()).get(NEW_API_TOKEN_COOKIE)?.value
  const baseUrl = process.env.BASE_URL || 'https://rsvp.ramonroeser.de'

  return (
    <main className="min-h-screen bg-gray-100 dark:bg-gray-900 py-12 px-4">
      <div className="max-w-md mx-auto space-y-6">

        <div className="flex justify-between items-center bg-white dark:bg-gray-800 p-6 rounded-lg shadow">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Konto-Einstellungen</h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">{guestUser.email}</p>
          </div>
          <Link href="/mein-konto" className="text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 transition text-sm">← Mein Konto</Link>
        </div>

        <AuthError code={params.error} />
        {passwordChanged && (
          <div className="p-3 bg-green-50 dark:bg-green-950 text-green-700 dark:text-green-300 text-sm rounded">Passwort erfolgreich geändert. Andere angemeldete Geräte wurden abgemeldet.</div>
        )}
        {wrongPassword && (
          <div className="p-3 bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300 text-sm rounded">Aktuelles Passwort ist falsch.</div>
        )}
        {emailTaken && (
          <div className="p-3 bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300 text-sm rounded">Für diese E-Mail-Adresse existiert bereits ein Konto.</div>
        )}
        {emailChangeRequested && (
          <div className="p-3 bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300 text-sm rounded">Bestätigungslink an die neue Adresse gesendet. Die Änderung wird erst nach dem Klick darauf wirksam.</div>
        )}
        {noPushSubscription && (
          <div className="p-3 bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300 text-sm rounded">Dafür brauchst du zuerst Push-Benachrichtigungen - für alle Termine unter „Mein Konto“ oder auf einer Termin-Seite.</div>
        )}
        {confirmationPrefSaved && (
          <div className="p-3 bg-green-50 dark:bg-green-950 text-green-700 dark:text-green-300 text-sm rounded">Einstellung gespeichert.</div>
        )}

        {guestUser.pendingEmail && (
          <div className="bg-yellow-50 dark:bg-yellow-950 border border-yellow-200 dark:border-yellow-800 p-4 rounded-lg space-y-2">
            <p className="text-sm text-yellow-800 dark:text-yellow-300">
              Ausstehende Änderung zu <strong>{guestUser.pendingEmail}</strong> - prüfe dein Postfach für den Bestätigungslink.
            </p>
            <form action={cancelGuestEmailChange}>
              <button type="submit" className="text-xs text-yellow-700 dark:text-yellow-300 hover:text-yellow-900 dark:hover:text-yellow-100 underline">Änderung abbrechen</button>
            </form>
          </div>
        )}

        {(identities.length > 0 || canLink || params.unlinked === '1') && (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-3" data-testid="guest-identities">
            <h2 className="font-bold text-gray-900 dark:text-gray-100">Anmeldung über ein anderes Tool</h2>
            {params.linked === '1' && (
              <p className="text-sm text-green-700 dark:text-green-300 bg-green-50 dark:bg-green-950 p-2 rounded">Verknüpft. Du kannst dich ab jetzt auch darüber anmelden.</p>
            )}
            {params.unlinked === '1' && (
              <p className="text-sm text-green-700 dark:text-green-300 bg-green-50 dark:bg-green-950 p-2 rounded">Verknüpfung entfernt.</p>
            )}
            {identities.map(identity => (
              <div key={identity.id} className="flex items-center justify-between gap-3 border border-gray-100 dark:border-gray-700 rounded p-2">
                <div className="min-w-0">
                  <p className="text-sm text-gray-800 dark:text-gray-100 truncate">{issuerLabel(identity.issuer)}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">Verknüpft seit {identity.createdAt.toLocaleDateString('de-DE')}</p>
                </div>
                {hasPassword && (
                  <form action={unlinkGuestIdentity}>
                    <input type="hidden" name="identityId" value={identity.id} />
                    <button type="submit" className="text-xs bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 px-2 py-1 rounded hover:bg-red-200 dark:hover:bg-red-900 transition whitespace-nowrap">
                      Verknüpfung entfernen
                    </button>
                  </form>
                )}
              </div>
            ))}
            {canLink && (
              <>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Verknüpfe dein Konto, um dich hier ohne Passwort anzumelden und deine Termine auch dort zu sehen.
                </p>
                <ParticipantLinkButtons linked={linkedIssuers} />
              </>
            )}
          </div>
        )}

        {hasPassword ? (
          <>
          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-4">
            <h2 className="font-bold text-gray-900 dark:text-gray-100">Passwort ändern</h2>
            <form action={changeGuestPassword} className="space-y-3">
              <div>
                <label htmlFor="currentPassword" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Aktuelles Passwort</label>
                <input id="currentPassword" type="password" name="currentPassword" required className={inputClass} />
              </div>
              <div>
                <label htmlFor="newPassword" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Neues Passwort</label>
                <input id="newPassword" type="password" name="newPassword" required minLength={10} className={inputClass} placeholder="Mindestens 10 Zeichen" />
              </div>
              <SubmitButton>Passwort ändern</SubmitButton>
            </form>
          </div>

          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-4">
            <h2 className="font-bold text-gray-900 dark:text-gray-100">E-Mail-Adresse ändern</h2>
            <form action={requestGuestEmailChange} className="space-y-3">
              <div>
                <label htmlFor="currentPasswordForEmail" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Aktuelles Passwort</label>
                <input id="currentPasswordForEmail" type="password" name="currentPassword" required className={inputClass} />
              </div>
              <div>
                <label htmlFor="newEmail" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">Neue E-Mail-Adresse</label>
                <input id="newEmail" type="email" name="newEmail" required className={inputClass} />
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Wird erst nach Bestätigung über einen an diese Adresse geschickten Link wirksam.</p>
              </div>
              <SubmitButton>Bestätigungslink anfordern</SubmitButton>
            </form>
          </div>
          </>
        ) : (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-2">
            <h2 className="font-bold text-gray-900 dark:text-gray-100">Passwort und E-Mail-Adresse</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Du meldest dich über {identities.map(i => issuerLabel(i.issuer)).join(' und ') || 'ein anderes Tool'} an und hast hier kein
              eigenes Passwort. Änderst du dort deine E-Mail-Adresse, gilt sie ab der nächsten Anmeldung auch hier.
            </p>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Du möchtest dich auch ohne das andere Tool anmelden können? Dann <Link href="/mein-konto/forgot-password" className="underline">lege ein
              Passwort fest</Link> - du bekommst dafür einen Link per E-Mail und meldest dich danach neu an.
            </p>
          </div>
        )}

        <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-3">
          <h2 className="font-bold text-gray-900 dark:text-gray-100">Bestätigungs-Mails</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Wenn du Push-Benachrichtigungen aktiviert hast, siehst du eine Zusage
            auch direkt in dieser App. Du kannst dann auf die separate Bestätigungs-Mail verzichten.
          </p>
          <form action={updateConfirmationEmailPreference} className="space-y-2">
            <label className={`flex items-start gap-2 text-sm ${hasPushSubscription ? 'text-gray-700 dark:text-gray-300' : 'text-gray-500 dark:text-gray-400'}`}>
              <input
                type="checkbox"
                name="disableConfirmationEmails"
                value="true"
                defaultChecked={guestUser.disableConfirmationEmails}
                disabled={!hasPushSubscription}
              />
              <span>Keine Bestätigungs-Mails mehr schicken, wenn ich per Push benachrichtigt werde</span>
            </label>
            {!hasPushSubscription && (
              <p className="text-xs text-gray-500 dark:text-gray-400">Aktiviere zuerst Push-Benachrichtigungen - für alle Termine unter „Mein Konto“ oder auf einer Termin-Seite.</p>
            )}
            <SubmitButton>Speichern</SubmitButton>
          </form>
        </div>

        <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-3">
          <h2 className="font-bold text-gray-900 dark:text-gray-100">API-Zugang für eigene Apps</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Mit einem API-Token kann eine selbstgebaute App (z.B. für die Apple Watch) deine Termine abrufen
            und für dich zu- oder absagen. Ein Token gilt nur für dein Konto und deine eigenen Antworten -
            niemals für Gästelisten anderer Personen.
          </p>

          {tokenRevoked && (
            <p className="text-sm text-green-700 dark:text-green-300 bg-green-50 dark:bg-green-950 p-2 rounded">Token widerrufen. Geräte, die ihn genutzt haben, kommen nicht mehr an deine Daten.</p>
          )}

          {newToken && tokenCreated && (
            <div className="bg-yellow-50 dark:bg-yellow-950 border border-yellow-200 dark:border-yellow-800 p-3 rounded space-y-2">
              <p className="text-sm text-yellow-800 dark:text-yellow-300 font-medium">
                Dein neuer Token - kopiere ihn jetzt, er wird nie wieder angezeigt:
              </p>
              <code className="block bg-white dark:bg-gray-800 border border-yellow-300 dark:border-yellow-700 p-2 rounded text-xs break-all text-gray-900 dark:text-gray-100">{newToken}</code>
              <p className="text-xs text-yellow-700 dark:text-yellow-300">
                Behandle ihn wie ein Passwort. Wenn er abhandenkommt, widerrufe ihn hier - dein Konto bleibt davon unberührt.
              </p>
            </div>
          )}

          {apiTokens.length > 0 && (
            <ul className="divide-y divide-gray-100 dark:divide-gray-700 border border-gray-100 dark:border-gray-700 rounded">
              {apiTokens.map(t => (
                <li key={t.id} className="flex items-center justify-between gap-3 p-2">
                  <div className="min-w-0">
                    <p className="text-sm text-gray-800 dark:text-gray-100 truncate">{t.name}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                      Erstellt am {t.createdAt.toLocaleDateString('de-DE')} ·{' '}
                      {t.lastUsedAt ? `zuletzt genutzt am ${t.lastUsedAt.toLocaleDateString('de-DE')}` : 'noch nie genutzt'}
                    </p>
                  </div>
                  <form action={revokeApiToken}>
                    <input type="hidden" name="tokenId" value={t.id} />
                    <button type="submit" className="text-xs bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 px-2 py-1 rounded hover:bg-red-200 dark:hover:bg-red-900 transition whitespace-nowrap">
                      Widerrufen
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}

          <form action={createApiToken} className="space-y-2">
            <label htmlFor="tokenName" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Neuen Token erzeugen</label>
            <input
              id="tokenName"
              type="text"
              name="name"
              required
              maxLength={60}
              placeholder="Wofür? z.B. Apple Watch"
              className={inputClass}
            />
            <SubmitButton>Token erzeugen</SubmitButton>
          </form>

          <details className="text-sm text-gray-600 dark:text-gray-400">
            <summary className="cursor-pointer text-gray-700 dark:text-gray-300">So wird der Token benutzt</summary>
            <div className="mt-2 space-y-2">
              <p>
                Jede Anfrage schickt den Token im Header <code className="text-xs">Authorization: Bearer &lt;token&gt;</code>.
                Basis-Adresse: <code className="text-xs break-all">{baseUrl}/api/v1</code>
              </p>
              <ul className="list-disc list-inside space-y-1 text-xs">
                <li><code>GET /me</code> - dein Profil, zum Prüfen ob der Token gültig ist</li>
                <li><code>GET /termine</code> - deine Reihen mit allen kommenden Terminen und deiner bisherigen Antwort</li>
                <li><code>POST /termine/&lt;terminId&gt;/antwort</code> - antworten, JSON-Body z.B. <code>{'{"isAttending": true}'}</code></li>
              </ul>
              <p className="text-xs">
                Beim Antworten sind optional <code>companions</code> (Liste mit <code>name</code>, <code>ageGroup</code>,{' '}
                <code>dietaryOption</code>, <code>allergies</code>, <code>drinksAlcohol</code>, <code>menu</code>; kurz <code>plusOne</code>/<code>plusOneName</code>), <code>bringingItem</code>,{' '}
                <code>drinksAlcohol</code>, <code>additionalInfo</code>, <code>declineReason</code> und{' '}
                <code>customAnswers</code> erlaubt. Name und Kontaktdaten kommen immer aus deinem Konto.
                Die Antwort enthält <code>isOnWaitlist</code> und - bei Terminen mit Einlasskontrolle -{' '}
                <code>checkinQrCode</code>.
              </p>
            </div>
          </details>
        </div>

        {(toolConsents.length > 0 || consentRevoked) && (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-3">
            <h2 className="font-bold text-gray-900 dark:text-gray-100">Anmeldung in anderen Tools</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Diese Tools dürfen dich mit deinem Teilnehmendenkonto anmelden. Sie bekommen nur deinen Namen und eine
              Kennung, die nur für sie gilt - keine E-Mail-Adresse.
            </p>
            {consentRevoked && (
              <p className="text-sm text-green-700 dark:text-green-300 bg-green-50 dark:bg-green-950 p-2 rounded">
                Freigabe entzogen. Eine neue Anmeldung dort ist nicht mehr möglich; eine laufende endet spätestens nach 24 Stunden.
              </p>
            )}
            {toolConsents.length > 0 && (
              <ul className="divide-y divide-gray-100 dark:divide-gray-700 border border-gray-100 dark:border-gray-700 rounded" aria-label="Freigaben für andere Tools">
                {toolConsents.map(c => (
                  <li key={c.id} className="flex items-center justify-between gap-3 p-2">
                    <div className="min-w-0">
                      <p className="text-sm text-gray-800 dark:text-gray-100 truncate">{new URL(c.app).host}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Erlaubt am {c.grantedAt.toLocaleDateString('de-DE')} ·{' '}
                        {c.lastUsedAt ? `zuletzt genutzt am ${c.lastUsedAt.toLocaleDateString('de-DE')}` : 'noch nie genutzt'}
                      </p>
                    </div>
                    <form action={revokeToolConsent}>
                      <input type="hidden" name="consentId" value={c.id} />
                      <button type="submit" className="text-xs bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 px-2 py-1 rounded hover:bg-red-200 dark:hover:bg-red-900 transition whitespace-nowrap">
                        Freigabe entziehen
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {(linkedUser || adminUnlinked) && (
          <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow space-y-3">
            <h2 className="font-bold text-gray-900 dark:text-gray-100">Verknüpftes Verwaltungskonto</h2>
            {adminUnlinked && (
              <p className="text-sm text-green-700 dark:text-green-300 bg-green-50 dark:bg-green-950 p-2 rounded">
                Verknüpfung gelöst. Eine Anmeldung in der Verwaltung meldet dich hier nicht mehr mit an.
              </p>
            )}
            {linkedUser && (
              <>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Wer sich in der Verwaltung als <strong className="text-gray-800 dark:text-gray-200">{linkedUser.email}</strong> anmeldet,
                  ist hier automatisch mit angemeldet. Umgekehrt nicht: Eine Anmeldung hier öffnet die Verwaltung nie.
                  Geräte mit Push in der Verwaltung bekommen auch die Benachrichtigungen zu deinen Terminen.
                </p>
                <form action={unlinkAdminAccount}>
                  <button type="submit" className="text-xs bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 px-2 py-1 rounded hover:bg-red-200 dark:hover:bg-red-900 transition">
                    Verknüpfung lösen
                  </button>
                </form>
              </>
            )}
          </div>
        )}

        <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow border-t-4 border-red-200 dark:border-red-800 space-y-2">
          <h2 className="font-bold text-gray-900 dark:text-gray-100">Konto löschen</h2>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Löscht dein Konto, alle Reihen-Zuordnungen und alle deine Antworten zu jedem Termin jeder Reihe
            unwiderruflich. Mehr dazu in unserer <Link href="/datenschutz" className="underline">Datenschutzerklärung</Link>.
          </p>
          <DeleteAccountButton />
        </div>

      </div>
    </main>
  )
}
