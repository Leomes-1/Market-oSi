-- 12_shitje_offline. Additive only: new columns and one new table.
-- Nothing existing changes, so code that predates this migration keeps working.

-- When a sale saved on a device reached the server. NULL = sold online.
-- "createdAt" keeps the original time of the sale.
ALTER TABLE "Sale" ADD COLUMN "sinkronizuarMe" TIMESTAMP(3);

-- Who made the sale (Supabase user id and email), also when somebody else is
-- logged in when it syncs. NULL for sales from before this migration.
ALTER TABLE "Sale" ADD COLUMN "userId" TEXT;
ALTER TABLE "Sale" ADD COLUMN "userEmail" TEXT;

-- Units of the line that were not in stock when an offline sale was synced
-- (stock was set to 0). Deleting or editing the sale returns only
-- "sasia" - "sasiaMungon".
ALTER TABLE "SaleItem" ADD COLUMN "sasiaMungon" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "SaleItem" ADD CONSTRAINT "SaleItem_sasiaMungon_non_negative"
  CHECK ("sasiaMungon" >= 0);

-- The server's unit price when an offline sale was synced, only when it
-- differs from the price charged ("cmimiShitjes"). NULL = no difference.
ALTER TABLE "SaleItem" ADD COLUMN "cmimiServer" DOUBLE PRECISION;

-- When an admin ticked the line off in "Për kontroll". The list is every line
-- with missing units or a different price, and this still NULL.
ALTER TABLE "SaleItem" ADD COLUMN "kontrolluarMe" TIMESTAMP(3);
CREATE INDEX "SaleItem_per_kontroll" ON "SaleItem"("saleId")
  WHERE ("sasiaMungon" > 0 OR "cmimiServer" IS NOT NULL) AND "kontrolluarMe" IS NULL;

-- The unique id each device gives a sale. The primary key is what stops the
-- same sale being saved twice. The row stays (with "saleId" NULL) when the
-- sale is deleted, so a late resend cannot bring a deleted sale back.
CREATE TABLE "SaleUid" (
    "uid" UUID NOT NULL,
    "saleId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SaleUid_pkey" PRIMARY KEY ("uid")
);
CREATE UNIQUE INDEX "SaleUid_saleId_key" ON "SaleUid"("saleId");
ALTER TABLE "SaleUid" ADD CONSTRAINT "SaleUid_saleId_fkey"
  FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Deny-by-default, matching every other table: the app reaches it only
-- through Prisma (the table owner), never through the Supabase API.
ALTER TABLE "SaleUid" ENABLE ROW LEVEL SECURITY;
