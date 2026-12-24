'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { RiBox3Line, RiCloseLine } from 'react-icons/ri'
import ErrorState from '@/components/ui/ErrorState'
import TableSkeleton from '@/components/ui/TableSkeleton'
import { cn, formatDate } from '@/lib/utils'

interface FoundSupply {
  id: number
  data: string
  furnitori: string | null
  /** Admin only — the API leaves it out for staff. */
  nrFatures?: string | null
  /** This product's lines on the supply, as saved. */
  rreshtat: Array<{
    id: number
    emriProduktit: string
    sasia: number
    njesia: string
    cmimiBlerjes: number
    totali: number
  }>
}

interface Page {
  supplies: FoundSupply[]
  nextCursor: number | null
}

/**
 * A saved number with all its decimals (21.875, not 22). Only floating-point
 * noise from the 13th digit on is dropped: 0.1 × 3 is stored as
 * 0.30000000000000004 and shows as 0.3.
 */
function exact(n: number): string {
  return String(Number(n.toPrecision(12)))
}

interface Props {
  productId: number
  /** Known when the product was just picked; null after opening the page by its link. */
  productName: string | null
  isAdmin: boolean
  /** The supply being opened, dimmed until its details show. */
  openingId: number | null
  /** Invoice numbers changed in the details dialog since this list loaded. */
  savedNumbers: Record<number, string | null>
  onOpen: (supplyId: number) => void
  onClear: () => void
}

/** Every supply that contains one product, newest first. */
export default function SupplySearchResults({
  productId,
  productName,
  isAdmin,
  openingId,
  savedNumbers,
  onOpen,
  onClear,
}: Props) {
  const [supplies, setSupplies] = useState<FoundSupply[]>([])
  const [nextCursor, setNextCursor] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState(false)
  // Bumped per load, so a slow answer for an earlier product is ignored.
  const generation = useRef(0)

  const load = useCallback(
    async (cursor: number | null) => {
      const mine = ++generation.current
      if (cursor === null) {
        setLoading(true)
        setLoadingMore(false)
        setError(false)
        setSupplies([])
        setNextCursor(null)
      } else setLoadingMore(true)
      try {
        const res = await fetch(`/api/supplies/kerko?produkt=${productId}${cursor ? `&cursor=${cursor}` : ''}`)
        if (res.status === 401) { window.location.href = '/login'; return }
        if (!res.ok) throw new Error()
        const page = (await res.json()) as Page
        if (mine !== generation.current) return
        setSupplies((prev) => (cursor === null ? page.supplies : [...prev, ...page.supplies]))
        setNextCursor(page.nextCursor)
      } catch {
        if (mine !== generation.current) return
        if (cursor === null) setError(true)
        else toast.error('Gabim gjatë ngarkimit')
      } finally {
        if (mine === generation.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [productId]
  )

  useEffect(() => {
    load(null)
    const loads = generation
    return () => { loads.current++ }
  }, [load])

  const name = productName ?? supplies[0]?.rreshtat[0]?.emriProduktit ?? null
  const numberOf = (s: FoundSupply) => (s.id in savedNumbers ? savedNumbers[s.id] : s.nrFatures) || '—'

  return (
    <>
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500">Furnizimet me produktin</p>
          <p className="text-base font-bold text-slate-900 break-words">{name ?? '…'}</p>
        </div>
        <button onClick={onClear} className="btn-secondary flex items-center gap-1.5 flex-shrink-0">
          <RiCloseLine className="text-base" />
          Pastro
        </button>
      </div>

      <div className="card overflow-hidden">
        {loading ? (
          <TableSkeleton rows={5} cols={isAdmin ? 7 : 6} />
        ) : error ? (
          <ErrorState message="Gabim gjatë ngarkimit të furnizimeve" onRetry={() => load(null)} />
        ) : supplies.length === 0 ? (
          <div className="p-12 text-center">
            <RiBox3Line className="text-4xl text-slate-200 mx-auto mb-3" />
            <p className="text-slate-400">Ky produkt nuk është gjetur në asnjë furnizim.</p>
          </div>
        ) : (
          <>
            {/* Phone */}
            <ul className="sm:hidden divide-y divide-slate-100">
              {supplies.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(s.id)}
                    className={cn('w-full text-left px-4 py-3 active:bg-blue-50', openingId === s.id && 'opacity-50')}
                  >
                    <span className="flex justify-between gap-3 text-sm">
                      <span className="font-medium text-slate-900 min-w-0 break-words">{s.furnitori ?? '—'}</span>
                      <span className="text-slate-500 whitespace-nowrap">{formatDate(s.data)}</span>
                    </span>
                    <span className="block text-xs text-slate-400 mt-0.5 break-words">
                      <span className="font-mono font-semibold text-blue-600">#{s.id}</span>
                      {isAdmin && ` · Nr. i faturës: ${numberOf(s)}`}
                    </span>
                    {s.rreshtat.map((l) => (
                      <span key={l.id} className="flex justify-between gap-3 text-sm mt-1.5 tabular-nums">
                        <span className="text-slate-600">
                          {exact(l.sasia)} {l.njesia} × {exact(l.cmimiBlerjes)} L
                        </span>
                        <span className="font-semibold text-slate-900 whitespace-nowrap">{exact(l.totali)} L</span>
                      </span>
                    ))}
                  </button>
                </li>
              ))}
            </ul>

            {/* Desktop */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    <th className="table-th">Furnizimi #</th>
                    <th className="table-th">Data</th>
                    <th className="table-th">Furnitori</th>
                    {isAdmin && <th className="table-th">Nr. i faturës</th>}
                    <th className="table-th text-right">Sasia</th>
                    <th className="table-th text-right">Çm. Blerjes</th>
                    <th className="table-th text-right">Totali</th>
                  </tr>
                </thead>
                <tbody>
                  {supplies.map((s) => (
                    <tr
                      key={s.id}
                      onClick={() => onOpen(s.id)}
                      className={cn('table-row cursor-pointer align-top', openingId === s.id && 'opacity-50')}
                    >
                      <td className="table-td">
                        {/* For the keyboard; its click reaches the row. */}
                        <button
                          type="button"
                          className="font-mono font-semibold text-blue-600 hover:underline"
                          aria-label={`Hap furnizimin #${s.id}`}
                        >
                          #{s.id}
                        </button>
                      </td>
                      <td className="table-td text-slate-500 whitespace-nowrap">{formatDate(s.data)}</td>
                      <td className="table-td font-medium">{s.furnitori ?? <span className="text-slate-400">—</span>}</td>
                      {isAdmin && <td className="table-td">{numberOf(s)}</td>}
                      <td className="table-td text-right tabular-nums whitespace-nowrap">
                        {s.rreshtat.map((l) => <div key={l.id}>{exact(l.sasia)} {l.njesia}</div>)}
                      </td>
                      <td className="table-td text-right tabular-nums whitespace-nowrap">
                        {s.rreshtat.map((l) => <div key={l.id}>{exact(l.cmimiBlerjes)} L</div>)}
                      </td>
                      <td className="table-td text-right tabular-nums whitespace-nowrap font-semibold text-slate-900">
                        {s.rreshtat.map((l) => <div key={l.id}>{exact(l.totali)} L</div>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {nextCursor !== null && (
              <div className="p-3 border-t border-slate-100 text-center">
                <button onClick={() => load(nextCursor)} disabled={loadingMore} className="btn-secondary w-full sm:w-auto">
                  {loadingMore ? 'Duke ngarkuar...' : 'Shfaq më shumë'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}
