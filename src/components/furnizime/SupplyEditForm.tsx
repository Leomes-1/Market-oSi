'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import toast from 'react-hot-toast'
import BarcodeField, { type BarcodeFieldHandle } from '@/components/pos/BarcodeField'
import { requireOnline } from '@/lib/offline/connection'
import Modal from '@/components/ui/Modal'
import { lookupBarcode, useCatalog, type CatalogProduct } from '@/lib/catalog'
import { findProducts, searchIndex } from '@/lib/product-search'
import { pendingLabel } from '@/lib/pricing'
import { isWeightedUnit, tracksStock } from '@/lib/validation'
import { cn, formatCurrency } from '@/lib/utils'
import {
  RiAddLine,
  RiArrowLeftLine,
  RiCheckLine,
  RiCloseLine,
  RiErrorWarningLine,
  RiLoader4Line,
  RiSubtractLine,
} from 'react-icons/ri'

/** A saved supply as GET /api/supplies/[id] returns it (admin). */
export interface SupplyToEdit {
  id: number
  furnitorId: number | null
  furnitor: { id: number; emri: string } | null
  data: string
  shenime: string | null
  totali: number
  meTvsh: boolean
  nrFatures: string | null
  items: Array<{
    productId: number
    emriProduktit: string
    njesia: string
    sasia: number
    cmimiBlerjes: number
    cmimiShitjes: number | null
  }>
}

interface Line {
  productId: number
  emri: string
  njesia: string
  /** Typed text, so "1." or "" can be on screen while typing. */
  sasia: string
  cmimiBlerjes: string
  cmimiShitjes: string
  updatePrice: boolean
}

interface Form {
  furnitorId: number | null
  data: string
  shenime: string
  meTvsh: boolean
  nrFatures: string
  lines: Line[]
}

function dateString(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function num(raw: string): number {
  const n = Number(raw.trim().replace(',', '.'))
  return Number.isFinite(n) ? n : NaN
}

function fmtQty(n: number): string {
  return String(Number(n.toFixed(3)))
}

/** Step for − / +: whole units for copë, 0.1 for weighed units. */
function stepOf(njesia: string) {
  return isWeightedUnit(njesia) ? 0.1 : 1
}

/** Client-side check of one line; the server checks everything again. */
function lineError(l: Line): string | null {
  const q = num(l.sasia)
  if (!Number.isFinite(q) || q <= 0) return 'Sasia duhet të jetë më e madhe se 0'
  if (!isWeightedUnit(l.njesia) && !Number.isInteger(q)) return 'Sasia duhet të jetë numër i plotë'
  if (isWeightedUnit(l.njesia) && Math.abs(q - Number(q.toFixed(3))) > 1e-9) return 'Deri në 3 shifra pas presjes'
  const b = num(l.cmimiBlerjes)
  if (!Number.isFinite(b) || b < 0) return 'Çmimi i blerjes i pavlefshëm'
  // Empty sale price is allowed: the line then records none.
  if (l.cmimiShitjes.trim() !== '') {
    const s = num(l.cmimiShitjes)
    if (!Number.isFinite(s) || s < 0) return 'Çmimi i shitjes i pavlefshëm'
  }
  return null
}

function lineTotal(l: Line): number {
  const q = num(l.sasia)
  const b = num(l.cmimiBlerjes)
  return Number.isFinite(q) && Number.isFinite(b) ? q * b : 0
}

/**
 * "Edito furnizimin" (admin only): only the supply's own lines, like
 * "Edito Faturën" in Historiku. Add a product by scan or search, remove one
 * with ×. Saving sends the whole supply to PUT /api/supplies/[id], which
 * applies only the differences (stock by difference, refusal when units were
 * sold, pending prices, invoiced stock). A refusal is shown under the line it
 * names.
 */
export default function SupplyEditForm({ supply }: { supply: SupplyToEdit }) {
  const router = useRouter()
  const { products, findByBarcode, refresh } = useCatalog()
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])

  const initial = useMemo<Form>(
    () => ({
      furnitorId: supply.furnitorId,
      data: dateString(new Date(supply.data)),
      shenime: supply.shenime ?? '',
      meTvsh: supply.meTvsh,
      nrFatures: supply.nrFatures ?? '',
      lines: supply.items.map((i) => ({
        productId: i.productId,
        emri: i.emriProduktit,
        njesia: i.njesia,
        sasia: fmtQty(i.sasia),
        cmimiBlerjes: String(i.cmimiBlerjes),
        cmimiShitjes: i.cmimiShitjes != null ? String(i.cmimiShitjes) : '',
        updatePrice: false,
      })),
    }),
    [supply]
  )
  // What "unchanged" means. Starts as the supply; when the catalogue arrives
  // the same fill-in (current name, unit, sale price) is applied to both, so
  // loading alone never counts as a change.
  const [baseline, setBaseline] = useState<Form>(initial)
  const [form, setForm] = useState<Form>(initial)
  const [suppliers, setSuppliers] = useState<Array<{ id: number; emri: string }>>(
    supply.furnitor ? [supply.furnitor] : []
  )
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  /** Server refusal: under the line it names, or at the bottom when it names none on screen. */
  const [serverError, setServerError] = useState<{ productId: number | null; message: string } | null>(null)
  const [leaveTo, setLeaveTo] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<number | null>(null)

  const barcodeRef = useRef<BarcodeFieldHandle>(null)
  const qtyRefs = useRef<Map<number, HTMLInputElement>>(new Map())
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Current names and units come from the catalogue once it is in, and a
  // line that recorded no sale price shows the product's.
  const catalogReady = products.length > 0
  useEffect(() => {
    if (!catalogReady) return
    const fill = (f: Form): Form => ({
      ...f,
      lines: f.lines.map((l) => {
        const p = productById.get(l.productId)
        return p ? { ...l, emri: p.emri, njesia: p.njesia, cmimiShitjes: l.cmimiShitjes || String(p.cmimiShitjes) } : l
      }),
    })
    setBaseline(fill)
    setForm(fill)
    // Only when the catalogue arrives; edits made since are kept.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogReady])

  useEffect(() => {
    let cancelled = false
    fetch('/api/suppliers')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: Array<{ id: number; emri: string }>) => {
        if (cancelled || !Array.isArray(rows)) return
        const list = rows.map((s) => ({ id: s.id, emri: s.emri }))
        if (supply.furnitor && !list.some((s) => s.id === supply.furnitor!.id)) list.push(supply.furnitor)
        setSuppliers(list.sort((a, b) => a.emri.localeCompare(b.emri, 'sq')))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [supply.furnitor])

  // ── Unsaved changes ────────────────────────────────────────────────────
  // Lines compare by their text as typed; "Ruaj" is what normalises them.
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty && !saving

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return
      e.preventDefault()
      e.returnValue = ''
    }
    // Links elsewhere in the app (sidebar, header): ask first.
    const onClick = (e: MouseEvent) => {
      if (!dirtyRef.current || e.defaultPrevented || e.button !== 0) return
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a || a.target === '_blank') return
      const url = new URL(a.href, window.location.href)
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return
      e.preventDefault()
      e.stopPropagation()
      setLeaveTo(url.pathname + url.search)
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [])

  function leave(to = '/furnizime') {
    if (dirty) setLeaveTo(to)
    else router.push(to)
  }

  // ── Lines ──────────────────────────────────────────────────────────────
  function setLine(productId: number, patch: Partial<Line>) {
    setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.productId === productId ? { ...l, ...patch } : l)) }))
    if (serverError?.productId === productId) setServerError(null)
  }

  function bump(l: Line, dir: 1 | -1) {
    const cur = num(l.sasia)
    const step = stepOf(l.njesia)
    const next = Math.max(step, (Number.isFinite(cur) ? cur : 0) + dir * step)
    setLine(l.productId, { sasia: fmtQty(next) })
  }

  function removeLine(productId: number) {
    setForm((f) => ({ ...f, lines: f.lines.filter((l) => l.productId !== productId) }))
    if (serverError?.productId === productId) setServerError(null)
  }

  const focusLine = useCallback((productId: number) => {
    requestAnimationFrame(() => {
      const el = qtyRefs.current.get(productId)
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' })
        el.focus({ preventScroll: true })
        el.select()
      }
    })
    setHighlight(productId)
    if (highlightTimer.current) clearTimeout(highlightTimer.current)
    highlightTimer.current = setTimeout(() => setHighlight(null), 1500)
  }, [])

  const formRef = useRef(form)
  formRef.current = form

  /** Adds a product, or focuses its quantity when it is already a line. */
  const addProduct = useCallback(
    (p: CatalogProduct) => {
      barcodeRef.current?.clear()
      setQuery('')
      if (formRef.current.lines.some((l) => l.productId === p.id)) {
        barcodeRef.current?.flash('success', `${p.emri} është tashmë në furnizim`, 1200)
        focusLine(p.id)
        return
      }
      setForm((f) => ({
        ...f,
        lines: [
          ...f.lines,
          {
            productId: p.id,
            emri: p.emri,
            njesia: p.njesia,
            sasia: '1',
            cmimiBlerjes: String(p.cmimiBlerjes ?? 0),
            cmimiShitjes: String(p.cmimiShitjes),
            updatePrice: false,
          },
        ],
      }))
      barcodeRef.current?.flash('success', `${p.emri} u shtua`, 900)
      focusLine(p.id)
    },
    [focusLine]
  )

  const onScan = useCallback(
    (code: string) => {
      const found = findByBarcode(code)
      if (found) {
        addProduct(found)
        return
      }
      barcodeRef.current?.notice('Duke kërkuar...')
      lookupBarcode(code).then(
        (p) => {
          if (p) addProduct(p)
          else barcodeRef.current?.flash('error', 'Produkti nuk u gjet', 1500)
        },
        () => barcodeRef.current?.flash('error', 'Gabim gjatë kërkimit të barkodit', 1500)
      )
    },
    [findByBarcode, addProduct]
  )
  const onPick = useCallback((p: CatalogProduct) => addProduct(p), [addProduct])
  const onQuery = useCallback((q: string) => setQuery(q), [])
  const index = useMemo(() => searchIndex(products), [products])
  const results = useMemo(() => (query.trim() ? findProducts(index, query, 8) : []), [index, query])

  // ── Totals and save ────────────────────────────────────────────────────
  const total = form.lines.reduce((s, l) => s + lineTotal(l), 0)
  const diff = total - supply.totali
  const errors = new Map(form.lines.map((l) => [l.productId, lineError(l)]))
  const hasErrors = Array.from(errors.values()).some(Boolean)

  /** The line a server message names ("…"), else the longest line name it contains. */
  function lineNamedIn(message: string): number | null {
    const quoted = Array.from(message.matchAll(/"([^"]+)"/g)).map((m) => m[1])
    const byQuote = form.lines.find((l) => quoted.includes(l.emri))
    if (byQuote) return byQuote.productId
    const contained = form.lines
      .filter((l) => message.includes(l.emri))
      .sort((a, b) => b.emri.length - a.emri.length)[0]
    return contained?.productId ?? null
  }

  async function save() {
    if (!requireOnline('Editimi i furnizimit')) return
    if (form.lines.length === 0) {
      toast.error('Furnizimi duhet të ketë të paktën një produkt. Për ta hequr të gjithë, fshije furnizimin.')
      return
    }
    if (hasErrors) {
      toast.error('Korrigjo rreshtat me gabim')
      return
    }
    setSaving(true)
    setServerError(null)
    try {
      const res = await fetch(`/api/supplies/${supply.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          furnitorId: form.furnitorId,
          // The date only when changed, so the stored time stays as it was.
          ...(form.data !== initial.data ? { data: form.data } : {}),
          shenime: form.shenime.trim() || null,
          items: form.lines.map((l) => ({
            productId: l.productId,
            sasia: num(l.sasia),
            cmimiBlerjes: num(l.cmimiBlerjes),
            cmimiShitjes: l.cmimiShitjes.trim() === '' ? null : num(l.cmimiShitjes),
            updatePrice: l.updatePrice,
          })),
          meTvsh: form.meTvsh,
          nrFatures: form.nrFatures.trim() || null,
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const message: string = body.error || 'Gabim gjatë ruajtjes'
        const productId = lineNamedIn(message)
        setServerError({ productId, message })
        if (productId !== null) focusLine(productId)
        toast.error('Ndryshimet nuk u ruajtën')
        setSaving(false)
        return
      }
      toast.success('Furnizimi u ndryshua')
      dirtyRef.current = false
      await refresh()
      router.push('/furnizime')
    } catch {
      setServerError({ productId: null, message: 'Gabim rrjeti — ndryshimet nuk u ruajtën' })
      setSaving(false)
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 lg:pt-8 max-w-4xl mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <button
          type="button"
          onClick={() => leave()}
          className="p-1.5 -ml-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          aria-label="Kthehu te furnizimet"
        >
          <RiArrowLeftLine className="text-xl" />
        </button>
        <h1 className="text-xl font-bold text-slate-900">Edito Furnizimin #{supply.id}</h1>
      </div>

      {/* Header fields */}
      <div className="card p-4 mb-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block">
          <span className="text-xs font-medium text-slate-500">Furnitori</span>
          <select
            value={form.furnitorId ?? ''}
            onChange={(e) => setForm((f) => ({ ...f, furnitorId: e.target.value ? Number(e.target.value) : null }))}
            className="input mt-1 w-full"
          >
            <option value="">Pa furnitor</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.emri}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-medium text-slate-500">Data</span>
          <input
            type="date"
            value={form.data}
            onChange={(e) => setForm((f) => ({ ...f, data: e.target.value }))}
            className="input mt-1 w-full"
          />
        </label>
        <div className="flex items-end gap-3 sm:col-span-2">
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700 whitespace-nowrap cursor-pointer select-none pb-2.5">
            <input
              type="checkbox"
              checked={form.meTvsh}
              onChange={(e) => setForm((f) => ({ ...f, meTvsh: e.target.checked }))}
              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            Me TVSH
          </label>
          <input
            type="text"
            value={form.nrFatures}
            onChange={(e) => setForm((f) => ({ ...f, nrFatures: e.target.value }))}
            placeholder="Nr. i faturës (opsional)"
            maxLength={60}
            className="input flex-1 min-w-0"
            aria-label="Numri i faturës"
          />
        </div>
        <input
          type="text"
          value={form.shenime}
          onChange={(e) => setForm((f) => ({ ...f, shenime: e.target.value }))}
          placeholder="Shënime (opsionale)"
          className="input sm:col-span-2"
          aria-label="Shënime"
        />
      </div>

      {/* Lines */}
      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">
        Produktet në furnizim ({form.lines.length})
      </p>
      {form.lines.length === 0 ? (
        <div className="text-center py-6 text-slate-400 text-sm bg-slate-50 rounded-xl mb-3">
          Nuk ka produkte. Shto produkte më poshtë, ose fshije furnizimin nga lista.
        </div>
      ) : (
        <div className="space-y-2 mb-3">
          {form.lines.map((l) => {
            const p = productById.get(l.productId)
            const pending = p
              ? pendingLabel(
                  {
                    id: p.id,
                    sasia: p.sasia,
                    cmimiBlerjes: p.cmimiBlerjes ?? 0,
                    cmimiShitjes: p.cmimiShitjes,
                    cmimiBlerjesRi: p.cmimiBlerjesRi ?? null,
                    cmimiShitjesRi: p.cmimiShitjesRi,
                    sasiaVjeter: p.sasiaVjeter,
                  },
                  p.njesia
                )
              : null
            const err = errors.get(l.productId)
            const srv = serverError?.productId === l.productId ? serverError.message : null
            return (
              <div
                key={l.productId}
                className={cn(
                  'p-3 bg-slate-50 rounded-xl border transition-colors',
                  srv || err ? 'border-red-300 bg-red-50/40' : 'border-transparent',
                  highlight === l.productId && 'ring-2 ring-blue-400'
                )}
              >
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">
                      {l.emri} <span className="text-xs font-normal text-slate-400">{l.njesia}</span>
                    </p>
                    <p className="text-xs text-slate-400">
                      {p && tracksStock(p.njesia) ? `Stoku tani: ${fmtQty(p.sasia)}` : 'Pa stok të numëruar'}
                    </p>
                  </div>
                  <span className="text-sm font-semibold text-slate-900 tabular-nums whitespace-nowrap pt-0.5">
                    {formatCurrency(lineTotal(l))}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeLine(l.productId)}
                    className="p-1 text-slate-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                    title="Hiqe nga furnizimi"
                    aria-label={`Hiqe ${l.emri}`}
                  >
                    <RiCloseLine className="text-lg" />
                  </button>
                </div>

                <div className="mt-2 grid grid-cols-2 sm:grid-cols-[auto_1fr_1fr_auto] items-end gap-2">
                  <div className="col-span-2 sm:col-span-1">
                    <span className="block text-[11px] text-slate-500 mb-0.5">Sasia</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => bump(l, -1)}
                        className="w-9 h-9 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-500 hover:bg-slate-100"
                        aria-label="Zbrit"
                      >
                        <RiSubtractLine />
                      </button>
                      <input
                        ref={(el) => {
                          if (el) qtyRefs.current.set(l.productId, el)
                          else qtyRefs.current.delete(l.productId)
                        }}
                        type="text"
                        inputMode={isWeightedUnit(l.njesia) ? 'decimal' : 'numeric'}
                        value={l.sasia}
                        onChange={(e) => setLine(l.productId, { sasia: e.target.value })}
                        onFocus={(e) => e.target.select()}
                        className="w-20 h-9 text-center text-sm font-medium border border-slate-200 rounded-lg bg-white tabular-nums focus:outline-none focus:ring-1 focus:ring-blue-500"
                        aria-label={`Sasia — ${l.emri}`}
                      />
                      <button
                        type="button"
                        onClick={() => bump(l, 1)}
                        className="w-9 h-9 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-500 hover:bg-slate-100"
                        aria-label="Shto"
                      >
                        <RiAddLine />
                      </button>
                    </div>
                  </div>
                  <label className="block">
                    <span className="block text-[11px] text-slate-500 mb-0.5">Çm. blerjes</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={l.cmimiBlerjes}
                      onChange={(e) => setLine(l.productId, { cmimiBlerjes: e.target.value })}
                      onFocus={(e) => e.target.select()}
                      className="input h-9 py-1 text-sm text-right w-full tabular-nums"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[11px] text-slate-500 mb-0.5">Çm. shitjes</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={l.cmimiShitjes}
                      onChange={(e) => setLine(l.productId, { cmimiShitjes: e.target.value })}
                      onFocus={(e) => e.target.select()}
                      className="input h-9 py-1 text-sm text-right w-full tabular-nums"
                    />
                  </label>
                  <label
                    className="col-span-2 sm:col-span-1 flex items-center gap-2 text-sm text-slate-700 cursor-pointer select-none h-9"
                    title="Përditëso çmimet te produkti (stoku i vjetër shitet me çmimet e vjetra)"
                  >
                    <input
                      type="checkbox"
                      checked={l.updatePrice}
                      onChange={(e) => setLine(l.productId, { updatePrice: e.target.checked })}
                      className="w-4 h-4 accent-blue-600"
                    />
                    Përditëso
                  </label>
                </div>

                {pending && <p className="text-xs text-amber-600 mt-1.5">⏳ {pending}</p>}
                {err && <p className="text-xs text-red-600 mt-1.5">{err}</p>}
                {srv && (
                  <p className="text-sm text-red-700 mt-1.5 flex gap-1.5">
                    <RiErrorWarningLine className="flex-shrink-0 mt-0.5" />
                    {srv}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Add a product */}
      <div className="border-t border-slate-100 pt-3 mb-4">
        {!adding ? (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex items-center gap-1.5 text-sm text-blue-600 hover:text-blue-700 font-medium"
          >
            <RiAddLine className="text-base" />
            Shto produkt
          </button>
        ) : (
          <div>
            <div className="flex items-start gap-2">
              <div className="flex-1 min-w-0">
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
              </div>
              <button
                type="button"
                onClick={() => {
                  setAdding(false)
                  setQuery('')
                }}
                className="p-2.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
                aria-label="Mbyll kërkimin"
              >
                <RiCloseLine className="text-lg" />
              </button>
            </div>
            {results.length > 0 && (
              <ul className="mt-2 divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden max-h-64 overflow-y-auto">
                {results.map((p) => {
                  const inSupply = form.lines.some((l) => l.productId === p.id)
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => addProduct(p)}
                        className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-blue-50 active:bg-blue-100"
                      >
                        <RiAddLine className="text-blue-500 flex-shrink-0" />
                        <span className="flex-1 min-w-0">
                          <span className="block text-sm font-medium text-slate-800 truncate">{p.emri}</span>
                          <span className="block text-xs text-slate-400">
                            {p.njesia}
                            {tracksStock(p.njesia) && ` · stok ${fmtQty(p.sasia)}`}
                            {p.furnitorEmri && ` · ${p.furnitorEmri}`}
                          </span>
                        </span>
                        {inSupply && <span className="badge-gray whitespace-nowrap">në furnizim</span>}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      {serverError && serverError.productId === null && (
        <div className="mb-4 p-3 rounded-xl border border-red-200 bg-red-50 text-sm text-red-700 flex gap-2">
          <RiErrorWarningLine className="flex-shrink-0 mt-0.5" />
          {serverError.message}
        </div>
      )}

      {/* Totals */}
      <div className="bg-slate-50 rounded-xl p-4 mb-4 space-y-1.5 text-sm">
        <div className="flex justify-between gap-3">
          <span className="text-slate-500">Totali i vjetër → Totali i ri</span>
          <span className="tabular-nums text-right">
            <span className="text-slate-500">{formatCurrency(supply.totali)}</span>
            {' → '}
            <b className="text-slate-900">{formatCurrency(total)}</b>
          </span>
        </div>
        <div className="flex justify-between gap-3">
          <span className="text-slate-500">Diferenca</span>
          <span
            className={cn(
              'tabular-nums font-semibold',
              Math.abs(diff) < 0.005 ? 'text-slate-500' : diff > 0 ? 'text-amber-700' : 'text-green-700'
            )}
          >
            {diff > 0.005 ? '+' : ''}
            {formatCurrency(diff)}
          </span>
        </div>
      </div>

      {/* Actions: stick to the bottom of the screen, so they stay in reach on a phone */}
      <div className="sticky bottom-0 z-20 -mx-4 sm:-mx-6 lg:-mx-8 border-t border-slate-200 bg-white/95 backdrop-blur px-4 sm:px-6 lg:px-8 py-3">
        <div className="flex gap-3">
          <button type="button" onClick={() => leave()} disabled={saving} className="btn-secondary flex-1">
            Anulo
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty || form.lines.length === 0}
            className="btn-primary flex-1 flex items-center justify-center gap-2"
          >
            {saving ? <RiLoader4Line className="animate-spin" /> : <RiCheckLine />}
            {saving ? 'Duke ruajtur...' : 'Ruaj ndryshimet'}
          </button>
        </div>
      </div>

      <Modal isOpen={leaveTo !== null} onClose={() => setLeaveTo(null)} title="Ndryshime të paruajtura" size="sm">
        <p className="text-sm text-slate-600 mb-5">Ke ndryshime që nuk janë ruajtur. Të largohesh pa i ruajtur?</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={() => setLeaveTo(null)}>
            Qëndro
          </button>
          <button
            type="button"
            className="btn-danger"
            onClick={() => {
              const to = leaveTo ?? '/furnizime'
              dirtyRef.current = false
              setLeaveTo(null)
              router.push(to)
            }}
          >
            Largohu pa ruajtur
          </button>
        </div>
      </Modal>
    </div>
  )
}
