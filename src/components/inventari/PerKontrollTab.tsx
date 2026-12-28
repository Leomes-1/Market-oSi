'use client'

import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import ErrorState from '@/components/ui/ErrorState'
import TableSkeleton from '@/components/ui/TableSkeleton'
import { requireOnline } from '@/lib/offline/connection'
import { tracksStock } from '@/lib/validation'
import { formatDateTime } from '@/lib/utils'
import { RiCheckLine } from 'react-icons/ri'

interface Line {
  id: number
  saleId: number
  emriProduktit: string
  njesia: string
  sasia: number
  sasiaMungon: number
  stoku: number
  cmimi: number
  cmimiServer: number | null
  koha: string
  kasieri: string | null
}

const num = (n: number) => String(Number(n.toFixed(3)))
const lek = (n: number) => `${Number(n.toFixed(2))} L`

/**
 * Offline sales are always recorded, so what an online sale would have
 * refused shows up here instead: stock that wasn't there, or a price other
 * than the server's. "U kontrollua" only takes the line off the list.
 */
export default function PerKontrollTab() {
  const [lines, setLines] = useState<Line[] | null>(null)
  const [error, setError] = useState(false)

  const load = useCallback(async () => {
    setError(false)
    try {
      const res = await fetch('/api/per-kontroll', { cache: 'no-store' })
      if (res.status === 401) { window.location.href = '/login'; return }
      if (!res.ok) throw new Error()
      setLines(await res.json())
    } catch {
      setError(true)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function done(line: Line) {
    if (!requireOnline('Kontrolli')) return
    try {
      const res = await fetch(`/api/per-kontroll/${line.id}`, { method: 'PUT' })
      if (!res.ok) throw new Error()
      setLines((prev) => prev && prev.filter((l) => l.id !== line.id))
    } catch {
      toast.error('Nuk u ruajt — kontrollo lidhjen')
    }
  }

  return (
    <div className="card overflow-hidden">
      {error ? (
        <ErrorState message="Gabim gjatë ngarkimit" onRetry={load} />
      ) : lines === null ? (
        <TableSkeleton rows={5} cols={7} />
      ) : lines.length === 0 ? (
        <p className="p-12 text-center text-slate-400">Asgjë për kontroll</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50 border-b border-slate-100">
              <tr>
                <th className="table-th">Produkti</th>
                <th className="table-th">Arsyeja</th>
                <th className="table-th text-right">Çmimi i shitjes</th>
                <th className="table-th text-right">Çmimi në server</th>
                <th className="table-th">Koha</th>
                <th className="table-th">Arkëtari</th>
                <th className="table-th" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id} className="table-row">
                  <td className="table-td font-medium text-slate-800">
                    {l.emriProduktit}
                    <span className="block text-xs font-normal text-slate-400">
                      Fatura #{l.saleId} · {num(l.sasia)} {l.njesia}
                    </span>
                  </td>
                  <td className="table-td">
                    {l.sasiaMungon > 0 && (
                      <span className="block text-red-600">
                        Mungonin {num(l.sasiaMungon)} {l.njesia}
                        {tracksStock(l.njesia) && ` (stoku tani: ${num(l.stoku)})`}
                      </span>
                    )}
                    {l.cmimiServer !== null && <span className="block text-amber-700">Çmim ndryshe</span>}
                  </td>
                  <td className="table-td text-right tabular-nums">{lek(l.cmimi)}</td>
                  <td className="table-td text-right tabular-nums">
                    {l.cmimiServer === null ? '—' : lek(l.cmimiServer)}
                  </td>
                  <td className="table-td text-slate-500 whitespace-nowrap">{formatDateTime(l.koha)}</td>
                  <td className="table-td text-slate-500">{l.kasieri ?? '—'}</td>
                  <td className="table-td text-right">
                    <button
                      onClick={() => done(l)}
                      className="btn-secondary text-xs inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <RiCheckLine /> U kontrollua
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
