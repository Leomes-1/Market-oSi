import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { badRequest, handleApiError, parseId } from '@/lib/api'
import { scheduleSnapshot } from '@/lib/backups/snapshot'
import { countableProducts, loadCount, lockOpenCount, utcNow } from '@/lib/numerimi-server'

export const dynamic = 'force-dynamic'

/**
 * One inventory count, admin only.
 *
 *   GET                              the count and its lines (open or past)
 *   POST { veprimi: 'perfundo' }     finish it. Stock is NOT changed — the
 *                                    differences are fixed by hand afterwards.
 */

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const { error } = await requireRole(['admin'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')
    return NextResponse.json(await loadCount(prisma, id))
  } catch (error) {
    return handleApiError(error, 'Numerimi [id] GET')
  }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const { error } = await requireRole(['admin'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')
    const body = await req.json().catch(() => null)
    if (body?.veprimi !== 'perfundo') return badRequest('Veprim i panjohur')

    const count = await prisma.$transaction(async (tx) => {
      await lockOpenCount(tx, id)
      const gjithsej = await countableProducts(tx)
      await tx.$executeRaw`
        UPDATE "InventoryCount"
           SET "perfunduarMe" = (${utcNow()}::timestamptz AT TIME ZONE 'UTC'),
               "produkteGjithsej" = ${gjithsej},
               "updatedAt" = (${utcNow()}::timestamptz AT TIME ZONE 'UTC')
         WHERE id = ${id}`
      return loadCount(tx, id)
    })

    scheduleSnapshot()
    return NextResponse.json(count)
  } catch (error) {
    return handleApiError(error, 'Numerimi [id] POST')
  }
}
