import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireRole } from '@/lib/auth-helpers'
import { apiError, handleApiError } from '@/lib/api'
import { scheduleSnapshot } from '@/lib/backups/snapshot'
import { summarize, toCountLine, type CountSummary } from '@/lib/numerimi'
import { emailOf, loadCount, utcNow } from '@/lib/numerimi-server'

export const dynamic = 'force-dynamic'

/**
 * Inventory counts (Inventari → "Fillo numërimin"), admin only.
 *
 *   GET   { open: the open count with its lines, or null, past: finished counts newest first }
 *   POST  start a count; 409 while another one is open
 */

const OPEN_EXISTS = 'Ka tashmë një numërim të hapur — vazhdo atë.'

export async function GET() {
  const { error } = await requireRole(['admin'])
  if (error) return error

  try {
    const counts = await prisma.inventoryCount.findMany({
      orderBy: [{ filluarMe: 'desc' }, { id: 'desc' }],
      include: { lines: true },
    })
    const openRow = counts.find((c) => c.perfunduarMe === null)
    const past: CountSummary[] = counts
      .filter((c) => c.perfunduarMe !== null)
      .map((c) =>
        summarize(
          {
            id: c.id,
            filluarMe: c.filluarMe.toISOString(),
            perfunduarMe: c.perfunduarMe?.toISOString() ?? null,
            userEmail: c.userEmail,
            produkteGjithsej: c.produkteGjithsej,
          },
          c.lines.map(toCountLine)
        )
      )
    const open = openRow ? await loadCount(prisma, openRow.id) : null
    return NextResponse.json({ open, past })
  } catch (error) {
    return handleApiError(error, 'Numerimi GET')
  }
}

export async function POST() {
  const { userId, error } = await requireRole(['admin'])
  if (error) return error

  try {
    const existing = await prisma.inventoryCount.findFirst({ where: { perfunduarMe: null }, select: { id: true } })
    if (existing) return apiError(OPEN_EXISTS, 409, 'CONFLICT')

    const userEmail = await emailOf(prisma, userId)
    let id: number
    try {
      // The partial unique index "InventoryCount_one_open" refuses a second
      // open count even when two devices start one at the same moment.
      const rows = await prisma.$queryRaw<{ id: number }[]>`
        INSERT INTO "InventoryCount" ("filluarMe", "userEmail", "updatedAt")
        VALUES ((${utcNow()}::timestamptz AT TIME ZONE 'UTC'), ${userEmail},
                (${utcNow()}::timestamptz AT TIME ZONE 'UTC'))
        RETURNING id`
      id = rows[0].id
    } catch (e) {
      if (isUniqueViolation(e)) return apiError(OPEN_EXISTS, 409, 'CONFLICT')
      throw e
    }

    scheduleSnapshot()
    return NextResponse.json(await loadCount(prisma, id), { status: 201 })
  } catch (error) {
    return handleApiError(error, 'Numerimi POST')
  }
}

/** Unique violation from a raw query (Prisma P2010 wrapping SQLSTATE 23505) or a model call (P2002). */
function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; meta?: { code?: string }; message?: string }
  return (
    err?.code === 'P2002' ||
    err?.meta?.code === '23505' ||
    (typeof err?.message === 'string' && err.message.includes('InventoryCount_one_open'))
  )
}
