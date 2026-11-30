import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { ApiFailure, badRequest, handleApiError, parseId } from '@/lib/api'
import { scheduleSnapshot } from '@/lib/backups/snapshot'
import { tracksStock } from '@/lib/validation'
import { checkListQuantity } from '@/lib/shopping-list'
import { toCountLine } from '@/lib/numerimi'
import { emailOf, lockOpenCount, utcNow } from '@/lib/numerimi-server'

export const dynamic = 'force-dynamic'

/**
 * Counting one product in an open count, admin only.
 *
 *   PUT     { productId, neRregull: true }       "✓ Në rregull": counted = the app's stock now
 *           { productId, sasiaNumeruar: n }      the number counted on the shelf
 *   DELETE  ?productId=                          un-count it (back to "not counted")
 *
 * The app's stock, the name, category, unit and purchase price are read from
 * the product here, at the moment of counting — never taken from the browser.
 * Counting a product again replaces its line. Stock itself is never changed.
 */

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const { userId, error } = await requireRole(['admin'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')
    const body = await req.json().catch(() => null)
    const productId = Number(body?.productId)
    if (!Number.isInteger(productId) || productId <= 0) return badRequest('Produkt i pavlefshëm')
    const neRregull = body?.neRregull === true
    if (!neRregull && body?.sasiaNumeruar === undefined) return badRequest('Shkruaj sasinë e numëruar')

    const userEmail = await emailOf(prisma, userId)

    const line = await prisma.$transaction(async (tx) => {
      await lockOpenCount(tx, id)
      const product = await tx.product.findUnique({
        where: { id: productId },
        select: { id: true, emri: true, kategoria: true, njesia: true, sasia: true, cmimiBlerjes: true },
      })
      if (!product) throw new ApiFailure('Produkti nuk u gjet', 404, 'NOT_FOUND')
      if (!tracksStock(product.njesia)) {
        throw new ApiFailure('Produktet me kg nuk numërohen', 400, 'VALIDATION')
      }

      let counted = product.sasia
      if (!neRregull) {
        const q = checkListQuantity(body.sasiaNumeruar, product.njesia, false)
        if (!q.ok) throw new ApiFailure(`${q.error}: ${product.emri}`, 400, 'VALIDATION')
        counted = q.value
      }

      // One statement, so two devices counting the same product both land
      // on its single line (the last one wins) instead of colliding.
      const rows = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO "InventoryCountLine"
          ("countId", "productId", "emriProduktit", "kategoria", "njesia",
           "sasiaApp", "sasiaNumeruar", "cmimiBlerjes", "numeruarMe", "userEmail")
        VALUES (${id}, ${product.id}, ${product.emri}, ${product.kategoria}, ${product.njesia},
                ${product.sasia}::double precision, ${counted}::double precision,
                ${Math.max(0, product.cmimiBlerjes)}::double precision,
                (${utcNow()}::timestamptz AT TIME ZONE 'UTC'), ${userEmail})
        ON CONFLICT ("countId", "productId") DO UPDATE
          SET "emriProduktit" = EXCLUDED."emriProduktit",
              "kategoria"     = EXCLUDED."kategoria",
              "njesia"        = EXCLUDED."njesia",
              "sasiaApp"      = EXCLUDED."sasiaApp",
              "sasiaNumeruar" = EXCLUDED."sasiaNumeruar",
              "cmimiBlerjes"  = EXCLUDED."cmimiBlerjes",
              "numeruarMe"    = EXCLUDED."numeruarMe",
              "userEmail"     = EXCLUDED."userEmail"
        RETURNING id`
      await tx.$executeRaw`
        UPDATE "InventoryCount" SET "updatedAt" = (${utcNow()}::timestamptz AT TIME ZONE 'UTC') WHERE id = ${id}`
      return tx.inventoryCountLine.findUniqueOrThrow({ where: { id: rows[0].id } })
    })

    scheduleSnapshot()
    return NextResponse.json(toCountLine(line))
  } catch (error) {
    return handleApiError(error, 'Numerimi rreshta PUT')
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const { error } = await requireRole(['admin'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')
    const productId = Number(new URL(req.url).searchParams.get('productId'))
    if (!Number.isInteger(productId) || productId <= 0) return badRequest('Produkt i pavlefshëm')

    const removed = await prisma.$transaction(async (tx) => {
      await lockOpenCount(tx, id)
      const r = await tx.inventoryCountLine.deleteMany({ where: { countId: id, productId } })
      return r.count
    })

    if (removed > 0) scheduleSnapshot()
    return NextResponse.json({ removed })
  } catch (error) {
    return handleApiError(error, 'Numerimi rreshta DELETE')
  }
}
