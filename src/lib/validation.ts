/**
 * Server-side validation for anything that moves stock or money.
 *
 * Quantity rules follow how the shop actually sells:
 *   - weighted units (kg, gram, litër) may be fractional, up to 3 decimals,
 *     which is what the POS sends (it steps by 0.250 and rounds with toFixed(3));
 *   - every other unit (copë, kuti, paketë, …) must be a whole number.
 * Both must be finite and strictly greater than zero.
 */

export const WEIGHTED_UNITS = ['kg', 'gram', 'litër', 'liter'] as const

export function isWeightedUnit(njesia: string | null | undefined): boolean {
  if (!njesia) return false
  return (WEIGHTED_UNITS as readonly string[]).includes(njesia)
}

/**
 * Units sold loose by the amount, whose stock the shop does not count.
 *
 * Sales, supplies and personal use never check or change `sasia` for these,
 * the stock column shows "—", and they are left out of every low-stock and
 * reorder list. At the till the cashier types the price, not the weight — see
 * `weightForAmount`. Only "kg" for now; add a unit here to opt it in.
 */
export const UNTRACKED_STOCK_UNITS = ['kg'] as const

export function tracksStock(njesia: string | null | undefined): boolean {
  if (!njesia) return true
  return !(UNTRACKED_STOCK_UNITS as readonly string[]).includes(njesia)
}

/**
 * Weight for an amount of money at a price per unit, rounded to 3 decimals —
 * what the till records for an untracked line. Null when no positive weight
 * results (zero price, or an amount too small to reach 0.001).
 */
export function weightForAmount(shuma: number, cmimi: number): number | null {
  if (!Number.isFinite(shuma) || !Number.isFinite(cmimi) || shuma <= 0 || cmimi <= 0) {
    return null
  }
  const sasia = Number((shuma / cmimi).toFixed(3))
  return sasia > 0 ? sasia : null
}

/** Max decimal places accepted for a weighted quantity. */
const WEIGHTED_DECIMALS = 3

export type Validated<T> = { ok: true; value: T } | { ok: false; error: string }

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Coerces unknown input to a finite number, rejecting NaN, Infinity and '' . */
export function toFiniteNumber(value: unknown): number | null {
  if (isFiniteNumber(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

export function validateQuantity(
  raw: unknown,
  njesia: string | null | undefined,
  label: string
): Validated<number> {
  const sasia = toFiniteNumber(raw)

  if (sasia === null) {
    return { ok: false, error: `Sasia e pavlefshme për: ${label}` }
  }
  if (sasia <= 0) {
    return { ok: false, error: `Sasia duhet të jetë pozitive për: ${label}` }
  }

  if (isWeightedUnit(njesia)) {
    const rounded = Number(sasia.toFixed(WEIGHTED_DECIMALS))
    if (Math.abs(rounded - sasia) > Number.EPSILON) {
      return {
        ok: false,
        error: `Sasia për ${label} lejon maksimumi ${WEIGHTED_DECIMALS} shifra pas presjes`,
      }
    }
    return { ok: true, value: rounded }
  }

  if (!Number.isInteger(sasia)) {
    return {
      ok: false,
      error: `Sasia për ${label} duhet të jetë numër i plotë (njësia: ${njesia || 'copë'})`,
    }
  }

  return { ok: true, value: sasia }
}

export function validatePrice(raw: unknown, label: string): Validated<number> {
  const price = toFiniteNumber(raw)

  if (price === null) {
    return { ok: false, error: `Çmimi i pavlefshëm për: ${label}` }
  }
  if (price < 0) {
    return { ok: false, error: `Çmimi nuk mund të jetë negativ për: ${label}` }
  }
  return { ok: true, value: price }
}

/** Largest box/pack size accepted — catches a barcode typed into the field. */
export const MAX_BOX_SIZE = 10_000

/** Whether a product of this unit can have a box size (counted units only). */
export function hasBoxSize(njesia: string | null | undefined): boolean {
  return !isWeightedUnit(njesia)
}

/**
 * Product.sasiaPakete ("Copë në kuti/pako"): empty/null clears it; otherwise a
 * whole number from 1 to MAX_BOX_SIZE. Weighed units never have one, so it is
 * cleared for them whatever was sent.
 */
export function validateBoxSize(raw: unknown, njesia: string | null | undefined): Validated<number | null> {
  if (!hasBoxSize(njesia)) return { ok: true, value: null }
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, value: null }
  }
  const n = toFiniteNumber(raw)
  if (n === null || !Number.isInteger(n) || n <= 0) {
    return { ok: false, error: 'Copë në kuti/pako duhet të jetë numër i plotë mbi 0' }
  }
  if (n > MAX_BOX_SIZE) return { ok: false, error: 'Copë në kuti/pako është shumë e madhe' }
  return { ok: true, value: n }
}

/**
 * Collapses repeated productIds into one line, summing their quantities, so a
 * cart holding the same product twice is checked against stock once rather
 * than each line passing independently.
 */
export function mergeByProductId<T extends { productId: number; sasia: number }>(
  items: T[]
): T[] {
  const merged = new Map<number, T>()
  for (const item of items) {
    const existing = merged.get(item.productId)
    if (existing) {
      existing.sasia = Number((existing.sasia + item.sasia).toFixed(3))
    } else {
      merged.set(item.productId, { ...item })
    }
  }
  return Array.from(merged.values())
}
