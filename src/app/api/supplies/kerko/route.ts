import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { badRequest, handleApiError, parseId } from '@/lib/api'

export const dynamic = 'force-dynamic'

/** Invoices per page. */
const PAGE_SIZE = 30

interface Row {
  id: number
  data: Date
  furnitori: string | null
  nrFatures: string | null
  rreshtat: Array<{
    id: number
    emriProduktit: string
    sasia: number
    njesia: string
    cmimiBlerjes: number
    totali: number
  }>
}

/**
 * The supplies that contain one product (?produkt=ID), newest delivery first:
 * `{ supplies, nextCursor }`, where nextCursor is the `?cursor=` for the
 * following page, or null at the end. Read-only.
 *
 * `rreshtat` are that product's lines exactly as saved on the supply — never
 * the product's current name or price. A product entered twice has two lines.
 *
 * One query per page, driven by the index on SupplyItem.productId.
 */
export async function GET(req: NextRequest) {
  const { role, error } = await requireRole(['admin', 'staff'])
  if (error) return error

  try {
    const params = new URL(req.url).searchParams
    const productId = parseId(params.get('produkt') ?? '')
    if (productId === null) return badRequest('Produkti është i pavlefshëm')
    const rawCursor = params.get('cursor')
    const cursor = rawCursor === null ? null : parseId(rawCursor)
    if (rawCursor !== null && cursor === null) return badRequest('Faqja është e pavlefshme')

    const after = cursor
      ? Prisma.sql`AND (s.data, s."createdAt", s.id) <
          (SELECT c.data, c."createdAt", c.id FROM "Supply" c WHERE c.id = ${cursor})`
      : Prisma.empty

    const rows = await prisma.$queryRaw<Row[]>`
      SELECT s.id,
             s.data,
             s."nrFatures",
             f.emri AS furnitori,
             json_agg(json_build_object(
               'id', i.id,
               'emriProduktit', i."emriProduktit",
               'sasia', i.sasia,
               'njesia', i.njesia,
               'cmimiBlerjes', i."cmimiBlerjes",
               'totali', i.totali
             ) ORDER BY i.id) AS rreshtat
        FROM "SupplyItem" i
        JOIN "Supply" s ON s.id = i."supplyId"
        LEFT JOIN "Supplier" f ON f.id = s."furnitorId"
       WHERE i."productId" = ${productId} ${after}
       GROUP BY s.id, f.id
       ORDER BY s.data DESC, s."createdAt" DESC, s.id DESC
       LIMIT ${PAGE_SIZE + 1}
    `

    const page = rows.slice(0, PAGE_SIZE)
    return NextResponse.json({
      // The invoice number is admin only, as in GET /api/supplies.
      supplies: role === 'admin' ? page : page.map(({ nrFatures: _n, ...rest }) => rest),
      nextCursor: rows.length > PAGE_SIZE ? page[page.length - 1].id : null,
    })
  } catch (error) {
    return handleApiError(error, 'Supplies search GET')
  }
}
