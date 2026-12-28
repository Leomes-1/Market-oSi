'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CatalogProduct } from './catalog-shape'
import { fetchWithin, isOffline, markOffline } from './offline/connection'
import { deleteKv, getKv, putKv, type OfflineSale } from './offline/db'
import { withoutCost, withoutWaiting } from './offline/stock'

export type { CatalogProduct }

/**
 * One shared copy of the product catalogue for the whole app.
 *
 * ~600 products is small enough to hold on the client, so searching and
 * resolving a barcode cost nothing — no request, no debounce, no race. The
 * store lives at module scope, so moving between the POS, products, supplies
 * and personal-use screens reuses the same data instead of refetching it.
 *
 * Stale-while-revalidate: a refresh never empties or blanks the cache. The old
 * copy keeps answering every lookup until the new one has fully arrived, and
 * a failed refresh just leaves the old copy in place.
 *
 * Call `refresh()` after anything that changes products or stock. The POS
 * instead patches the rows a sale touched from the sale's own response
 * (`patchCatalog`), and the copy revalidates in the background when a screen
 * using it mounts or the tab comes back, at most once a minute — so other
 * tills' sales still arrive without a full download after every sale.
 *
 * Offline: the server's rows are also kept on the device (without costs), and
 * what the screens see is always those rows minus this device's sales that
 * are still waiting to be sent (lib/offline).
 */

type Listener = () => void

/** Stable identity so an empty catalogue doesn't invalidate memos each render. */
const EMPTY: CatalogProduct[] = []

/** The rows as the server last gave them. */
let server: CatalogProduct[] | null = null
/** What everyone reads: `server` minus the sales waiting on this device. */
let cache: CatalogProduct[] | null = null
let waiting: OfflineSale[] = []
let inflight: Promise<CatalogProduct[]> | null = null
let lastError = false
let loadedAt = 0
const listeners = new Set<Listener>()

/** Revalidate in the background when the copy is older than this. */
const STALE_MS = 60_000

/**
 * Patches applied while a full load was in flight. That load may have been
 * read before the change, so they are re-applied on top of what it returns.
 */
let patchSeq = 0
let recentPatches: Array<{ seq: number; rows: CatalogPatch[] }> = []

/**
 * Rows fetched one at a time by `lookupBarcode` before the full catalogue has
 * arrived. Folded into the catalogue when it lands, so a product found during
 * the first load isn't forgotten if that load was read before it existed.
 */
const early = new Map<number, CatalogProduct>()

function emit() {
  listeners.forEach((l) => l())
}

/** Replaces the server's rows and everything derived from them. */
function setServer(rows: CatalogProduct[]) {
  server = rows
  cache = withoutWaiting(rows, waiting)
  saveCopy()
}

/** The sales waiting on this device changed (lib/offline/queue). */
export function setWaitingSales(sales: OfflineSale[]) {
  if (sales.length === 0 && waiting.length === 0) return
  waiting = sales
  if (!server) return
  cache = withoutWaiting(server, waiting)
  emit()
}

// ── The copy on the device ─────────────────────────────────────────────────

const COPY_KEY = 'catalog'
interface CatalogCopy {
  rows: CatalogProduct[]
  /** When the server last confirmed it (ms). */
  at: number
}

let copyTimer: ReturnType<typeof setTimeout> | null = null
/** The device clock never reads earlier than this; see `deviceNow`. */
let copyAt = 0

/** Saved shortly after a change, so a run of sales writes it once. */
function saveCopy() {
  if (typeof indexedDB === 'undefined' || copyTimer) return
  copyTimer = setTimeout(() => {
    copyTimer = null
    if (!server) return
    const copy: CatalogCopy = { rows: withoutCost(server), at: loadedAt || copyAt }
    copyAt = Math.max(copyAt, loadedAt)
    putKv(COPY_KEY, copy).catch(() => {})
  }, 500)
}

/** Uses the device's copy while there is nothing better. */
async function readCopy(): Promise<boolean> {
  if (cache) return true
  try {
    const copy = await getKv<CatalogCopy>(COPY_KEY)
    if (copy) copyAt = Math.max(copyAt, copy.at)
    if (cache || !copy?.rows?.length) return cache !== null
    server = copy.rows
    cache = withoutWaiting(copy.rows, waiting)
    loadedAt = 0
    emit()
    return true
  } catch {
    return false
  }
}

/** On logout: the next person may not be allowed to see it. */
export async function forgetCopy() {
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = null
  await deleteKv(COPY_KEY).catch(() => {})
}

/**
 * The time for a sale made now. A PC whose clock battery is dead wakes up from
 * a power cut in the past; the last time the server answered is then closer.
 */
export function deviceNow(): Date {
  return new Date(Math.max(Date.now(), copyAt))
}

/** The POS stays open on an expired login (the bar asks for it); others leave. */
let onExpired: () => void = () => {
  window.location.href = '/login'
}
export function setLoginExpiredHandler(handler: () => void) {
  onExpired = handler
}

/** How long a first load may take before the device's copy is shown. */
const COPY_AFTER_MS = 2_500
const LOAD_TIMEOUT_MS = 20_000

async function load(force: boolean): Promise<CatalogProduct[]> {
  if (!force && cache) return cache
  // Collapse concurrent callers (several components mounting at once) onto a
  // single request.
  if (!force && inflight) return inflight

  const startedAt = patchSeq
  const slow = cache ? null : setTimeout(() => void readCopy(), isOffline() ? 0 : COPY_AFTER_MS)
  inflight = (async () => {
    try {
      const res = await fetchWithin(LOAD_TIMEOUT_MS, '/api/products/catalog').catch((e) => {
        markOffline()
        throw e
      })
      if (res.status === 401) {
        onExpired()
        await readCopy()
        return cache ?? []
      }
      if (!res.ok) throw new Error('catalog request failed')
      const data = (await res.json()) as CatalogProduct[]
      const next = Array.isArray(data) ? data : []
      if (early.size) {
        const ids = new Set(next.map((p) => p.id))
        early.forEach((p) => {
          if (!ids.has(p.id)) next.push(p)
        })
        early.clear()
      }
      // Swapped in only now, complete — never replaced by a partial or empty copy.
      loadedAt = Date.now()
      setServer(
        recentPatches
          .filter((p) => p.seq > startedAt)
          .reduce((rows, p) => applyPatch(rows, p.rows), next)
      )
      recentPatches = []
      lastError = false
      return cache ?? []
    } catch {
      await readCopy()
      lastError = true
      // Keep serving the previous copy rather than blanking the screen.
      return cache ?? []
    } finally {
      if (slow) clearTimeout(slow)
      inflight = null
      emit()
    }
  })()

  return inflight
}

/**
 * The catalogue for code outside React (or a screen that only needs it on
 * demand): the cached copy if there is one, otherwise a single load shared
 * with anything else asking at the same time.
 */
export function getCatalog(): Promise<CatalogProduct[]> {
  return load(false)
}

/** Refetches in the background; the current copy stays in use meanwhile. */
export async function refreshCatalog(): Promise<CatalogProduct[]> {
  return load(true)
}

/** Lets non-React code (or a page that already has fresh rows) seed the cache. */
export function primeCatalog(products: CatalogProduct[]) {
  loadedAt = Date.now()
  setServer(products)
  emit()
}

/** Fields a sale can change on a product. */
export type CatalogPatch = Pick<CatalogProduct, 'id' | 'sasia' | 'cmimiShitjes' | 'cmimiShitjesRi' | 'sasiaVjeter'> &
  Partial<Pick<CatalogProduct, 'cmimiBlerjes' | 'cmimiBlerjesRi'>>

function applyPatch(rows: CatalogProduct[], patches: CatalogPatch[]): CatalogProduct[] {
  const byId = new Map(patches.map((p) => [p.id, p]))
  return rows.map((row) => {
    const patch = byId.get(row.id)
    if (!patch) return row
    const next: CatalogProduct = {
      ...row,
      sasia: patch.sasia,
      cmimiShitjes: patch.cmimiShitjes,
      cmimiShitjesRi: patch.cmimiShitjesRi,
      sasiaVjeter: patch.sasiaVjeter,
    }
    // Cost fields only where this copy already carries them: cashiers'
    // catalogue never has them, and a patch must not add them.
    if ('cmimiBlerjes' in row && patch.cmimiBlerjes !== undefined) next.cmimiBlerjes = patch.cmimiBlerjes
    if ('cmimiBlerjesRi' in row && patch.cmimiBlerjesRi !== undefined) next.cmimiBlerjesRi = patch.cmimiBlerjesRi
    return next
  })
}

/**
 * Updates stock and prices of the given products in place, from data the
 * server just returned (a completed sale), instead of refetching everything.
 */
export function patchCatalog(rows: CatalogPatch[]) {
  if (rows.length === 0 || !server) return
  if (inflight) recentPatches.push({ seq: ++patchSeq, rows })
  setServer(applyPatch(server, rows))
  emit()
}

/** Background refresh if the copy is older than STALE_MS. Never blanks it. */
export function revalidateIfStale() {
  if (cache && !inflight && !isOffline() && Date.now() - loadedAt > STALE_MS) void load(true)
}

/**
 * Inserts or replaces rows by id, keeping everything else as it is. Exported
 * for rows the server just returned whole, e.g. after toggling a POS tile.
 */
export function upsertCatalog(rows: CatalogProduct[]) {
  if (rows.length === 0) return
  if (!server) {
    rows.forEach((p) => early.set(p.id, p))
    emit()
    return
  }
  const byId = new Map(rows.map((p) => [p.id, p]))
  const next = server.map((p) => {
    const row = byId.get(p.id)
    if (!row) return p
    byId.delete(p.id)
    return row
  })
  // Rows that are new to this copy: slot them in by name, like the server's order.
  byId.forEach((p) => {
    const at = next.findIndex((q) => q.emri.localeCompare(p.emri) > 0)
    if (at === -1) next.push(p)
    else next.splice(at, 0, p)
  })
  setServer(next)
  emit()
}

const lookups = new Map<string, Promise<CatalogProduct | null>>()

/**
 * Asks the server for one barcode the cached copy doesn't know — a product
 * added elsewhere since this page loaded. A hit is added to the cache, so the
 * next scan of it is answered locally. Resolves null when no product has the
 * barcode; rejects when the request itself failed.
 *
 * Concurrent scans of the same code share one request.
 */
export function lookupBarcode(code: string): Promise<CatalogProduct | null> {
  const key = code.trim()
  const pending = lookups.get(key)
  if (pending) return pending

  const request = (async () => {
    try {
      if (isOffline()) throw new Error('offline')
      const res = await fetchWithin(5_000, `/api/products/barcode?code=${encodeURIComponent(key)}`)
      if (res.status === 401) {
        onExpired()
        throw new Error('login expired')
      }
      if (res.status === 404) return null
      if (!res.ok) throw new Error('barcode lookup failed')
      const product = (await res.json()) as CatalogProduct
      upsertCatalog([product])
      return product
    } finally {
      lookups.delete(key)
    }
  })()
  lookups.set(key, request)
  return request
}

export interface UseCatalog {
  products: CatalogProduct[]
  loading: boolean
  error: boolean
  /** Exact barcode match. O(1), no network. */
  findByBarcode: (code: string) => CatalogProduct | undefined
  /** Substring match on name, category or barcode. */
  search: (query: string) => CatalogProduct[]
  refresh: () => Promise<CatalogProduct[]>
}

export function useCatalog(): UseCatalog {
  const [, forceRender] = useState(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    const listener = () => {
      if (mounted.current) forceRender((n) => n + 1)
    }
    listeners.add(listener)
    void load(false)
    revalidateIfStale()
    const onVisible = () => {
      if (document.visibilityState === 'visible') revalidateIfStale()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      mounted.current = false
      listeners.delete(listener)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const products = cache ?? EMPTY
  // Size is part of the key: rows looked up before the catalogue arrived
  // still have to resolve locally.
  const earlyCount = early.size

  const barcodeIndex = useMemo(() => {
    const map = new Map<string, CatalogProduct>()
    const index = (p: CatalogProduct) => {
      for (const code of p.barcodes) {
        const trimmed = code.trim()
        if (trimmed) map.set(trimmed, p)
      }
    }
    products.forEach(index)
    early.forEach(index)
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, earlyCount])

  const findByBarcode = useCallback(
    (code: string) => barcodeIndex.get(code.trim()),
    [barcodeIndex]
  )

  const search = useCallback(
    (query: string) => {
      const q = query.trim().toLowerCase()
      if (!q) return products
      return products.filter(
        (p) =>
          p.emri.toLowerCase().includes(q) ||
          p.kategoria.toLowerCase().includes(q) ||
          p.barcodes.some((b) => b.includes(q))
      )
    },
    [products]
  )

  return {
    products,
    loading: cache === null && !lastError,
    error: lastError && cache === null,
    findByBarcode,
    search,
    refresh: refreshCatalog,
  }
}
