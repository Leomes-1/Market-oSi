'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'

import { useEffect, useState, useCallback, useRef } from 'react'
import { requireOnline } from '@/lib/offline/connection'
import { useRole } from '@/contexts/RoleContext'
import AccessDenied from '@/components/AccessDenied'
import toast from 'react-hot-toast'
import Modal from '@/components/ui/Modal'
import PageHeader from '@/components/ui/PageHeader'
import { cn, exact, formatCurrency, formatDate, formatDateTime, toArray } from '@/lib/utils'
import { rowDelayStyle } from '@/lib/animation'
import TableSkeleton from '@/components/ui/TableSkeleton'
import ErrorState from '@/components/ui/ErrorState'
import SupplySearchField from '@/components/furnizime/SupplySearchField'
import SupplySearchResults from '@/components/furnizime/SupplySearchResults'
import type { CatalogProduct } from '@/lib/catalog'
import {
  RiBox3Line,
  RiAddLine,
  RiDeleteBin6Line,
  RiArrowDownLine,
  RiEditLine,
} from 'react-icons/ri'

interface SupplyItemData {
  id: number
  productId: number
  emriProduktit: string
  sasia: number
  njesia: string
  cmimiBlerjes: number
  totali: number
}

interface Supply {
  id: number
  furnitorId: number | null
  furnitor: { id: number; emri: string } | null
  data: string
  shenime: string | null
  totali: number
  /** Admin only — the API leaves these out for staff. */
  meTvsh?: boolean
  nrFatures?: string | null
  /** When it was last edited; null = never. */
  ndryshuarMe?: string | null
  createdAt: string
  items: SupplyItemData[]
}

function isWeighted(njesia: string) {
  return njesia === 'kg' || njesia === 'gram' || njesia === 'litër'
}

const PERIUDHAT = [
  { value: 'te-gjitha', label: 'Të Gjitha' },
  { value: 'muaj', label: 'Ky Muaj' },
  { value: 'jave', label: 'Kjo Javë' },
  { value: 'sot', label: 'Sot' },
]

/** A positive whole number from the address, or null. */
function idParam(raw: string | null): number | null {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

export default function FurnizimePage() {
  const { role } = useRole()
  const [supplies, setSupplies] = useState<Supply[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [periudha, setPeriudha] = useState('te-gjitha')

  // Create modal

  // Detail / delete modals
  const [selectedSupply, setSelectedSupply] = useState<Supply | null>(null)
  const [supplyToDelete, setSupplyToDelete] = useState<Supply | null>(null)
  const [deleting, setDeleting] = useState(false)

  // Inventari edit (admin): "Me TVSH" and the invoice number.
  const [editMeTvsh, setEditMeTvsh] = useState(false)
  const [editNrFatures, setEditNrFatures] = useState('')
  const [savingInvoice, setSavingInvoice] = useState(false)

  const openDetails = useCallback((supply: Supply) => {
    setSelectedSupply(supply)
    setEditMeTvsh(supply.meTvsh ?? false)
    setEditNrFatures(supply.nrFatures ?? '')
  }, [])

  // ── Search by product ──────────────────────────────────────────────────
  // The product (?produkt=) and the supply opened from its results (&fatura=)
  // live in the address, so the browser's Back closes the supply and keeps
  // the search.
  const searchParams = useSearchParams()
  const searchedId = idParam(searchParams.get('produkt'))
  const openedId = searchedId === null ? null : idParam(searchParams.get('fatura'))
  const [picked, setPicked] = useState<CatalogProduct | null>(null)
  const [savedNumbers, setSavedNumbers] = useState<Record<number, string | null>>({})
  // Whether this page added the &fatura= history entry, so closing can go back.
  const pushedDetails = useRef(false)

  const searchProduct = useCallback((p: CatalogProduct) => {
    setPicked(p)
    setSavedNumbers({})
    const shown = new URLSearchParams(window.location.search).get('produkt')
    if (shown !== String(p.id)) window.history.pushState(null, '', `/furnizime?produkt=${p.id}`)
  }, [])

  const openFound = (supplyId: number) => {
    if (openedId !== null) return
    pushedDetails.current = true
    window.history.pushState(null, '', `/furnizime?produkt=${searchedId}&fatura=${supplyId}`)
  }

  const closeDetails = () => {
    if (!selectedSupply) return
    setSelectedSupply(null)
    if (openedId === null) return
    if (pushedDetails.current) window.history.back()
    else window.history.replaceState(null, '', `/furnizime?produkt=${searchedId}`)
  }

  useEffect(() => {
    if (openedId === null) {
      pushedDetails.current = false
      return
    }
    let current = true
    fetch(`/api/supplies/${openedId}`)
      .then(async (res) => {
        if (res.status === 401) { window.location.href = '/login'; return }
        const body = await res.json().catch(() => ({}))
        if (!current) return
        if (!res.ok) throw new Error(body.error)
        openDetails(body as Supply)
      })
      .catch((e: Error) => {
        if (!current) return
        // fetch itself failing is a TypeError with the browser's own English text.
        toast.error(e instanceof TypeError || !e.message ? 'Gabim gjatë ngarkimit' : e.message)
        window.history.replaceState(null, '', `/furnizime?produkt=${searchedId}`)
      })
    return () => {
      current = false
      setSelectedSupply(null)
    }
  }, [openedId, searchedId, openDetails])

  // Brings the searched product's line into view when the details open.
  const showLine = useCallback((el: HTMLTableRowElement | null) => {
    el?.scrollIntoView({ block: 'center' })
  }, [])
  const firstFoundLine =
    openedId === null ? undefined : selectedSupply?.items.find((i) => i.productId === searchedId)?.id

  const saveInvoice = async () => {
    if (!selectedSupply || !requireOnline('Ruajtja')) return
    setSavingInvoice(true)
    try {
      const res = await fetch(`/api/supplies/${selectedSupply.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ meTvsh: editMeTvsh, nrFatures: editNrFatures.trim() || null }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error || 'Ruajtja dështoi', { duration: 6000 })
        return
      }
      toast.success('Furnizimi u përditësua')
      const patch = { meTvsh: body.meTvsh as boolean, nrFatures: body.nrFatures as string | null }
      setSupplies((prev) => prev.map((s) => (s.id === selectedSupply.id ? { ...s, ...patch } : s)))
      setSelectedSupply((prev) => (prev ? { ...prev, ...patch } : prev))
      setSavedNumbers((prev) => ({ ...prev, [selectedSupply.id]: patch.nrFatures }))
    } catch {
      toast.error('Ruajtja dështoi')
    } finally {
      setSavingInvoice(false)
    }
  }

  // Bumped on every reload, so a slower earlier load can't append its pages
  // to a newer list.
  const loadGeneration = useRef(0)

  // The API pages the list. The first page shows as soon as it arrives; the
  // rest are appended in the background, so the period filter and the totals
  // above it still cover every supply, exactly as with one big response.
  const fetchSupplies = useCallback(async () => {
    const generation = ++loadGeneration.current
    setLoading(true)
    setError(false)
    try {
      let cursor: number | null = null
      let first = true
      do {
        const res: Response = await fetch(`/api/supplies${cursor ? `?cursor=${cursor}` : ''}`)
        if (res.status === 401) { window.location.href = '/login'; return }
        if (!res.ok) throw new Error()
        const data = await res.json()
        if (generation !== loadGeneration.current) return
        const page = toArray<Supply>(data, 'supplies')
        setSupplies((prev) => (first ? page : [...prev, ...page]))
        if (first) setLoading(false)
        first = false
        cursor = typeof data?.nextCursor === 'number' ? data.nextCursor : null
      } while (cursor)
    } catch {
      if (generation !== loadGeneration.current) return
      setError(true)
      toast.error('Gabim gjatë ngarkimit')
    } finally {
      if (generation === loadGeneration.current) setLoading(false)
    }
  }, [])

  // Opened straight on a search, the full list waits until it is needed.
  const listStarted = useRef(false)
  useEffect(() => {
    if (searchedId !== null || listStarted.current) return
    listStarted.current = true
    fetchSupplies()
  }, [fetchSupplies, searchedId])

  const handleDelete = async () => {
    if (!supplyToDelete || !requireOnline('Fshirja')) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/supplies/${supplyToDelete.id}`, { method: 'DELETE' })
      if (!res.ok) {
        // The server names the product that blocks it (stock already sold).
        const body = await res.json().catch(() => ({}))
        toast.error(body.error || 'Fshirja dështoi', { duration: 8000 })
        return
      }
      toast.success('Furnizimi u fshi. Stoku u përditësua.')
      setSupplyToDelete(null)
      fetchSupplies()
    } catch {
      toast.error('Fshirja dështoi')
    } finally {
      setDeleting(false)
    }
  }

  // Client-side period filter
  const filteredSupplies = supplies.filter((s) => {
    if (periudha === 'te-gjitha') return true
    const now = new Date()
    const sDate = new Date(s.data)
    if (periudha === 'sot') {
      return (
        sDate.getFullYear() === now.getFullYear() &&
        sDate.getMonth() === now.getMonth() &&
        sDate.getDate() === now.getDate()
      )
    }
    if (periudha === 'jave') {
      const weekAgo = new Date(now)
      weekAgo.setDate(weekAgo.getDate() - 7)
      weekAgo.setHours(0, 0, 0, 0)
      return sDate >= weekAgo
    }
    if (periudha === 'muaj') {
      return sDate.getMonth() === now.getMonth() && sDate.getFullYear() === now.getFullYear()
    }
    return true
  })

  const totalCost = filteredSupplies.reduce((sum, s) => sum + s.totali, 0)
  const totalItems = filteredSupplies.reduce((sum, s) => sum + s.items.length, 0)

  if (!role || !['admin', 'staff'].includes(role)) return <AccessDenied />

  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        title="Furnizime"
        subtitle={
          searchedId !== null
            ? 'Kërkim sipas produktit'
            : `${filteredSupplies.length} furnizime · Historia e Stokut`
        }
        action={
          <Link href="/furnizime/i-ri" className="btn-primary flex items-center gap-2">
            <RiAddLine className="text-base" />
            Shto Furnizim
          </Link>
        }
      />

      <SupplySearchField onSelect={searchProduct} />

      {searchedId !== null ? (
        <SupplySearchResults
          productId={searchedId}
          productName={picked?.id === searchedId ? picked.emri : null}
          isAdmin={role === 'admin'}
          openingId={selectedSupply ? null : openedId}
          savedNumbers={savedNumbers}
          onOpen={openFound}
          onClear={() => window.history.pushState(null, '', '/furnizime')}
        />
      ) : (
      <>
      {/* Period Filter */}
      <div className="flex flex-wrap gap-2 mb-6">
        {PERIUDHAT.map((p) => (
          <button
            key={p.value}
            onClick={() => setPeriudha(p.value)}
            className={`px-4 py-2.5 rounded-lg text-sm font-medium transition-all ${
              periudha === p.value
                ? 'bg-blue-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Summary Cards */}
      {filteredSupplies.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-4 mb-6">
          <div className="card p-3 sm:p-4">
            <p className="text-xs font-medium text-slate-500 mb-1">Furnizime</p>
            <p className="text-base sm:text-xl font-bold text-slate-900">{filteredSupplies.length}</p>
          </div>
          <div className="card p-3 sm:p-4">
            <p className="text-xs font-medium text-slate-500 mb-1">Kostoja</p>
            <p className="text-base sm:text-xl font-bold text-slate-900">{formatCurrency(totalCost)}</p>
          </div>
          <div className="card p-3 sm:p-4 col-span-2 sm:col-span-1">
            <p className="text-xs font-medium text-slate-500 mb-1">Produkte Furnizuara</p>
            <p className="text-base sm:text-xl font-bold text-slate-900">{totalItems}</p>
          </div>
        </div>
      )}

      {/* Supply History Table */}
      <div className="card overflow-hidden">
        {loading ? (
          <TableSkeleton rows={5} cols={role === 'admin' ? 9 : 8} />
        ) : error ? (
          <ErrorState message="Gabim gjatë ngarkimit të furnizimeve" onRetry={fetchSupplies} />
        ) : filteredSupplies.length === 0 ? (
          <div className="p-12 text-center">
            <RiBox3Line className="text-4xl text-slate-200 mx-auto mb-3" />
            <p className="text-slate-400 mb-4">Nuk ka furnizime për këtë periudhë</p>
            <Link href="/furnizime/i-ri" className="btn-primary">
              Shto Furnizimin e Parë
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-100">
                <tr>
                  <th className="table-th">Furnizimi #</th>
                  <th className="table-th">Data</th>
                  <th className="table-th">Furnitori</th>
                  <th className="table-th">Produktet</th>
                  <th className="table-th text-center">Artikuj</th>
                  <th className="table-th text-right">Totali</th>
                  <th className="table-th text-center">Detaje</th>
                  {role === 'admin' && <th className="table-th text-center">Edito</th>}
                  <th className="table-th text-center">Fshi</th>
                </tr>
              </thead>
              <tbody>
                {filteredSupplies.map((supply, idx) => (
                  <tr
                    key={supply.id}
                    style={rowDelayStyle(idx)}
                    className="table-row anim-fade-in"
                  >
                    <td className="table-td font-mono font-semibold text-blue-600">
                      #{supply.id}
                      {supply.meTvsh && (
                        <span className="ml-2 font-sans text-[11px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                          TVSH
                        </span>
                      )}
                    </td>
                    <td className="table-td text-slate-500">
                      {formatDate(supply.data)}
                      {supply.ndryshuarMe && (
                        <span
                          className="ml-2 text-[11px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap"
                          title={`Ndryshuar më ${formatDateTime(supply.ndryshuarMe)}`}
                        >
                          ndryshuar
                        </span>
                      )}
                    </td>
                    <td className="table-td">
                      {supply.furnitor?.emri ? (
                        <span className="font-medium text-slate-700">{supply.furnitor.emri}</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="table-td">
                      <span className="text-slate-700">
                        {supply.items.slice(0, 2).map((i) => i.emriProduktit).join(', ')}
                        {supply.items.length > 2 ? ` +${supply.items.length - 2} të tjerë` : ''}
                      </span>
                    </td>
                    <td className="table-td text-center">
                      <span className="badge-gray">{supply.items.length}</span>
                    </td>
                    <td className="table-td text-right font-semibold text-slate-900">
                      {formatCurrency(supply.totali)}
                    </td>
                    <td className="table-td text-center">
                      <button
                        onClick={() => openDetails(supply)}
                        className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                        title="Shiko detajet"
                      >
                        <RiArrowDownLine className="text-lg" />
                      </button>
                    </td>
                    {role === 'admin' && (
                      <td className="table-td text-center">
                        <Link
                          href={`/furnizime/${supply.id}/ndrysho`}
                          className="inline-block p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                          title="Edito furnizimin"
                          aria-label={`Edito furnizimin #${supply.id}`}
                        >
                          <RiEditLine className="text-lg" />
                        </Link>
                      </td>
                    )}
                    <td className="table-td text-center">
                      <button
                        onClick={() => setSupplyToDelete(supply)}
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                        title="Fshi furnizimin"
                      >
                        <RiDeleteBin6Line className="text-lg" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>
      )}

      {/* ── Supply Detail Modal ── */}
      <Modal
        isOpen={!!selectedSupply}
        onClose={closeDetails}
        title={`Detajet e Furnizimit #${selectedSupply?.id}`}
        size="lg"
      >
        {selectedSupply && (
          <div>
            <div className="grid grid-cols-2 gap-3 mb-5 p-4 bg-slate-50 rounded-xl text-sm">
              <div>
                <p className="text-xs text-slate-400 mb-0.5">Furnitori</p>
                <p className="font-medium text-slate-900">
                  {selectedSupply.furnitor?.emri || '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-400 mb-0.5">Data</p>
                <p className="font-medium text-slate-900">{formatDate(selectedSupply.data)}</p>
                {selectedSupply.ndryshuarMe && (
                  <p className="text-xs text-amber-700 mt-0.5">ndryshuar më {formatDateTime(selectedSupply.ndryshuarMe)}</p>
                )}
              </div>
              {selectedSupply.nrFatures && (
                <div>
                  <p className="text-xs text-slate-400 mb-0.5">Nr. i faturës</p>
                  <p className="font-medium text-slate-900">{selectedSupply.nrFatures}</p>
                </div>
              )}
              {selectedSupply.shenime && (
                <div className="col-span-2">
                  <p className="text-xs text-slate-400 mb-0.5">Shënime</p>
                  <p className="text-slate-700">{selectedSupply.shenime}</p>
                </div>
              )}
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto mb-4">
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="table-th">Produkti</th>
                    <th className="table-th text-center">Sasia</th>
                    <th className="table-th text-center">Njësia</th>
                    <th className="table-th text-right">Çm. Blerjes</th>
                    <th className="table-th text-right">Totali</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedSupply.items.map((item) => (
                    <tr
                      key={item.id}
                      ref={item.id === firstFoundLine ? showLine : undefined}
                      className={cn(
                        'border-t border-slate-100',
                        openedId !== null && item.productId === searchedId && 'bg-amber-100'
                      )}
                    >
                      <td className="table-td font-medium">{item.emriProduktit}</td>
                      <td className="table-td text-center">
                        {isWeighted(item.njesia)
                          ? item.sasia.toFixed(3)
                          : item.sasia}
                      </td>
                      <td className="table-td text-center text-slate-400">{item.njesia}</td>
                      <td className="table-td text-right whitespace-nowrap">{exact(item.cmimiBlerjes)} L</td>
                      <td className="table-td text-right font-semibold whitespace-nowrap">
                        {exact(item.totali)} L
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-slate-50 rounded-xl p-4 mb-4">
              <div className="flex justify-between text-sm">
                <span className="text-slate-500">Totali i Furnizimit</span>
                <span className="font-bold text-slate-900 text-base">
                  {exact(selectedSupply.totali)} L
                </span>
              </div>
              <div className="flex justify-between text-xs text-slate-400 mt-1">
                <span>{selectedSupply.items.length} produkte të furnizuara</span>
              </div>
            </div>

            {role === 'admin' && (
              <div className="border border-slate-200 rounded-xl p-4 mb-4">
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <label className="flex items-center gap-2 text-sm font-medium text-slate-700 whitespace-nowrap cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={editMeTvsh}
                      onChange={(e) => setEditMeTvsh(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    Me TVSH
                  </label>
                  <input
                    type="text"
                    value={editNrFatures}
                    onChange={(e) => setEditNrFatures(e.target.value)}
                    placeholder="Nr. i faturës (opsional)"
                    maxLength={60}
                    className="input text-sm flex-1"
                    aria-label="Numri i faturës"
                  />
                  <button
                    onClick={saveInvoice}
                    disabled={
                      savingInvoice ||
                      (editMeTvsh === (selectedSupply.meTvsh ?? false) &&
                        (editNrFatures.trim() || null) === (selectedSupply.nrFatures ?? null))
                    }
                    className="btn-primary whitespace-nowrap"
                  >
                    {savingInvoice ? 'Duke ruajtur...' : 'Ruaj'}
                  </button>
                </div>
                <p className="text-xs text-slate-400 mt-2">
                  Me TVSH: njësitë e këtij furnizimi numërohen edhe te stoku me faturë.
                </p>
              </div>
            )}

            <button onClick={closeDetails} className="btn-secondary w-full">
              Mbyll
            </button>
          </div>
        )}
      </Modal>

      {/* ── Delete Confirmation Modal ── */}
      <Modal
        isOpen={!!supplyToDelete}
        onClose={() => !deleting && setSupplyToDelete(null)}
        title="Fshi Furnizimin"
        size="sm"
      >
        {supplyToDelete && (
          <div>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0">
                <RiDeleteBin6Line className="text-red-600 text-xl" />
              </div>
              <p className="text-slate-700 text-sm leading-relaxed">
                A je i sigurt që dëshiron ta fshish këtë furnizim?
              </p>
            </div>
            <div className="bg-slate-50 rounded-xl p-3 mb-4 text-sm space-y-1">
              <div className="flex justify-between text-slate-600">
                <span>Furnizimi</span>
                <span className="font-mono font-semibold text-blue-600">
                  #{supplyToDelete.id}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Totali</span>
                <span className="font-semibold">{formatCurrency(supplyToDelete.totali)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Produkte</span>
                <span>{supplyToDelete.items.length} artikuj</span>
              </div>
            </div>
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3 mb-5">
              Stoku i produkteve do të ulet automatikisht pas fshirjes.
              {supplyToDelete.meTvsh && ' Edhe stoku me faturë do të ulet.'}
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setSupplyToDelete(null)}
                disabled={deleting}
                className="btn-secondary flex-1"
              >
                Anulo
              </button>
              <button
                onClick={handleDelete}
                disabled={deleting}
                className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-sm font-medium rounded-xl transition-colors"
              >
                {deleting ? 'Duke fshirë...' : 'Fshi Furnizimin'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
