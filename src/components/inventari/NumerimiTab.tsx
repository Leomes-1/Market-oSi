'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import BarcodeField, { type BarcodeFieldHandle } from '@/components/pos/BarcodeField'
import ErrorState from '@/components/ui/ErrorState'
import Modal from '@/components/ui/Modal'
import { lookupBarcode, useCatalog, type CatalogProduct } from '@/lib/catalog'
import { findProducts, searchIndex } from '@/lib/product-search'
import { hasDifference, type CountDetail, type CountLine, type CountSummary } from '@/lib/numerimi'
import { tracksStock, isWeightedUnit } from '@/lib/validation'
import { cn, formatCurrency, formatDateTime } from '@/lib/utils'
import {
  RiArrowLeftLine,
  RiCheckLine,
  RiCheckboxCircleFill,
  RiFlagLine,
  RiLoader4Line,
  RiPauseLine,
  RiPlayLine,
  RiArrowGoBackLine,
} from 'react-icons/ri'

/**
 * "Fillo numërimin" on Inventari (admin only): count the shelves against the
 * app's stock.
 *
 * The count lives in the database, so it can be paused and continued later,
 * on the PC or the phone; the open count reloads when the page comes back
 * into view and every little while, so two devices see each other's work.
 * Products are grouped by category like shelves; kg products have no stock
 * count and are left out. Finishing only records the differences — stock is
 * never changed here.
 */

type View = { kind: 'overview' } | { kind: 'counting' } | { kind: 'review' } | { kind: 'past'; id: number }

interface Overview {
  open: CountDetail | null
  past: CountSummary[]
}

/** How often the open count is reloaded while counting, for the other device's work. */
const SYNC_MS = 20_000

function qty(n: number): string {
  return String(Number(n.toFixed(3)))
}

function signed(n: number): string {
  const v = qty(n)
  return n > 0 ? `+${v}` : v
}

function groupByCategory<T>(items: T[], kategoria: (t: T) => string): Array<{ kategoria: string; items: T[] }> {
  const map = new Map<string, T[]>()
  for (const it of items) {
    const k = kategoria(it) || 'Pa kategori'
    const arr = map.get(k)
    if (arr) arr.push(it)
    else map.set(k, [it])
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b, 'sq'))
    .map(([k, v]) => ({ kategoria: k, items: v }))
}

export default function NumerimiTab() {
  const { products, findByBarcode, refresh: refreshCatalog } = useCatalog()
  const [data, setData] = useState<Overview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [view, setView] = useState<View>({ kind: 'overview' })
  const [starting, setStarting] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [confirmFinish, setConfirmFinish] = useState(false)
  const [past, setPast] = useState<CountDetail | null>(null)
  const [pastLoading, setPastLoading] = useState(false)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) {
      setLoading(true)
      setError(false)
    }
    try {
      const res = await fetch('/api/numerimi', { cache: 'no-store' })
      if (res.status === 401) {
        window.location.href = '/login'
        return
      }
      if (!res.ok) throw new Error()
      setData((await res.json()) as Overview)
    } catch {
      if (!quiet) setError(true)
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    void refreshCatalog()
  }, [load, refreshCatalog])

  // Another device may be counting too: reload when the page comes back into
  // view, and every little while during a count.
  const counting = view.kind === 'counting' || view.kind === 'review'
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(true)
    }
    document.addEventListener('visibilitychange', onVisible)
    const timer = counting ? setInterval(() => void load(true), SYNC_MS) : null
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      if (timer) clearInterval(timer)
    }
  }, [counting, load])

  const open = data?.open ?? null

  // The count was finished elsewhere: leave the counting screens.
  useEffect(() => {
    if (!open && (view.kind === 'counting' || view.kind === 'review')) setView({ kind: 'overview' })
  }, [open, view.kind])

  async function start() {
    setStarting(true)
    try {
      const res = await fetch('/api/numerimi', { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error || 'Numërimi nuk filloi')
        await load(true)
        return
      }
      setData((d) => ({ open: body as CountDetail, past: d?.past ?? [] }))
      setView({ kind: 'counting' })
    } catch {
      toast.error('Numërimi nuk filloi')
    } finally {
      setStarting(false)
    }
  }

  async function openPast(id: number) {
    setView({ kind: 'past', id })
    setPast(null)
    setPastLoading(true)
    try {
      const res = await fetch(`/api/numerimi/${id}`, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      setPast((await res.json()) as CountDetail)
    } catch {
      toast.error('Numërimi nuk u ngarkua')
      setView({ kind: 'overview' })
    } finally {
      setPastLoading(false)
    }
  }

  async function finish() {
    if (!open) return
    setFinishing(true)
    try {
      const res = await fetch(`/api/numerimi/${open.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ veprimi: 'perfundo' }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error || 'Numërimi nuk u përfundua')
        await load(true)
        return
      }
      toast.success('Numërimi përfundoi. Stoku nuk u ndryshua.')
      setConfirmFinish(false)
      await load(true)
      setPast(body as CountDetail)
      setView({ kind: 'past', id: (body as CountDetail).id })
    } catch {
      toast.error('Numërimi nuk u përfundua')
    } finally {
      setFinishing(false)
    }
  }

  /** A line saved (or removed) on this device: show it at once. */
  const applyLine = useCallback((productId: number, line: CountLine | null) => {
    setData((d) => {
      if (!d?.open) return d
      const lines = d.open.lines.filter((l) => l.productId !== productId)
      if (line) lines.push(line)
      return { ...d, open: { ...d.open, lines } }
    })
  }, [])

  // Every product whose stock is counted: the shelves to count.
  const countable = useMemo(
    () =>
      products
        .filter((p) => tracksStock(p.njesia))
        .sort((a, b) => a.emri.localeCompare(b.emri, 'sq')),
    [products]
  )

  if (loading) {
    return <div className="card p-10 text-center text-sm text-slate-400">Duke ngarkuar...</div>
  }
  if (error || !data) {
    return (
      <div className="card overflow-hidden">
        <ErrorState message="Numërimet nuk u ngarkuan" onRetry={() => void load()} />
      </div>
    )
  }

  if (view.kind === 'past') {
    return (
      <PastCount
        count={past}
        loading={pastLoading}
        onBack={() => {
          setView({ kind: 'overview' })
          void load(true)
        }}
      />
    )
  }

  if (open && (view.kind === 'counting' || view.kind === 'review')) {
    return (
      <>
        <Counting
          count={open}
          countable={countable}
          products={products}
          findByBarcode={findByBarcode}
          review={view.kind === 'review'}
          onReview={() => setView({ kind: 'review' })}
          onBackToCounting={() => setView({ kind: 'counting' })}
          onPause={() => {
            setView({ kind: 'overview' })
            toast('Numërimi u pauzua — mund ta vazhdosh kur të duash, edhe nga telefoni.')
          }}
          onFinish={() => setConfirmFinish(true)}
          onLine={applyLine}
        />
        <Modal
          isOpen={confirmFinish}
          onClose={() => !finishing && setConfirmFinish(false)}
          title="Përfundo numërimin"
          size="sm"
        >
          <p className="text-sm text-slate-600 mb-2">
            Numërimi mbyllet dhe ruhet me diferencat e tij. Nuk mund të ndryshohet më.
          </p>
          <p className="text-sm text-slate-600 mb-5">
            <b>Stoku nuk ndryshon.</b> Diferencat i korrigjon vetë më pas.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" disabled={finishing} onClick={() => setConfirmFinish(false)}>
              Anulo
            </button>
            <button
              type="button"
              className="btn-primary flex items-center gap-2"
              disabled={finishing}
              onClick={() => void finish()}
            >
              {finishing ? <RiLoader4Line className="animate-spin" /> : <RiFlagLine />}
              Përfundo
            </button>
          </div>
        </Modal>
      </>
    )
  }

  // ── Overview ─────────────────────────────────────────────────────────────
  const openCounted = open ? open.lines.filter((l) => l.productId !== null).length : 0
  return (
    <div className="space-y-6">
      <div className="card p-4 sm:p-5">
        {open ? (
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-slate-900">Numërim i hapur</p>
              <p className="text-sm text-slate-500">
                Filluar më {formatDateTime(open.filluarMe)}
                {open.userEmail && ` · ${open.userEmail}`}
              </p>
              <Progress done={openCounted} total={countable.length} className="mt-3" />
            </div>
            <button type="button" className="btn-primary flex items-center gap-2 justify-center" onClick={() => setView({ kind: 'counting' })}>
              <RiPlayLine />
              Vazhdo numërimin
            </button>
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <div className="flex-1">
              <p className="font-semibold text-slate-900">Numërimi i stokut</p>
              <p className="text-sm text-slate-500">
                Numëro raftet dhe krahasoji me stokun në app. Mund ta pauzosh dhe ta vazhdosh më vonë, edhe nga
                telefoni. Përfundimi nuk e ndryshon stokun. Produktet me kg nuk numërohen.
              </p>
            </div>
            <button
              type="button"
              className="btn-primary flex items-center gap-2 justify-center"
              disabled={starting}
              onClick={() => void start()}
            >
              {starting ? <RiLoader4Line className="animate-spin" /> : <RiPlayLine />}
              Fillo numërimin
            </button>
          </div>
        )}
      </div>

      <div>
        <h3 className="text-sm font-semibold text-slate-700 mb-2">Numërimet e kaluara</h3>
        {data.past.length === 0 ? (
          <div className="card p-8 text-center text-sm text-slate-400">Asnjë numërim i përfunduar ende</div>
        ) : (
          <div className="card divide-y divide-slate-100 overflow-hidden">
            {data.past.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => void openPast(c.id)}
                className="w-full flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-blue-50 transition-colors"
              >
                <span className="flex-1 min-w-[12rem]">
                  <span className="block font-medium text-slate-800">
                    {c.perfunduarMe ? formatDateTime(c.perfunduarMe) : '—'}
                  </span>
                  <span className="block text-xs text-slate-400">
                    {c.numeruar} nga {c.produkteGjithsej ?? '?'} të numëruara
                    {c.userEmail && ` · ${c.userEmail}`}
                  </span>
                </span>
                <span className={cn('text-sm', c.meDiferenca > 0 ? 'text-amber-700' : 'text-green-700')}>
                  {c.meDiferenca === 0 ? 'Pa diferenca' : `${c.meDiferenca} me diferencë`}
                </span>
                {c.meDiferenca > 0 && (
                  <span
                    className={cn(
                      'text-sm font-semibold tabular-nums',
                      c.vleraDiferencave < 0 ? 'text-red-600' : 'text-slate-900'
                    )}
                  >
                    {formatCurrency(c.vleraDiferencave)}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Progress({ done, total, className }: { done: number; total: number; className?: string }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  return (
    <div className={className}>
      <div className="flex justify-between text-xs text-slate-500 mb-1">
        <span>
          <b className="text-slate-800 tabular-nums">{done}</b> nga <span className="tabular-nums">{total}</span> të numëruara
        </span>
        <span className="tabular-nums">{pct}%</span>
      </div>
      <div
        className="h-2 rounded-full bg-slate-100 overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
      >
        <div className="h-full bg-green-500 transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

// ── Counting ───────────────────────────────────────────────────────────────

function Counting({
  count,
  countable,
  products,
  findByBarcode,
  review,
  onReview,
  onBackToCounting,
  onPause,
  onFinish,
  onLine,
}: {
  count: CountDetail
  countable: CatalogProduct[]
  products: CatalogProduct[]
  findByBarcode: (code: string) => CatalogProduct | undefined
  review: boolean
  onReview: () => void
  onBackToCounting: () => void
  onPause: () => void
  onFinish: () => void
  onLine: (productId: number, line: CountLine | null) => void
}) {
  const barcodeRef = useRef<BarcodeFieldHandle>(null)
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const [query, setQuery] = useState('')
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [highlight, setHighlight] = useState<number | null>(null)
  const [jumpTo, setJumpTo] = useState<number | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const lineByProduct = useMemo(() => {
    const m = new Map<number, CountLine>()
    for (const l of count.lines) if (l.productId !== null) m.set(l.productId, l)
    return m
  }, [count.lines])

  const countableIds = useMemo(() => new Set(countable.map((p) => p.id)), [countable])
  const done = count.lines.filter((l) => l.productId !== null && countableIds.has(l.productId)).length

  const index = useMemo(() => searchIndex(countable), [countable])
  const visible = useMemo(() => {
    let list = query.trim() ? findProducts(index, query, 200) : countable
    if (onlyOpen) list = list.filter((p) => !lineByProduct.has(p.id))
    return list
  }, [query, index, countable, onlyOpen, lineByProduct])
  const groups = useMemo(() => groupByCategory(visible, (p) => p.kategoria), [visible])

  const registerRow = useCallback((id: number, el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(id, el)
    else rowRefs.current.delete(id)
  }, [])

  /** Scrolls to a product, highlights it and puts the cursor in its count field. */
  const jump = useCallback((productId: number) => {
    const el = rowRefs.current.get(productId)
    if (!el) return false
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
    setHighlight(productId)
    if (highlightTimer.current) clearTimeout(highlightTimer.current)
    highlightTimer.current = setTimeout(() => setHighlight(null), 1800)
    return true
  }, [])

  // A jump to a row that isn't rendered yet (filtered out, or from the
  // review screen) waits for the next render.
  useEffect(() => {
    if (jumpTo === null || review) return
    if (jump(jumpTo)) setJumpTo(null)
  }, [jumpTo, review, groups, jump])

  const goTo = useCallback(
    (p: CatalogProduct) => {
      if (!tracksStock(p.njesia)) {
        barcodeRef.current?.flash('error', `${p.emri}: me kg — nuk numërohet`, 1800)
        return
      }
      barcodeRef.current?.clear()
      setQuery('')
      setOnlyOpen(false)
      barcodeRef.current?.flash('success', p.emri, 900)
      setJumpTo(p.id)
    },
    []
  )

  const onScan = useCallback(
    (code: string) => {
      const found = findByBarcode(code)
      if (found) {
        goTo(found)
        return
      }
      barcodeRef.current?.notice('Duke kërkuar...')
      lookupBarcode(code).then(
        (p) => {
          if (p) goTo(p)
          else barcodeRef.current?.flash('error', 'Produkti nuk u gjet', 1500)
        },
        () => barcodeRef.current?.flash('error', 'Gabim gjatë kërkimit të barkodit', 1500)
      )
    },
    [findByBarcode, goTo]
  )
  const onPick = useCallback((p: CatalogProduct) => goTo(p), [goTo])
  const onQuery = useCallback((q: string) => setQuery(q), [])

  /** Saves one product's count. Returns true when saved. */
  const save = useCallback(
    async (productId: number, body: { neRregull: true } | { sasiaNumeruar: string }) => {
      try {
        const res = await fetch(`/api/numerimi/${count.id}/rreshta`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId, ...body }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          toast.error(data.error || 'Nuk u ruajt')
          return false
        }
        onLine(productId, data as CountLine)
        return true
      } catch {
        toast.error('Gabim rrjeti — nuk u ruajt')
        return false
      }
    },
    [count.id, onLine]
  )

  const uncount = useCallback(
    async (productId: number) => {
      try {
        const res = await fetch(`/api/numerimi/${count.id}/rreshta?productId=${productId}`, { method: 'DELETE' })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          toast.error(data.error || 'Nuk u hoq')
          return
        }
        onLine(productId, null)
      } catch {
        toast.error('Gabim rrjeti')
      }
    },
    [count.id, onLine]
  )

  const notCounted = useMemo(() => countable.filter((p) => !lineByProduct.has(p.id)), [countable, lineByProduct])
  const differences = useMemo(
    () =>
      count.lines
        .filter(hasDifference)
        .sort((a, b) => a.kategoria.localeCompare(b.kategoria, 'sq') || a.emriProduktit.localeCompare(b.emriProduktit, 'sq')),
    [count.lines]
  )
  const known = useMemo(() => new Set(products.map((p) => p.id)), [products])

  const header = (
    <div className="card p-3 sm:p-4 mb-4 sticky top-0 z-20">
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        <Progress done={done} total={countable.length} className="flex-1" />
        <div className="flex gap-2 flex-wrap">
          {review ? (
            <button type="button" className="btn-secondary flex items-center gap-2" onClick={onBackToCounting}>
              <RiArrowGoBackLine />
              Kthehu te numërimi
            </button>
          ) : (
            <>
              <button type="button" className="btn-secondary flex items-center gap-2" onClick={onPause}>
                <RiPauseLine />
                Pauzo
              </button>
              <button type="button" className="btn-primary flex items-center gap-2" onClick={onReview}>
                <RiFlagLine />
                Përfundo numërimin
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )

  if (review) {
    const notCountedGroups = groupByCategory(notCounted, (p) => p.kategoria)
    const total = differences.reduce((s, l) => s + l.vleraDiferences, 0)
    return (
      <div>
        {header}
        <div className="card p-4 mb-4">
          <h3 className="font-semibold text-slate-900 mb-1">Të panumëruara ({notCounted.length})</h3>
          {notCounted.length === 0 ? (
            <p className="text-sm text-green-700">Të gjitha produktet u numëruan.</p>
          ) : (
            <>
              <p className="text-xs text-slate-500 mb-3">Kliko një produkt për t’u kthyer tek ai.</p>
              <div className="space-y-3 max-h-80 overflow-y-auto">
                {notCountedGroups.map((g) => (
                  <div key={g.kategoria}>
                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">{g.kategoria}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {g.items.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            onBackToCounting()
                            setQuery('')
                            setOnlyOpen(false)
                            setJumpTo(p.id)
                          }}
                          className="text-sm px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50 transition-colors"
                        >
                          {p.emri}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <DifferencesTable lines={differences} total={total} known={known} />

        <div className="flex justify-end gap-2 mt-4">
          <button type="button" className="btn-secondary" onClick={onBackToCounting}>
            Kthehu te numërimi
          </button>
          <button type="button" className="btn-primary flex items-center gap-2" onClick={onFinish}>
            <RiFlagLine />
            Përfundo numërimin
          </button>
        </div>
      </div>
    )
  }

  return (
    <div>
      {header}

      <div className="card p-3 sm:p-4 mb-4">
        <BarcodeField
          ref={barcodeRef}
          onScan={onScan}
          onPick={onPick}
          onQuery={onQuery}
          products={products}
          findByBarcode={findByBarcode}
          autoFocus
          placeholder="Skano barkodin ose kërko produktin..."
        />
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-600 cursor-pointer select-none w-fit">
          <input
            type="checkbox"
            checked={onlyOpen}
            onChange={(e) => setOnlyOpen(e.target.checked)}
            className="w-4 h-4 accent-blue-600"
          />
          Vetëm të panumëruarat
        </label>
      </div>

      {groups.length === 0 ? (
        <div className="card p-8 text-center text-sm text-slate-400">
          {onlyOpen && !query ? 'Të gjitha produktet u numëruan' : 'Asnjë produkt nuk përputhet'}
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => {
            const counted = g.items.filter((p) => lineByProduct.has(p.id)).length
            return (
              <section key={g.kategoria} className="card overflow-hidden">
                <header className="flex items-center justify-between px-4 py-2 bg-slate-50 border-b border-slate-100">
                  <h3 className="text-sm font-semibold text-slate-700">{g.kategoria}</h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {counted}/{g.items.length}
                  </span>
                </header>
                <div className="divide-y divide-slate-100">
                  {g.items.map((p) => (
                    <CountRow
                      key={p.id}
                      product={p}
                      line={lineByProduct.get(p.id) ?? null}
                      highlighted={highlight === p.id}
                      registerRow={registerRow}
                      onSave={save}
                      onUncount={uncount}
                    />
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

const CountRow = memo(function CountRow({
  product,
  line,
  highlighted,
  registerRow,
  onSave,
  onUncount,
}: {
  product: CatalogProduct
  line: CountLine | null
  highlighted: boolean
  registerRow: (id: number, el: HTMLDivElement | null) => void
  onSave: (productId: number, body: { neRregull: true } | { sasiaNumeruar: string }) => Promise<boolean>
  onUncount: (productId: number) => Promise<void>
}) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const counted = line !== null
  const diff = line && hasDifference(line)

  async function run(body: { neRregull: true } | { sasiaNumeruar: string }) {
    setBusy(true)
    const ok = await onSave(product.id, body)
    setBusy(false)
    if (ok) setDraft('')
  }

  function submitDraft() {
    const t = draft.trim().replace(',', '.')
    if (!t) return
    void run({ sasiaNumeruar: t })
  }

  return (
    <div
      ref={(el) => registerRow(product.id, el)}
      className={cn(
        'px-4 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 transition-colors',
        counted && !diff && 'bg-green-50/70',
        diff && 'bg-amber-50/70',
        highlighted && 'ring-2 ring-inset ring-blue-400 bg-blue-50'
      )}
    >
      <div className="flex-1 min-w-0">
        <p className="font-medium text-slate-800 flex items-center gap-1.5">
          {counted && (
            <RiCheckboxCircleFill className={cn('flex-shrink-0', diff ? 'text-amber-500' : 'text-green-600')} aria-label="E numëruar" />
          )}
          <span className="truncate">{product.emri}</span>
          <span className="text-xs text-slate-400 font-normal">{product.njesia}</span>
        </p>
        <p className="text-xs text-slate-500">
          Në app: <b className="tabular-nums">{qty(line ? line.sasiaApp : product.sasia)}</b>
          {line && (
            <>
              {' · '}Numëruar: <b className="tabular-nums">{qty(line.sasiaNumeruar)}</b>
              {diff ? (
                <span className={cn('ml-1.5 font-semibold tabular-nums', line.diferenca < 0 ? 'text-red-600' : 'text-amber-700')}>
                  ({signed(line.diferenca)})
                </span>
              ) : (
                <span className="ml-1.5 text-green-700">· në rregull</span>
              )}
            </>
          )}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void run({ neRregull: true })}
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-green-600 text-white hover:bg-green-700 disabled:opacity-60 flex items-center gap-1 whitespace-nowrap"
          title="Sasia në raft është e njëjtë me stokun në app"
        >
          <RiCheckLine />
          Në rregull
        </button>
        <input
          type="text"
          inputMode={isWeightedUnit(product.njesia) ? 'decimal' : 'numeric'}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submitDraft()
            }
          }}
          placeholder="Sasia reale"
          className="input py-1.5 text-sm w-28 text-center tabular-nums"
          aria-label={`Sasia e numëruar — ${product.emri}`}
        />
        <button
          type="button"
          disabled={busy || !draft.trim()}
          onClick={submitDraft}
          className="btn-secondary py-1.5 text-sm"
        >
          {busy ? <RiLoader4Line className="animate-spin" /> : 'Ruaj'}
        </button>
        {counted && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void onUncount(product.id)}
            className="text-xs text-slate-400 hover:text-red-600 whitespace-nowrap"
            title="Hiqe numërimin e këtij produkti"
          >
            Hiq
          </button>
        )}
      </div>
    </div>
  )
})

function DifferencesTable({ lines, total, known }: { lines: CountLine[]; total: number; known?: Set<number> }) {
  return (
    <div className="card overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
        <h3 className="font-semibold text-slate-900">Diferencat ({lines.length})</h3>
        {lines.length > 0 && (
          <span className={cn('text-sm font-semibold tabular-nums', total < 0 ? 'text-red-600' : 'text-slate-900')}>
            {formatCurrency(total)}
          </span>
        )}
      </div>
      {lines.length === 0 ? (
        <p className="p-6 text-center text-sm text-green-700">Asnjë diferencë — çdo produkt i numëruar përputhet me appin.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-100">
              <tr>
                <th className="table-th">Produkti</th>
                <th className="table-th text-right">Stoku në app</th>
                <th className="table-th text-right">Numëruar</th>
                <th className="table-th text-right">Diferenca</th>
                <th className="table-th text-right">Vlera (blerje)</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id} className="border-b border-slate-100">
                  <td className="table-td">
                    <span className="font-medium text-slate-800">{l.emriProduktit}</span>
                    <span className="block text-xs text-slate-400">
                      {l.kategoria}
                      {(l.productId === null || (known && !known.has(l.productId))) && ' · produkti është fshirë'}
                    </span>
                  </td>
                  <td className="table-td text-right tabular-nums">{qty(l.sasiaApp)}</td>
                  <td className="table-td text-right tabular-nums">{qty(l.sasiaNumeruar)}</td>
                  <td className={cn('table-td text-right font-semibold tabular-nums', l.diferenca < 0 ? 'text-red-600' : 'text-amber-700')}>
                    {signed(l.diferenca)}
                  </td>
                  <td className={cn('table-td text-right tabular-nums', l.vleraDiferences < 0 ? 'text-red-600' : 'text-slate-800')}>
                    {formatCurrency(l.vleraDiferences)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-slate-50">
                <td className="table-td font-bold" colSpan={4}>
                  Gjithsej
                </td>
                <td className={cn('table-td text-right font-bold tabular-nums', total < 0 ? 'text-red-600' : 'text-slate-900')}>
                  {formatCurrency(total)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}

function PastCount({ count, loading, onBack }: { count: CountDetail | null; loading: boolean; onBack: () => void }) {
  const [showAll, setShowAll] = useState(false)
  const differences = useMemo(() => (count ? count.lines.filter(hasDifference) : []), [count])
  const total = differences.reduce((s, l) => s + l.vleraDiferences, 0)

  return (
    <div>
      <button type="button" onClick={onBack} className="btn-secondary flex items-center gap-2 mb-4">
        <RiArrowLeftLine />
        Numërimet
      </button>
      {loading || !count ? (
        <div className="card p-10 text-center text-sm text-slate-400">Duke ngarkuar...</div>
      ) : (
        <>
          <div className="card p-4 mb-4">
            <p className="font-semibold text-slate-900">
              Numërimi #{count.id} · {count.perfunduarMe ? `përfunduar më ${formatDateTime(count.perfunduarMe)}` : 'i hapur'}
            </p>
            <p className="text-sm text-slate-500">
              Filluar më {formatDateTime(count.filluarMe)}
              {count.userEmail && ` · ${count.userEmail}`}
            </p>
            <p className="text-sm text-slate-600 mt-2">
              {count.lines.length} nga {count.produkteGjithsej ?? '?'} të numëruara
              {count.produkteGjithsej != null &&
                count.produkteGjithsej > count.lines.length &&
                ` · ${count.produkteGjithsej - count.lines.length} pa u numëruar`}
              {' · '}vetëm për lexim — stoku nuk u ndryshua nga ky numërim.
            </p>
          </div>

          <DifferencesTable lines={differences} total={total} />

          <div className="mt-4">
            <button type="button" className="text-sm text-blue-600 hover:underline" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Fshih' : 'Shfaq'} të gjitha të numëruarat ({count.lines.length})
            </button>
            {showAll && (
              <div className="card overflow-x-auto mt-2">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-100">
                    <tr>
                      <th className="table-th">Produkti</th>
                      <th className="table-th">Kategoria</th>
                      <th className="table-th text-right">Stoku në app</th>
                      <th className="table-th text-right">Numëruar</th>
                      <th className="table-th text-right">Diferenca</th>
                    </tr>
                  </thead>
                  <tbody>
                    {count.lines.map((l) => (
                      <tr key={l.id} className="border-b border-slate-100">
                        <td className="table-td font-medium text-slate-800">{l.emriProduktit}</td>
                        <td className="table-td text-slate-500">{l.kategoria}</td>
                        <td className="table-td text-right tabular-nums">{qty(l.sasiaApp)}</td>
                        <td className="table-td text-right tabular-nums">{qty(l.sasiaNumeruar)}</td>
                        <td className={cn('table-td text-right tabular-nums', hasDifference(l) ? 'font-semibold text-amber-700' : 'text-green-700')}>
                          {hasDifference(l) ? signed(l.diferenca) : '✓'}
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
    </div>
  )
}
