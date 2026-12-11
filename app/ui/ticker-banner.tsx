// app/ui/ticker-banner.tsx

/**
 * Knopf „Live-Ticker“ (app/lib/ticker.ts): nur ein Link zum verknüpften Ticker, keine Daten. Der Ticker entscheidet
 * selbst, was er zeigt (noch nicht begonnen, Zugangscode, nur eingebettet). Gibt der Termin Namen frei, sagt der Hinweis
 * darunter den Gäst*innen, dass ihr Kommen und Gehen namentlich im Ticker stehen kann.
 */
export default function TickerBanner({ url, names, className = '' }: { url: string; names: boolean; className?: string }) {
  return (
    <div className={className}>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="block text-center bg-amber-50 text-amber-900 border border-amber-200 rounded-lg py-3 px-4 font-medium hover:bg-amber-100 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-800 dark:hover:bg-amber-900 transition"
      >
        📰 Live-Ticker
      </a>
      {names && (
        <p className="mt-1 text-center text-xs text-gray-600 dark:text-gray-400" data-testid="ticker-names-hint">
          Beim Einlass steht im Live-Ticker, wer kommt und geht – mit Namen und für alle sichtbar, die ihn lesen.
        </p>
      )}
    </div>
  )
}
