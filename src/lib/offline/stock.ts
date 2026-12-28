import type { CatalogProduct } from '@/lib/catalog-shape'
import { tracksStock } from '@/lib/validation'
import type { OfflineSale } from './db'

/**
 * The catalogue as this till should see it: the server's rows minus the sales
 * still waiting here, which the server doesn't know about yet. Recomputed from
 * both every time, so a refreshed list can't bring sold units back.
 *
 * A waiting price change moves along too: once the old units are sold, the
 * next sale is charged the new price, as the server would.
 */
export function withoutWaiting(rows: CatalogProduct[], waiting: OfflineSale[]): CatalogProduct[] {
  if (waiting.length === 0) return rows
  const sold = new Map<number, number>()
  for (const sale of waiting) {
    for (const line of sale.items) {
      sold.set(line.productId, (sold.get(line.productId) ?? 0) + line.sasia)
    }
  }
  return rows.map((row) => {
    const n = sold.get(row.id)
    if (!n) return row
    const next = { ...row }
    if (tracksStock(row.njesia)) next.sasia = Math.max(0, Number((row.sasia - n).toFixed(3)))
    if (row.sasiaVjeter != null) {
      const left = Number((row.sasiaVjeter - n).toFixed(3))
      if (left > 0) next.sasiaVjeter = left
      else {
        next.cmimiShitjes = row.cmimiShitjesRi ?? row.cmimiShitjes
        next.cmimiShitjesRi = null
        next.sasiaVjeter = null
        if ('cmimiBlerjes' in row) next.cmimiBlerjes = row.cmimiBlerjesRi ?? row.cmimiBlerjes
        if ('cmimiBlerjesRi' in row) next.cmimiBlerjesRi = null
      }
    }
    return next
  })
}

/** The copy kept on the device: never a cost, whoever is logged in. */
export function withoutCost(rows: CatalogProduct[]): CatalogProduct[] {
  return rows.map(({ cmimiBlerjes: _cost, cmimiBlerjesRi: _pendingCost, ...rest }) => rest)
}
