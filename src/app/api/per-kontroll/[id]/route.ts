import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { badRequest, handleApiError, parseId, success } from '@/lib/api'
import { scheduleSnapshot } from '@/lib/backups/snapshot'

/** Ticks one line off "Për kontroll". Changes no stock and no price. */
export async function PUT(_req: NextRequest, { params }: { params: { id: string } }) {
  const { error } = await requireRole(['admin'])
  if (error) return error

  try {
    const id = parseId(params.id)
    if (id === null) return badRequest('ID i pavlefshëm')
    await prisma.saleItem.update({ where: { id }, data: { kontrolluarMe: new Date() } })
    scheduleSnapshot()
    return success()
  } catch (error) {
    return handleApiError(error, 'Per kontroll PUT')
  }
}
