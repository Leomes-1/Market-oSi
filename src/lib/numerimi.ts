/**
 * Numërimi — inventory count on the Inventari page (admin only). Tables
 * "InventoryCount" and "InventoryCountLine", migration 10_numerimi.
 *
 * A count is open until finished; there is at most one open count (a partial
 * unique index), and it can be continued from any device. Each counted
 * product is one line: the app's stock at the moment it was counted and the
 * number counted on the shelf. Finishing never touches stock — the
 * differences are fixed by hand afterwards. kg products have no stock count,
 * so they are not counted.
 *
 * Shared by the API routes and the page.
 */

export interface CountLine {
  id: number
  /** null once the product was deleted. */
  productId: number | null
  emriProduktit: string
  kategoria: string
  njesia: string
  /** Stock in the app when it was counted. */
  sasiaApp: number
  sasiaNumeruar: number
  /** sasiaNumeruar − sasiaApp; 0 = "Në rregull". */
  diferenca: number
  cmimiBlerjes: number
  /** diferenca × cmimiBlerjes. */
  vleraDiferences: number
  numeruarMe: string
  userEmail: string
}

export interface CountDetail {
  id: number
  filluarMe: string
  /** null while the count is open. */
  perfunduarMe: string | null
  userEmail: string
  /** Products there were to count when it was finished; null while open. */
  produkteGjithsej: number | null
  lines: CountLine[]
}

export interface CountSummary {
  id: number
  filluarMe: string
  perfunduarMe: string | null
  userEmail: string
  produkteGjithsej: number | null
  numeruar: number
  /** Lines whose counted number differs from the app. */
  meDiferenca: number
  /** Sum of the differences' value at purchase price (negative = missing). */
  vleraDiferencave: number
}

/** Quantities have at most 3 decimals; closer than this is the same number. */
const EPS = 1e-6

export function roundQty(n: number): number {
  return Number(n.toFixed(3))
}

export function hasDifference(line: Pick<CountLine, 'diferenca'>): boolean {
  return Math.abs(line.diferenca) > EPS
}

/** A stored line as the page receives it, with the difference and its value worked out. */
export function toCountLine(row: {
  id: number
  productId: number | null
  emriProduktit: string
  kategoria: string
  njesia: string
  sasiaApp: number
  sasiaNumeruar: number
  cmimiBlerjes: number
  numeruarMe: Date
  userEmail: string
}): CountLine {
  const diferenca = roundQty(row.sasiaNumeruar - row.sasiaApp)
  return {
    id: row.id,
    productId: row.productId,
    emriProduktit: row.emriProduktit,
    kategoria: row.kategoria,
    njesia: row.njesia,
    sasiaApp: row.sasiaApp,
    sasiaNumeruar: row.sasiaNumeruar,
    diferenca,
    cmimiBlerjes: row.cmimiBlerjes,
    vleraDiferences: Math.round(diferenca * row.cmimiBlerjes * 100) / 100,
    numeruarMe: row.numeruarMe.toISOString(),
    userEmail: row.userEmail,
  }
}

export function summarize(
  count: Omit<CountDetail, 'lines'>,
  lines: CountLine[]
): CountSummary {
  const diffs = lines.filter(hasDifference)
  return {
    id: count.id,
    filluarMe: count.filluarMe,
    perfunduarMe: count.perfunduarMe,
    userEmail: count.userEmail,
    produkteGjithsej: count.produkteGjithsej,
    numeruar: lines.length,
    meDiferenca: diffs.length,
    vleraDiferencave: Math.round(diffs.reduce((s, l) => s + l.vleraDiferences, 0) * 100) / 100,
  }
}
