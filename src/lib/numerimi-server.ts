import type { Prisma } from '@prisma/client'
import { ApiFailure } from './api'
import { UNTRACKED_STOCK_UNITS } from './validation'
import { toCountLine, type CountDetail } from './numerimi'

type Db = Prisma.TransactionClient

/** "Stored as UTC wall time, like Prisma's own writes", for raw SQL. */
export function utcNow(): string {
  return new Date().toISOString()
}

/** The signed-in user's email, recorded on counts and lines. */
export async function emailOf(db: Db, userId: string | null): Promise<string> {
  if (!userId) return ''
  const row = await db.userRole.findUnique({ where: { userId }, select: { email: true } })
  return row?.email ?? ''
}

/** How many products there are to count (every product whose stock is counted). */
export async function countableProducts(db: Db): Promise<number> {
  return db.product.count({ where: { njesia: { notIn: [...UNTRACKED_STOCK_UNITS] } } })
}

const LINE_ORDER = [{ kategoria: 'asc' as const }, { emriProduktit: 'asc' as const }]

export async function loadCount(db: Db, id: number): Promise<CountDetail> {
  const count = await db.inventoryCount.findUnique({
    where: { id },
    include: { lines: { orderBy: LINE_ORDER } },
  })
  if (!count) throw new ApiFailure('Numërimi nuk u gjet', 404, 'NOT_FOUND')
  return {
    id: count.id,
    filluarMe: count.filluarMe.toISOString(),
    perfunduarMe: count.perfunduarMe?.toISOString() ?? null,
    userEmail: count.userEmail,
    produkteGjithsej: count.produkteGjithsej,
    lines: count.lines.map(toCountLine),
  }
}

/**
 * Locks the count row for the rest of the transaction and checks it is still
 * open. Line writes and finishing both take it, so a line can never land in
 * a count after it was finished.
 */
export async function lockOpenCount(db: Db, id: number) {
  const rows = await db.$queryRaw<{ id: number; finished: boolean }[]>`
    SELECT id, "perfunduarMe" IS NOT NULL AS finished
      FROM "InventoryCount" WHERE id = ${id} FOR UPDATE`
  if (rows.length === 0) throw new ApiFailure('Numërimi nuk u gjet', 404, 'NOT_FOUND')
  if (rows[0].finished) {
    throw new ApiFailure('Ky numërim ka përfunduar dhe nuk ndryshohet më', 409, 'CONFLICT')
  }
}
