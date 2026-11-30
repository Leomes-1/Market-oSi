import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { apiError, badRequest, handleApiError } from '@/lib/api'
import { scheduleSnapshot } from '@/lib/backups/snapshot'
import { hideInvoiceFields, parseInvoiceFields } from '@/lib/inventari'
import {
  parseSupplyDate,
  parseSupplyItems,
  receiveSupplyLine,
  resolveSupplyLines,
  SUPPLY_INCLUDE,
  supplyItemData,
} from '@/lib/supplies-server'

/** Supplies per page of GET /api/supplies. */
const PAGE_SIZE = 100

/**
 * Newest first, one page at a time: `{ supplies, nextCursor }`, where
 * nextCursor is the `?cursor=` for the following page, or null at the end.
 *
 * The list screen doesn't use the products behind each line, so they are not
 * joined in here (the POST response still carries them).
 */
export async function GET(req: NextRequest) {
  const { role, error } = await requireRole(['admin', 'staff'])
  if (error) return error

  try {
    const cursor = Number(new URL(req.url).searchParams.get('cursor'))
    const page = await prisma.supply.findMany({
      include: { furnitor: SUPPLY_INCLUDE.furnitor, items: true },
      // id breaks ties between supplies created in the same millisecond, so
      // the cursor never skips or repeats one.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE_SIZE + 1,
      ...(Number.isInteger(cursor) && cursor > 0 ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    const hasMore = page.length > PAGE_SIZE
    const supplies = hasMore ? page.slice(0, PAGE_SIZE) : page
    return NextResponse.json({
      supplies: role === 'admin' ? supplies : supplies.map(hideInvoiceFields),
      nextCursor: hasMore ? supplies[supplies.length - 1].id : null,
    })
  } catch (error) {
    return handleApiError(error, 'Supplies GET')
  }
}

export async function POST(req: NextRequest) {
  const { role, error } = await requireRole(['admin', 'staff'])
  if (error) return error

  try {
    const body = await req.json()
    const { furnitorId, data, shenime, items } = body

    // "Me TVSH" and the invoice number are Inventari data: admin only.
    const invoice = parseInvoiceFields(body)
    if (!invoice.ok) return badRequest(invoice.error)
    if (role !== 'admin' && (invoice.meTvsh || invoice.nrFatures)) {
      return apiError('Vetëm admini mund të shënojë furnizim me TVSH', 403, 'FORBIDDEN')
    }

    const rawLines = parseSupplyItems(items)
    if (!rawLines.ok) return badRequest(rawLines.error)

    const date = parseSupplyDate(data)
    if (!date.ok) return badRequest(date.error)
    const deliveryDate = date.value ?? new Date()

    const supply = await prisma.$transaction(async (tx) => {
      const { lines, totali } = await resolveSupplyLines(tx, rawLines.value)

      const newSupply = await tx.supply.create({
        data: {
          furnitorId: furnitorId ? Number(furnitorId) : null,
          data: deliveryDate,
          shenime: typeof shenime === 'string' && shenime.trim() ? shenime.trim() : null,
          totali,
          meTvsh: invoice.meTvsh,
          nrFatures: invoice.nrFatures,
          items: { create: lines.map(supplyItemData) },
        },
        include: SUPPLY_INCLUDE,
      })

      for (const item of lines) await receiveSupplyLine(tx, item, invoice.meTvsh)

      return newSupply
    })

    scheduleSnapshot()
    return NextResponse.json(role === 'admin' ? supply : hideInvoiceFields(supply), { status: 201 })
  } catch (error) {
    return handleApiError(error, 'Supplies POST')
  }
}
