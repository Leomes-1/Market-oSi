import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { ApiFailure, badRequest, handleApiError, notFound, parseId, success } from '@/lib/api'
import { tracksStock } from '@/lib/validation'
import { scheduleSnapshot } from '@/lib/backups/snapshot'
import {
  hideInvoiceFields,
  markLineInvoiced,
  parseInvoiceFields,
  removeSupplyLine,
  unmarkLineInvoiced,
} from '@/lib/inventari'
import {
  applySupplyEditPrices,
  applySupplyEditStock,
  parseSupplyDate,
  parseSupplyItems,
  resolveSupplyLines,
  SUPPLY_INCLUDE,
  supplyItemData,
} from '@/lib/supplies-server'
import type { Prisma } from '@prisma/client'

/**
 * Takes the supply's row lock for the rest of the transaction, so an edit,
 * an invoice change and a delete of the same supply never interleave (each
 * reads the lines and then changes stock by them).
 */
async function lockSupply(tx: Prisma.TransactionClient, id: number) {
  const rows = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM "Supply" WHERE id = ${id} FOR UPDATE`
  if (rows.length === 0) throw new ApiFailure('Furnizimi nuk u gjet', 404, 'NOT_FOUND')
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  const { role, error } = await requireRole(['admin', 'staff'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')

    const supply = await prisma.supply.findUnique({ where: { id }, include: SUPPLY_INCLUDE })

    if (!supply) return notFound('Furnizimi nuk u gjet')

    return NextResponse.json(role === 'admin' ? supply : hideInvoiceFields(supply))
  } catch (error) {
    return handleApiError(error, 'Supply GET')
  }
}

/**
 * Edits a supply (admin only).
 *
 * With `items` — the whole supply from the edit form ("Ndrysho furnizimin"):
 * supplier, date, note, lines, "Me TVSH" and invoice number. Only the
 * differences are applied, in one transaction: stock moves by each product's
 * quantity difference, invoiced stock follows the old and new "Me TVSH", and
 * removing or lowering units already sold is refused with the product named.
 * "Përditëso" prices follow the same pending-price rule as a new supply.
 * `ndryshuarMe` records when.
 *
 * Without `items` — only "Me TVSH" and the invoice number, from the details
 * dialog. Ticking it moves the supply's units on the shelf into invoiced
 * stock; unticking takes them out again. Either is refused, with the product
 * named, when the units involved were already sold. kg lines have no stock,
 * so only the flag changes for them.
 */
export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const { error } = await requireRole(['admin'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')

    const body = await req.json()
    if (typeof body?.meTvsh !== 'boolean') return badRequest('meTvsh duhet true ose false')
    const invoice = parseInvoiceFields(body)
    if (!invoice.ok) return badRequest(invoice.error)

    if (body.items !== undefined) {
      const supply = await editSupply(id, body, invoice)
      scheduleSnapshot()
      return NextResponse.json(supply)
    }

    const supply = await prisma.$transaction(async (tx) => {
      await lockSupply(tx, id)
      const existing = await tx.supply.findUnique({
        where: { id },
        include: { items: { include: { product: { select: { njesia: true } } } } },
      })
      if (!existing) throw new ApiFailure('Furnizimi nuk u gjet', 404, 'NOT_FOUND')

      if (existing.meTvsh !== invoice.meTvsh) {
        for (const item of existing.items) {
          if (!tracksStock(item.product.njesia)) continue
          if (invoice.meTvsh) await markLineInvoiced(tx, item)
          else await unmarkLineInvoiced(tx, item)
        }
      }

      return tx.supply.update({
        where: { id },
        data: { meTvsh: invoice.meTvsh, nrFatures: invoice.nrFatures },
        include: SUPPLY_INCLUDE,
      })
    })

    scheduleSnapshot()
    return NextResponse.json(supply)
  } catch (error) {
    return handleApiError(error, 'Supply PUT')
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  const { error } = await requireRole(['admin', 'staff'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')

    await prisma.$transaction(async (tx) => {
      await lockSupply(tx, id)
      const supply = await tx.supply.findUnique({
        where: { id },
        include: { items: { include: { product: { select: { njesia: true } } } } },
      })

      if (!supply) {
        throw new ApiFailure('Furnizimi nuk u gjet', 404, 'NOT_FOUND')
      }

      // Reversing a delivery removes stock that may already have been sold.
      // The conditional guard refuses rather than driving stock negative — the
      // operator is told which product blocks it and can correct the count
      // first. This is how negative stock got into the data before.
      // A "Me TVSH" supply also takes its units out of invoiced stock, and is
      // refused the same way if those were sold.
      // Untracked (kg) products never received stock, so there is none to take.
      for (const item of supply.items) {
        if (!tracksStock(item.product.njesia)) continue
        await removeSupplyLine(tx, item, supply.meTvsh)
      }

      await tx.supply.delete({ where: { id } })
    })

    scheduleSnapshot()
    return success()
  } catch (error) {
    return handleApiError(error, 'Supply DELETE')
  }
}

/** The full edit behind PUT with `items`. Throws ApiFailure for anything refused. */
async function editSupply(
  id: number,
  body: { furnitorId?: unknown; data?: unknown; shenime?: unknown; items?: unknown },
  invoice: { meTvsh: boolean; nrFatures: string | null }
) {
  const rawLines = parseSupplyItems(body.items)
  if (!rawLines.ok) {
    throw new ApiFailure(
      Array.isArray(body.items) && body.items.length === 0
        ? 'Furnizimi duhet të ketë të paktën një produkt. Për ta hequr të gjithë, fshije furnizimin.'
        : rawLines.error,
      400,
      'VALIDATION'
    )
  }
  const seen = new Set<number>()
  for (const l of rawLines.value) {
    if (seen.has(l.productId)) throw new ApiFailure('I njëjti produkt është dy herë në furnizim', 400, 'VALIDATION')
    seen.add(l.productId)
  }

  const date = parseSupplyDate(body.data)
  if (!date.ok) throw new ApiFailure(date.error, 400, 'VALIDATION')

  let furnitorId: number | null = null
  if (body.furnitorId !== undefined && body.furnitorId !== null && body.furnitorId !== '') {
    furnitorId = Number(body.furnitorId)
    if (!Number.isInteger(furnitorId) || furnitorId <= 0) {
      throw new ApiFailure('Furnitori i pavlefshëm', 400, 'VALIDATION')
    }
  }

  return prisma.$transaction(async (tx) => {
    await lockSupply(tx, id)
    // Each old line counts by its product's unit now, as DELETE does.
    const existing = await tx.supply.findUniqueOrThrow({
      where: { id },
      include: { items: { include: { product: { select: { njesia: true } } } } },
    })
    const oldLines = existing.items.map((i) => ({ ...i, njesia: i.product.njesia }))

    const { lines, totali } = await resolveSupplyLines(tx, rawLines.value)

    // Stock first (refused here if units were already sold), then prices
    // planned against the stock as it now stands.
    await applySupplyEditStock(
      tx,
      { meTvsh: existing.meTvsh, lines: oldLines },
      { meTvsh: invoice.meTvsh, lines }
    )
    await applySupplyEditPrices(tx, lines)

    await tx.supplyItem.deleteMany({ where: { supplyId: id } })
    return tx.supply.update({
      where: { id },
      data: {
        furnitorId,
        ...(date.value ? { data: date.value } : {}),
        shenime: typeof body.shenime === 'string' && body.shenime.trim() ? body.shenime.trim() : null,
        totali,
        meTvsh: invoice.meTvsh,
        nrFatures: invoice.nrFatures,
        ndryshuarMe: new Date(),
        items: { create: lines.map(supplyItemData) },
      },
      include: SUPPLY_INCLUDE,
    })
  })
}

