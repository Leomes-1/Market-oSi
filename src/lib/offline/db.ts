/**
 * The till's own storage (IndexedDB). Two stores:
 *
 *   sales  sales not yet confirmed by the server, keyed by their unique id
 *   kv     the product list without costs, for opening the POS offline
 *
 * A new deploy never clears this: the service worker only manages its page
 * cache, and nothing here is dropped on an upgrade. To change the shape, raise
 * VERSION and only ever ADD stores; waiting sales must survive it.
 */

const NAME = 'market-os-pos'
const VERSION = 1

export interface OfflineLine {
  productId: number
  emri: string
  njesia: string
  /** Unit price charged. */
  cmimi: number
  sasia: number
  /** Amount charged, for a product sold by amount (kg). */
  shuma: number | null
}

export interface OfflineSale {
  /** Shape version, so a later app version can still read older sales. */
  v: 1
  uid: string
  /** When it was sold (ISO, device clock). */
  shiturMe: string
  /** Who sold it: stays theirs whoever is logged in when it syncs. */
  userId: string | null
  userEmail: string | null
  totali: number
  items: OfflineLine[]
  /**
   * The online attempt is still running until this time (ms), so nothing else
   * sends it meanwhile. Past it — the tab died — the sale is simply waiting.
   */
  leaseUntil: number
  /** Why the server refused it, or why the last try didn't get through. */
  gabim: string | null
  /** The server refused it: kept, shown, and retried only on request. */
  deshtoi: boolean
}

let opening: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('sales')) db.createObjectStore('sales', { keyPath: 'uid' })
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv')
    }
    req.onsuccess = () => {
      const db = req.result
      // Let a newer version of the app in another tab upgrade.
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      db.onclose = () => {
        opening = null
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error)
  }).catch((e) => {
    opening = null
    throw e
  })
  return opening
}

/** Runs one transaction and resolves only once it is committed. */
async function run<T>(
  store: 'sales' | 'kv',
  mode: IDBTransactionMode,
  work: (s: IDBObjectStore) => IDBRequest<T> | void
): Promise<T | undefined> {
  const db = await open()
  return new Promise<T | undefined>((resolve, reject) => {
    // "strict": on disk before it reports success, so a power cut right after
    // a sale can't lose it.
    const tx = db.transaction(store, mode, { durability: 'strict' })
    const req = work(tx.objectStore(store))
    tx.oncomplete = () => resolve(req ? req.result : undefined)
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB'))
    tx.onerror = () => reject(tx.error)
  })
}

export async function putSale(sale: OfflineSale): Promise<void> {
  await run('sales', 'readwrite', (s) => s.put(sale))
}

/** Changes a stored sale; does nothing if it is gone (synced by another tab). */
export async function updateSale(uid: string, patch: Partial<OfflineSale>): Promise<void> {
  await run('sales', 'readwrite', (s) => {
    const get = s.get(uid) as IDBRequest<OfflineSale | undefined>
    get.onsuccess = () => {
      if (get.result) s.put({ ...get.result, ...patch })
    }
  })
}

export async function removeSale(uid: string): Promise<void> {
  await run('sales', 'readwrite', (s) => s.delete(uid))
}

/** Every sale on the device, oldest first. */
export async function allSales(): Promise<OfflineSale[]> {
  const rows = (await run<OfflineSale[]>('sales', 'readonly', (s) => s.getAll())) ?? []
  return rows.sort((a, b) => a.shiturMe.localeCompare(b.shiturMe) || a.uid.localeCompare(b.uid))
}

export async function getKv<T>(key: string): Promise<T | undefined> {
  return run<T>('kv', 'readonly', (s) => s.get(key) as IDBRequest<T>)
}

export async function putKv(key: string, value: unknown): Promise<void> {
  await run('kv', 'readwrite', (s) => s.put(value, key) as IDBRequest)
}

export async function deleteKv(key: string): Promise<void> {
  await run('kv', 'readwrite', (s) => s.delete(key))
}
