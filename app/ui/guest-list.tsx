// app/ui/guest-list.tsx
import type { GuestState } from 'suite-kit'
import type { PublicGuest } from '../lib/guest-list'

const BADGE: Record<GuestState, { label: string; className: string }> = {
  yes: { label: 'Dabei', className: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200' },
  waitlist: { label: 'Warteliste', className: 'bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200' },
  maybe: { label: 'Vielleicht', className: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200' },
  no: { label: 'Abgesagt', className: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200' }
}

/** Öffentliche Gästeliste auf der Seite eines Termins (app/lib/guest-list.ts). */
export default function GuestList({ guests, className = '' }: { guests: PublicGuest[]; className?: string }) {
  return (
    <div className={`${className} bg-white dark:bg-gray-800 p-6 rounded-lg shadow-sm border border-gray-100 dark:border-gray-700`}>
      <h3 className="text-xl font-bold mb-4 text-gray-800 dark:text-gray-100">Gästeliste</h3>
      {guests.length === 0 ? (
        <p className="text-gray-500 dark:text-gray-400 italic">Noch keine Rückmeldungen vorhanden.</p>
      ) : (
        <ul className="space-y-3">
          {guests.map(guest => (
            <li key={guest.id} className="flex flex-col sm:flex-row sm:items-center justify-between p-3 bg-gray-50 dark:bg-gray-700 rounded border border-gray-100 dark:border-gray-700">
              <div>
                <span className="font-bold text-gray-800 dark:text-gray-100">{guest.name}</span>
                {guest.with && <span className="text-gray-500 dark:text-gray-400 text-sm ml-1">({guest.with})</span>}
                {guest.brings && <div className="text-sm text-blue-700 dark:text-blue-300 mt-1">🍕 Bringt mit: {guest.brings}</div>}
                {guest.note && <div className="text-sm text-gray-500 dark:text-gray-400 mt-1 italic">&quot;{guest.note}&quot;</div>}
              </div>
              <div className="mt-2 sm:mt-0">
                <span className={`${BADGE[guest.state].className} text-xs px-2 py-1 rounded-full font-bold`}>{BADGE[guest.state].label}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
