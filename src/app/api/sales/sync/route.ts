import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { ApiFailure, badRequest, handleApiError } from '@/lib/api'
import { tracksStock, weightForAmount } from '@/lib/validation'
import { applyConsumptionLocked, priceConsumption, takeAndLock, takeUpTo } from '@/lib/pricing'
import { stripProfitFromSale } from '@/lib/sale-visibility'
import { claimUid, isUid, recordedSale } from '@/lib/sale-uid'
import { scheduleSnapshot } from '@/lib/backups/snapshot'

/**
 * Records one sale a device made offline (see lib/offline/queue).
 *
 * The goods are gone and the money is in the till, so unlike POST /api/sales
 * this never refuses for stock or price:
 *   - time and prices are the device's; cost and profit are worked out here;
 *   - missing stock stops at 0 and the shortage is kept on the line;
 *   - a price that differs from the server's is kept on the line too.
 * Both land in "Për kontroll" (Inventari). Sending the same sale again returns
 * the one already saved.
 */

/** A device clock further off than this is corrected by the difference. */
const CLOCK_TOLERANCE_MS = 2 * 60_000
/** Unit prices closer than this are the same price. */
const PRICE_TOLERANCE = 0.01
const MAX_LINES = 1000

interface OfflineLine {
  productId: number
  emri: string
  njesia: string
  /** Unit price the till charged. */
  cmimi: number
  sasia: number
  /** Amount charged, for a product sold by amount (kg). */
  shuma: number | null
}

function parseLine(raw: unknown): OfflineLine | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const productId = Number(r.productId)
  const cmimi = Number(r.cmimi)
  if (!Number.isInteger(productId) || productId <= 0) return null
  if (typeof r.cmimi !== 'number' || !Number.isFinite(cmimi) || cmimi < 0) return null

  const shuma = r.shuma == null ? null : Number(r.shuma)
  if (shuma !== null && !(Number.isFinite(shuma) && shuma > 0)) return null
  // An amount line's weight always follows from amount and price, so the
  // two can't disagree about what was charged.
  const sasia = shuma !== null ? weightForAmount(shuma, cmimi) : Number(Number(r.sasia).toFixed(3))
  if (sasia === null || !Number.isFinite(sasia) || sasia <= 0) return null

  return {
    productId,
    cmimi,
    sasia,
    shuma,
    emri: typeof r.emri === 'string' && r.emri.trim() ? r.emri.trim() : `Produkt #${productId}`,
    njesia: typeof r.njesia === 'string' && r.njesia ? r.njesia : 'copë',
  }
}

/** When the sale happened, by the server's clock; never in the future. */
function saleTime(shiturMe: unknown, derguarMe: unknown, now: Date): Date {
  const sold = new Date(String(shiturMe)).getTime()
  const sent = new Date(String(derguarMe)).getTime()
  if (!Number.isFinite(sold)) return now
  const off = Number.isFinite(sent) ? now.getTime() - sent : 0
  const at = Math.abs(off) > CLOCK_TOLERANCE_MS ? sold + off : sold
  return new Date(Math.min(at, now.getTime()))
}

/**
 * A product deleted while the device was offline comes back, under its old id
 * and with no stock, so the sale can be recorded. Its cost is unknown: the
 * price charged stands in for it, which makes the profit 0 instead of wrong.
 */
async function recreateProduct(tx: Prisma.TransactionClient, line: OfflineLine) {
  const [seq] = await tx.$queryRaw<{ last: number }[]>`SELECT last_value::int AS last FROM "Product_id_seq"`
  // Ids above the sequence exist only right after restoring an older backup.
  if (line.productId > seq.last + 10_000) {
    throw new ApiFailure(`Produkti nuk u gjet: ${line.emri}`, 404, 'NOT_FOUND')
  }
  await tx.$executeRaw`
    INSERT INTO "Product" (id, emri, kategoria, njesia, sasia, "stokuMinimal", "cmimiBlerjes", "cmimiShitjes")
    VALUES (${line.productId}, ${line.emri}, 'Produkt i fshirë', ${line.njesia}, 0, 0,
            ${line.cmimi}::double precision, ${line.cmimi}::double precision)
    ON CONFLICT (id) DO NOTHING`
  if (line.productId > seq.last) {
    await tx.$executeRaw`SELECT setval('"Product_id_seq"', ${line.productId}::bigint)`
  }
}

export async function POST(req: NextRequest) {
  const { role, userId, error } = await requireRole(['admin', 'cashier'])
  if (error) return error

  try {
    const body = await req.json().catch(() => null)
    if (!body || !isUid(body.uid)) return badRequest('ID e shitjes e pavlefshme')
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > MAX_LINES) {
      return badRequest('Nuk ka produkte në shitje')
    }
    const uid: string = body.uid
    const lines: OfflineLine[] = []
    for (const raw of body.items) {
      const line = parseLine(raw)
      if (!line) return badRequest('Rresht i pavlefshëm në shitje')
      lines.push(line)
    }

    const now = new Date()

    const sale = await prisma.$transaction(
      async (tx) => {
        if (!(await claimUid(tx, uid))) return null

        // The seller is whoever made the sale, not whoever is logged in now.
        const sellerId = typeof body.userId === 'string' && body.userId ? body.userId : userId
        const seller = sellerId ? await tx.userRole.findUnique({ where: { userId: sellerId } }) : null
        const sellerEmail =
          seller?.email || (typeof body.userEmail === 'string' && body.userEmail ? body.userEmail : null)

        let totali = 0
        let fitimi = 0
        const itemData: Omit<Prisma.SaleItemCreateManyInput, 'saleId'>[] = []

        for (const line of lines) {
          let product = await tx.product.findUnique({ where: { id: line.productId } })
          const deleted = !product
          if (!product) {
            await recreateProduct(tx, line)
            product = await tx.product.findUniqueOrThrow({ where: { id: line.productId } })
          }

          const tracked = tracksStock(product.njesia)
          const taken = tracked
            ? await takeUpTo(tx, product.id, line.sasia)
            : await takeAndLock(tx, product.id, line.sasia, false)
          if (!taken) throw new ApiFailure(`Produkti nuk u gjet: ${line.emri}`, 404, 'NOT_FOUND')

          // Today's cost rules, on the row as it stands under the lock.
          const pricing = priceConsumption(taken, line.sasia)
          await applyConsumptionLocked(tx, taken, line.sasia)

          const lineTotali = line.shuma ?? line.cmimi * line.sasia
          const lineFitimi = lineTotali - pricing.cmimiBlerjes * line.sasia
          totali += lineTotali
          fitimi += deleted ? 0 : lineFitimi

          itemData.push({
            productId: product.id,
            emriProduktit: product.emri,
            sasia: line.sasia,
            cmimiBlerjes: pricing.cmimiBlerjes,
            // As online: an amount line stores amount ÷ weight.
            cmimiShitjes: line.shuma !== null ? line.shuma / line.sasia : line.cmimi,
            fitimi: deleted ? 0 : lineFitimi,
            sasiaFaturuar: taken.ngaFaturuar,
            // A deleted product had nothing in stock, kg or not.
            sasiaMungon: deleted ? line.sasia : taken.mungon ?? 0,
            // Unit prices are compared, not amounts, so the rounding of a kg
            // weight never counts as a different price.
            cmimiServer:
              !deleted && Math.abs(pricing.cmimiShitjes - line.cmimi) > PRICE_TOLERANCE
                ? pricing.cmimiShitjes
                : null,
          })
        }

        const header = await tx.sale.create({
          data: {
            totali,
            fitimi,
            createdAt: saleTime(body.shiturMe, body.derguarMe, now),
            sinkronizuarMe: now,
            userId: sellerId,
            userEmail: sellerEmail,
          },
        })
        await tx.saleItem.createMany({ data: itemData.map((i) => ({ ...i, saleId: header.id })) })
        await tx.saleUid.update({ where: { uid }, data: { saleId: header.id } })
        return header
      },
      { maxWait: 5_000, timeout: 10_000 }
    )

    // One backup when the device has sent everything, not one per sale.
    if (body.vazhdon !== true) scheduleSnapshot()

    const saved = await recordedSale(prisma, uid)
    if (!saved) return NextResponse.json({ fshire: true })
    return NextResponse.json(stripProfitFromSale(saved, role), { status: sale ? 201 : 200 })
  } catch (error) {
    return handleApiError(error, 'Sales sync POST')
  }
}
