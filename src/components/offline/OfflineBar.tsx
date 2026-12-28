'use client'

import { useState } from 'react'
import { useOffline } from '@/lib/offline/connection'
import { syncNow, useQueue } from '@/lib/offline/queue'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import { RiLoader4Line, RiWifiOffLine } from 'react-icons/ri'

/**
 * The yellow bar: shown while offline, and for as long as this device holds
 * sales the server doesn't have.
 */
export default function OfflineBar() {
  const offline = useOffline()
  const { waiting, failed, syncing, needsLogin } = useQueue()
  const [open, setOpen] = useState(false)

  const count = waiting.length + failed.length
  if (!offline && count === 0 && !needsLogin) return null

  const withReason = [...failed, ...waiting].filter((s) => s.gabim)
  const parts = [offline ? 'Offline' : null, count > 0 || offline ? `${count} shitje në pritje` : null]

  return (
    <div className="no-print flex-shrink-0 bg-yellow-100 border-b border-yellow-300 text-yellow-900 px-4 py-2 text-sm" role="status">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {offline && <RiWifiOffLine className="text-lg flex-shrink-0" />}
        <span className="font-semibold">{parts.filter(Boolean).join(' · ')}</span>
        {needsLogin && !offline && (
          <span>
            Hyrja ka skaduar.{' '}
            <a href="/login?next=/shitjet" className="font-semibold underline">
              Hyr përsëri
            </a>
            {count > 0 && ' që shitjet të dërgohen'}
          </span>
        )}
        {withReason.length > 0 && (
          <button onClick={() => setOpen((o) => !o)} className="underline" aria-expanded={open}>
            {open ? 'Fshih arsyet' : `${withReason.length} me gabim — shiko`}
          </button>
        )}
        {count > 0 && (
          <button
            onClick={() => void syncNow({ manual: true })}
            disabled={syncing}
            className="ml-auto px-3 py-1.5 rounded-lg bg-yellow-400 hover:bg-yellow-500 disabled:opacity-60 font-semibold inline-flex items-center gap-1.5"
          >
            {syncing && <RiLoader4Line className="animate-spin" />}
            {syncing ? 'Duke dërguar...' : 'Sinkronizo tani'}
          </button>
        )}
      </div>
      {open && withReason.length > 0 && (
        <ul className="mt-2 space-y-1 max-h-40 overflow-y-auto">
          {withReason.map((s) => (
            <li key={s.uid}>
              {formatDateTime(s.shiturMe)} · {formatCurrency(s.totali)} · {s.items.map((i) => i.emri).join(', ')} —{' '}
              <span className="font-semibold">{s.gabim}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
