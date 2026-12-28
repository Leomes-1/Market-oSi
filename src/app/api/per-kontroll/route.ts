import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { handleApiError } from '@/lib/api'

export const dynamic = 'force-dynamic'

/** A kg line stores amount ÷ weight (330.03); show the price it came from (330). */
function chargedPrice(cmimi: number, sasia: number): number {
  const whole = Math.round(cmimi)
  return Math.abs(cmimi - whole) <= (cmimi * 0.0005) / sasia + 1e-9 ? whole : cmimi
}

/** Offline sale lines an admin should look at: missing stock or another price. */
export async function GET() {
  const { error } = await requireRole(['admin'])
  if (error) return error

  try {
    const items = await prisma.saleItem.findMany({
      where: { kontrolluarMe: null, OR: [{ sasiaMungon: { gt: 0 } }, { cmimiServer: { not: null } }] },
      include: {
        sale: { select: { createdAt: true, userEmail: true } },
        product: { select: { njesia: true, sasia: true } },
      },
      orderBy: [{ sale: { createdAt: 'desc' } }, { id: 'asc' }],
    })
    return NextResponse.json(
      items.map((i) => ({
        id: i.id,
        saleId: i.saleId,
        emriProduktit: i.emriProduktit,
        njesia: i.product.njesia,
        sasia: i.sasia,
        sasiaMungon: i.sasiaMungon,
        stoku: i.product.sasia,
        cmimi: i.product.njesia === 'kg' ? chargedPrice(i.cmimiShitjes, i.sasia) : i.cmimiShitjes,
        cmimiServer: i.cmimiServer,
        koha: i.sale.createdAt,
        kasieri: i.sale.userEmail,
      }))
    )
  } catch (error) {
    return handleApiError(error, 'Per kontroll GET')
  }
}
