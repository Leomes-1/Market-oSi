import type { Prisma } from '@prisma/client'
import { ApiFailure } from './api'
import { tracksStock, validatePrice, validateQuantity } from './validation'
import { lockProduct, planPriceUpdate, PRICED_PRODUCT_SELECT, type PricedProduct } from './pricing'

/**
 * Supply lines, shared by "Shto Furnizim" (POST /api/supplies) and editing a
 * supply (PUT /api/supplies/[id] with items), so both validate lines and
 * apply "Përditëso" prices with exactly the same code.
 */

type Tx = Prisma.TransactionClient

export const SUPPLY_INCLUDE = {
  furnitor: { select: { id: true, emri: true } },
  items: {
    include: { product: { select: { id: true, emri: true, njesia: true } } },
  },
} as const

/** A line as it arrives in the request body, not yet checked against the product. */
export interface RawSupplyLine {
  productId: number
  sasia: number
  cmimiBlerjes: number
  cmimiShitjes: number | null
  updatePrice: boolean
}

/** A checked line, ready to store as a SupplyItem. */
export interface SupplyLineData {
  productId: number
  emriProduktit: string
  sasia: number
  njesia: string
  cmimiBlerjes: number
  cmimiShitjes: number | null
  totali: number
  updatePrice: boolean
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/** Reads `items` off a request body. Product, quantity and prices are checked later, per product. */
export function parseSupplyItems(items: unknown): Parsed<RawSupplyLine[]> {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: 'Nuk ka produkte në furnizim' }
  }
  const lines: RawSupplyLine[] = []
  for (const item of items) {
    const productId = Number(item?.productId)
    if (!Number.isInteger(productId) || productId <= 0) {
      return { ok: false, error: 'Produkti është i pavlefshëm' }
    }
    lines.push({
      productId,
      sasia: Number(item?.sasia),
      cmimiBlerjes: Number(item?.cmimiBlerjes),
      cmimiShitjes:
        item?.cmimiShitjes === undefined || item?.cmimiShitjes === null || item?.cmimiShitjes === ''
          ? null
          : Number(item.cmimiShitjes),
      updatePrice: item?.updatePrice === true,
    })
  }
  return { ok: true, value: lines }
}

/** The delivery date from the body; null when none was sent. */
export function parseSupplyDate(data: unknown): Parsed<Date | null> {
  if (!data) return { ok: true, value: null }
  const parsed = new Date(data as string)
  if (Number.isNaN(parsed.getTime())) return { ok: false, error: 'Data e furnizimit është e pavlefshme' }
  return { ok: true, value: parsed }
}

/** Checks every line against its product (inside the transaction) and totals them. */
export async function resolveSupplyLines(
  tx: Tx,
  raw: RawSupplyLine[]
): Promise<{ lines: SupplyLineData[]; totali: number }> {
  const products = await tx.product.findMany({
    where: { id: { in: raw.map((l) => l.productId) } },
  })
  const byId = new Map(products.map((p) => [p.id, p]))

  let totali = 0
  const lines: SupplyLineData[] = []

  for (const line of raw) {
    const product = byId.get(line.productId)
    if (!product) {
      throw new ApiFailure(`Produkti nuk u gjet (id ${line.productId})`, 404, 'NOT_FOUND')
    }

    const qty = validateQuantity(line.sasia, product.njesia, product.emri)
    if (!qty.ok) throw new ApiFailure(qty.error, 400, 'VALIDATION')

    const price = validatePrice(line.cmimiBlerjes, product.emri)
    if (!price.ok) throw new ApiFailure(price.error, 400, 'VALIDATION')

    let salePrice: number | null = null
    if (line.cmimiShitjes !== null) {
      const sale = validatePrice(line.cmimiShitjes, product.emri)
      if (!sale.ok) throw new ApiFailure(sale.error, 400, 'VALIDATION')
      salePrice = sale.value
    }

    const lineTotal = qty.value * price.value
    totali += lineTotal

    lines.push({
      productId: product.id,
      emriProduktit: product.emri,
      sasia: qty.value,
      njesia: product.njesia,
      cmimiBlerjes: price.value,
      cmimiShitjes: salePrice,
      totali: lineTotal,
      updatePrice: line.updatePrice,
    })
  }

  return { lines, totali }
}

/** The SupplyItem columns of a line (without the request-only `updatePrice`). */
export function supplyItemData({ updatePrice: _skip, ...rest }: SupplyLineData) {
  return rest
}

/**
 * The price columns "Përditëso" writes for one line: the pending-price rule
 * of lib/pricing, planned against `stockBefore` — the units on the shelf that
 * did NOT come with this delivery. Empty when "Përditëso" is off.
 */
export function deliveryPriceData(
  before: PricedProduct,
  item: SupplyLineData,
  stockBefore: number
): Prisma.ProductUpdateInput {
  if (!item.updatePrice) return {}
  return planPriceUpdate(
    { ...before, sasia: stockBefore },
    {
      cmimiBlerjes: item.cmimiBlerjes,
      ...(item.cmimiShitjes !== null ? { cmimiShitjes: item.cmimiShitjes } : {}),
    },
    tracksStock(item.njesia)
  )
}

/**
 * A new delivery's line lands: stock (and invoiced stock for "Me TVSH") goes
 * up and "Përditëso" prices are applied, in one UPDATE.
 *
 * Prices are planned against the stock as it stands BEFORE this delivery
 * lands, so existing units are what decides whether the new prices apply now
 * or wait their turn. Untracked (kg) products record the delivery but keep no
 * stock count, so a "Me TVSH" kg line only shows up in the invoiced purchases.
 */
export async function receiveSupplyLine(tx: Tx, item: SupplyLineData, meTvsh: boolean) {
  const before = await tx.product.findUniqueOrThrow({
    where: { id: item.productId },
    select: PRICED_PRODUCT_SELECT,
  })
  const tracked = tracksStock(item.njesia)
  const priceData = deliveryPriceData(before, item, before.sasia)

  if (!tracked && Object.keys(priceData).length === 0) return

  await tx.product.update({
    where: { id: item.productId },
    data: {
      ...(tracked ? { sasia: { increment: item.sasia } } : {}),
      ...(tracked && meTvsh ? { sasiaFaturuar: { increment: item.sasia } } : {}),
      ...priceData,
    },
  })
}

// ── Editing a supply ───────────────────────────────────────────────────────

/** Floating-point slack for the edit guards; quantities have at most 3 decimals. */
const EPS = 1e-9

function fmtQty(n: number): string {
  return String(Number(n.toFixed(3)))
}

/** Quantity per product, summing any product that appears on more than one line. */
function qtyByProduct(lines: Array<{ productId: number; sasia: number }>): Map<number, number> {
  const m = new Map<number, number>()
  for (const l of lines) m.set(l.productId, (m.get(l.productId) ?? 0) + l.sasia)
  return m
}

/**
 * Applies the stock side of an edited supply: for each tracked product, the
 * difference between what the supply brought before and what it brings now,
 * split into invoiced and non-invoiced units by the old and new "Me TVSH".
 *
 * One conditional UPDATE per product does the guard and the write together
 * (so it stays atomic under concurrent sales), keeping both pools — invoiced
 * `sasiaFaturuar` and non-invoiced `sasia - sasiaFaturuar` — at zero or
 * above. When a pool would go negative, those units were already sold: the
 * edit is refused with the product named. The CHECK constraints stay the
 * backstop; the writes clamp so they hold exactly.
 */
export async function applySupplyEditStock(
  tx: Tx,
  before: { meTvsh: boolean; lines: Array<{ productId: number; sasia: number; njesia: string; emriProduktit: string }> },
  after: { meTvsh: boolean; lines: SupplyLineData[] }
) {
  const oldQty = qtyByProduct(before.lines.filter((l) => tracksStock(l.njesia)))
  const newQty = qtyByProduct(after.lines.filter((l) => tracksStock(l.njesia)))
  const names = new Map<number, string>()
  for (const l of before.lines) names.set(l.productId, l.emriProduktit)
  for (const l of after.lines) names.set(l.productId, l.emriProduktit)

  const ids = Array.from(new Set([...Array.from(oldQty.keys()), ...Array.from(newQty.keys())])).sort((a, b) => a - b)
  for (const productId of ids) {
    const o = oldQty.get(productId) ?? 0
    const n = newQty.get(productId) ?? 0
    const dQty = n - o
    const dInv = (after.meTvsh ? n : 0) - (before.meTvsh ? o : 0)
    if (Math.abs(dQty) < EPS && Math.abs(dInv) < EPS) continue

    const updated = await tx.$executeRaw`
      UPDATE "Product"
         SET sasia = GREATEST(0, sasia + ${dQty}::double precision),
             "sasiaFaturuar" = LEAST(
               GREATEST(0, sasia + ${dQty}::double precision),
               GREATEST(0, "sasiaFaturuar" + ${dInv}::double precision)
             ),
             "updatedAt" = (${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC')
       WHERE id = ${productId}
         AND "sasiaFaturuar" + ${dInv}::double precision >= ${-EPS}::double precision
         AND (sasia - "sasiaFaturuar") + ${dQty - dInv}::double precision >= ${-EPS}::double precision
    `
    if (updated === 1) continue

    const name = names.get(productId) ?? `id ${productId}`
    const current = await tx.product.findUnique({
      where: { id: productId },
      select: { sasia: true, sasiaFaturuar: true },
    })
    if (!current) throw new ApiFailure(`Produkti nuk u gjet (id ${productId})`, 404, 'NOT_FOUND')
    const inv = current.sasiaFaturuar
    const free = current.sasia - current.sasiaFaturuar
    if (inv + dInv < -EPS) {
      throw new ApiFailure(
        `Nuk mund të ruhet: nga "${name}" kanë mbetur vetëm ${fmtQty(inv)} njësi me faturë, ` +
          `ndërsa ndryshimi heq ${fmtQty(-dInv)} prej tyre — pjesa tjetër është shitur.`,
        409,
        'INSUFFICIENT_STOCK'
      )
    }
    // Non-invoiced units this edit takes away (or moves into invoiced stock).
    const need = -(dQty - dInv)
    throw new ApiFailure(
      inv <= EPS
        ? `Nuk mund të ruhet: stoku i "${name}" është ${fmtQty(current.sasia)}, ndërsa ndryshimi ` +
            `kërkon ${fmtQty(need)} njësi — pjesa tjetër është shitur.`
        : `Nuk mund të ruhet: "${name}" ka vetëm ${fmtQty(free)} njësi pa faturë në stok, ` +
            `ndërsa ndryshimi kërkon ${fmtQty(need)} prej tyre — pjesa tjetër është shitur.`,
      409,
      'INSUFFICIENT_STOCK'
    )
  }
}

/**
 * "Përditëso" prices on an edited supply, after its stock change landed.
 * The units this supply brings are the delivery; everything else on the
 * shelf is "the stock before it", so the pending-price rule is planned
 * against `sasia - (this supply's units)` — exactly what a new supply of the
 * same lines would have seen.
 */
export async function applySupplyEditPrices(tx: Tx, lines: SupplyLineData[]) {
  const newQty = qtyByProduct(lines.filter((l) => tracksStock(l.njesia)))
  for (const item of lines) {
    if (!item.updatePrice) continue
    await lockProduct(tx, item.productId)
    const now = await tx.product.findUniqueOrThrow({
      where: { id: item.productId },
      select: PRICED_PRODUCT_SELECT,
    })
    const stockBefore = Math.max(0, now.sasia - (newQty.get(item.productId) ?? 0))
    const priceData = deliveryPriceData(now, item, stockBefore)
    if (Object.keys(priceData).length > 0) {
      await tx.product.update({ where: { id: item.productId }, data: priceData })
    }
  }
}
