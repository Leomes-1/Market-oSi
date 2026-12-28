'use client'

import { useSyncExternalStore } from 'react'
import { patchCatalog, revalidateIfStale, setWaitingSales, type CatalogPatch } from '@/lib/catalog'
import { allSales, putSale, removeSale, updateSale, type OfflineSale } from './db'
import { checkConnection, fetchWithin, isOffline, markOffline, subscribeConnection } from './connection'

/**
 * Sales on their way to the server.
 *
 * Every sale is written to the device first and removed only when the server
 * has confirmed it. Each has a unique id the server refuses to record twice,
 * so when in doubt — no answer, a crash, two tabs — it is safe to send again.
 */

/** How long the till waits for the server before keeping the sale here. */
const SALE_TIMEOUT_MS = 5_000
const SYNC_TIMEOUT_MS = 15_000
/** Longer than SALE_TIMEOUT_MS: only reached when the tab died mid-sale. */
const LEASE_MS = 15_000
const RETRY_EVERY_MS = 20_000

export interface QueueState {
  /** Waiting to be sent, oldest first. */
  waiting: OfflineSale[]
  /** Refused by the server; kept with the reason. */
  failed: OfflineSale[]
  syncing: boolean
  /** The login expired: log in, then they are sent. */
  needsLogin: boolean
}

const EMPTY: QueueState = { waiting: [], failed: [], syncing: false, needsLogin: false }
let state: QueueState = EMPTY
const listeners = new Set<() => void>()
let channel: BroadcastChannel | null = null
let started = false

function set(patch: Partial<QueueState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export function useQueue(): QueueState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => {
        listeners.delete(l)
      }
    },
    () => state,
    () => EMPTY
  )
}

/** The page got a 401: keep it open and ask for a login instead of leaving. */
export function markNeedsLogin() {
  if (!state.needsLogin) set({ needsLogin: true })
}

/** Reads the device again; a sale another request is sending right now isn't "waiting". */
async function reload() {
  try {
    const now = Date.now()
    const sales = (await allSales()).filter((s) => s.leaseUntil <= now)
    setWaitingSales(sales)
    set({ waiting: sales.filter((s) => !s.deshtoi), failed: sales.filter((s) => s.deshtoi) })
  } catch {
    // Storage unavailable: nothing can be waiting in it either.
  }
}

/** Sales still on this device, read fresh from storage (for "Dil"). */
export async function countOnDevice(): Promise<number> {
  try {
    return (await allSales()).length
  } catch {
    return 0
  }
}

async function changed(rows: CatalogPatch[] = []) {
  await reload()
  if (rows.length) patchCatalog(rows)
  channel?.postMessage({ rows })
}

/** A sale as the server answers it, reduced to what the callers read. */
export interface ServerSale {
  id: number
  totali: number
  createdAt: string
  items: Array<{
    emriProduktit: string
    sasia: number
    cmimiShitjes: number
    product: (CatalogPatch & { njesia: string }) | null
  }>
}

function soldRows(sale: Partial<ServerSale> | null): CatalogPatch[] {
  return (sale?.items ?? []).flatMap(({ product: p }) =>
    p
      ? [{
          id: p.id,
          sasia: p.sasia,
          cmimiShitjes: p.cmimiShitjes,
          cmimiShitjesRi: p.cmimiShitjesRi,
          sasiaVjeter: p.sasiaVjeter,
          cmimiBlerjes: p.cmimiBlerjes,
          cmimiBlerjesRi: p.cmimiBlerjesRi,
        }]
      : []
  )
}

export type SaleOutcome =
  /** Recorded by the server. */
  | { kind: 'online'; sale: ServerSale }
  /** Safe on this device, to be sent later. */
  | { kind: 'saved' }
  /** Not recorded anywhere; the cart must stay. */
  | { kind: 'refused'; message: string }

/**
 * Completes a sale: on the device first, then the server. Only 'online' and
 * 'saved' mean the cart may be cleared.
 */
export async function submitSale(
  sale: Omit<OfflineSale, 'v' | 'leaseUntil' | 'gabim' | 'deshtoi'>
): Promise<SaleOutcome> {
  const tryNow = !isOffline()
  let stored = false
  try {
    await putSale({ ...sale, v: 1, leaseUntil: tryNow ? Date.now() + LEASE_MS : 0, gabim: null, deshtoi: false })
    stored = true
  } catch (e) {
    console.error('Offline sale storage:', e)
  }

  const keep = async (): Promise<SaleOutcome> => {
    if (!stored) {
      return { kind: 'refused', message: 'Shitja nuk u ruajt: nuk ka lidhje dhe pajisja nuk lejon ruajtje' }
    }
    // Already safe if this write fails: the lease just runs out by itself.
    await updateSale(sale.uid, { leaseUntil: 0 }).catch(() => {})
    await changed()
    return { kind: 'saved' }
  }

  if (!tryNow) return keep()

  let res: Response
  let body: (Partial<ServerSale> & { error?: string; fshire?: boolean }) | null
  try {
    res = await fetchWithin(SALE_TIMEOUT_MS, '/api/sales', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: sale.uid,
        // Amount lines send the amount; the server works out the weight.
        items: sale.items.map((i) =>
          i.shuma === null ? { productId: i.productId, sasia: i.sasia } : { productId: i.productId, shuma: i.shuma }
        ),
      }),
    })
    body = await res.json()
  } catch {
    // No answer, or it was cut off. It may have been recorded; sending the
    // same id again finds out.
    markOffline()
    return keep()
  }

  if (res.ok) {
    if (stored) await removeSale(sale.uid).catch(() => {})
    await changed(soldRows(body))
    return { kind: 'online', sale: body as ServerSale }
  }
  if (res.status === 401) {
    set({ needsLogin: true })
    return keep()
  }
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    const outcome = await keep()
    return outcome.kind === 'saved' ? outcome : { kind: 'refused', message: body?.error || 'Gabim në server' }
  }
  // A real refusal (stock, validation): nothing was sold, the cart stays.
  if (stored) await removeSale(sale.uid).catch(() => {})
  await changed()
  return { kind: 'refused', message: body?.error || 'Gabim gjatë shitjes' }
}

/** Sends one stored sale. 'stop' = no point trying the next one now. */
async function sendOne(sale: OfflineSale, more: boolean): Promise<'ok' | 'next' | 'stop' | 'busy'> {
  let res: Response
  let body: (Partial<ServerSale> & { error?: string }) | null
  try {
    res = await fetchWithin(SYNC_TIMEOUT_MS, '/api/sales/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: sale.uid,
        shiturMe: sale.shiturMe,
        derguarMe: new Date().toISOString(),
        userId: sale.userId,
        userEmail: sale.userEmail,
        items: sale.items,
        vazhdon: more,
      }),
    })
    body = await res.json()
  } catch {
    markOffline()
    return 'stop'
  }

  if (res.ok) {
    await removeSale(sale.uid)
    set({ needsLogin: false })
    await changed(soldRows(body))
    return 'ok'
  }
  if (res.status === 401) {
    set({ needsLogin: true })
    return 'stop'
  }
  const reason = body?.error || `Gabim (${res.status})`
  if (res.status === 403) {
    await updateSale(sale.uid, { gabim: 'Ky përdorues nuk mund të regjistrojë shitje. Hyr si arkëtar ose admin.' })
    return 'stop'
  }
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    await updateSale(sale.uid, { gabim: reason })
    return 'busy'
  }
  await updateSale(sale.uid, { gabim: reason, deshtoi: true })
  return 'next'
}

async function sendAll(includeFailed: boolean) {
  set({ syncing: true })
  try {
    const now = Date.now()
    const due = (await allSales()).filter((s) => s.leaseUntil <= now && (includeFailed || !s.deshtoi))
    let busy = 0
    for (let i = 0; i < due.length; i++) {
      const result = await sendOne(due[i], i < due.length - 1)
      if (result === 'stop') break
      // One sale the server chokes on must not hold back the rest; two in a
      // row is the server's problem, not the sale's.
      busy = result === 'busy' ? busy + 1 : 0
      if (busy >= 2) break
    }
  } finally {
    set({ syncing: false })
    await changed()
  }
}

/**
 * Sends what is waiting, oldest first. One tab at a time where the browser has
 * locks; where it doesn't, the server's unique id still keeps every sale single.
 */
export async function syncNow({ manual = false } = {}): Promise<void> {
  if (state.syncing) return
  if (isOffline() && !(await checkConnection())) return
  if (!navigator.locks) return sendAll(manual)
  await navigator.locks.request('market-os-sync', { ifAvailable: true }, async (lock) => {
    if (lock) await sendAll(manual)
  })
}

/** Starts the queue; called from the layout once somebody is signed in. */
export function startQueue() {
  if (started) return
  started = true

  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel('market-os-offline')
    channel.onmessage = (e: MessageEvent<{ rows?: CatalogPatch[] }>) => {
      void reload().then(() => {
        if (e.data?.rows?.length) patchCatalog(e.data.rows)
      })
    }
  }
  // Ask the browser not to evict the waiting sales when the disk fills up.
  void navigator.storage?.persist?.().catch(() => false)

  subscribeConnection(() => {
    // Send first, so the refreshed list already counts these sales.
    if (!isOffline()) void syncNow().then(revalidateIfStale)
  })
  setInterval(() => {
    void reload().then(() => {
      if (state.waiting.length > 0 && !state.needsLogin && !isOffline()) void syncNow()
    })
  }, RETRY_EVERY_MS)
}

/** On every page load and after a login: read the device and send. */
export async function resumeQueue() {
  set({ needsLogin: false })
  await reload()
  if (state.waiting.length + state.failed.length > 0) await syncNow({ manual: true })
}

