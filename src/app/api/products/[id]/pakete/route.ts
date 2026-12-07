import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { badRequest, handleApiError, notFound, parseId } from '@/lib/api'
import { CATALOG_SELECT, toCatalogProduct } from '@/lib/catalog-shape'
import { hasBoxSize, validateBoxSize } from '@/lib/validation'
import { scheduleSnapshot } from '@/lib/backups/snapshot'

/**
 * A product's box size alone (`sasiaPakete`, "kuti: 24" on Lista e blerjeve):
 * { sasiaPakete: number | null }. Nothing else about the product changes.
 * Admin and staff, like editing the product on Produktet.
 *
 * Returns the catalogue row so the page can drop it straight into its cache.
 */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const { role, error } = await requireRole(['admin', 'staff'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || !('sasiaPakete' in body)) {
      return badRequest('Të dhëna të pavlefshme')
    }

    const existing = await prisma.product.findUnique({ where: { id }, select: { njesia: true } })
    if (!existing) return notFound('Produkti nuk u gjet')
    if (!hasBoxSize(existing.njesia)) {
      return badRequest(`Produktet me njësi ${existing.njesia} nuk kanë kuti`)
    }

    const box = validateBoxSize(body.sasiaPakete, existing.njesia)
    if (!box.ok) return badRequest(box.error)

    const product = await prisma.product.update({
      where: { id },
      data: { sasiaPakete: box.value },
      select: CATALOG_SELECT,
    })

    scheduleSnapshot()
    return NextResponse.json(toCatalogProduct(product, role !== 'cashier'))
  } catch (error) {
    return handleApiError(error, 'Product box size PUT')
  }
}
