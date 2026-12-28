import type { Prisma } from '@prisma/client'

/**
 * One sale, one id. Every sale carries a UUID made on the device before it is
 * first sent, so sending it again — a lost answer, two tabs, an online attempt
 * followed by an offline sync — can only ever find the sale already there.
 */

type Db = Prisma.TransactionClient

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

/**
 * Reserves the id inside the sale's own transaction. False = it was already
 * used. If another request holds it uncommitted, this waits for that one: it
 * either commits (→ false) or rolls back (→ true).
 */
export async function claimUid(tx: Db, uid: string): Promise<boolean> {
  const added = await tx.$executeRaw`
    INSERT INTO "SaleUid" ("uid", "createdAt")
    VALUES (${uid}::uuid, (${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC'))
    ON CONFLICT ("uid") DO NOTHING`
  return added === 1
}

/** The sale saved under this id, shaped like a new sale's answer; null = deleted since. */
export async function recordedSale(db: Db, uid: string) {
  const row = await db.saleUid.findUnique({
    where: { uid },
    include: { sale: { include: { items: { include: { product: true } } } } },
  })
  return row?.sale ?? null
}
