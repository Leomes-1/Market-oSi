-- 10_numerimi. Additive only: one nullable column and two new tables. Nothing
-- existing changes, so code that predates this migration keeps working.

-- Editing a supply (Furnizime): when it was last edited. NULL = never edited.
ALTER TABLE "Supply" ADD COLUMN "ndryshuarMe" TIMESTAMP(3);

-- Inventory count ("Fillo numërimin" on Inventari). One row per count
-- session. Open while "perfunduarMe" is NULL; it can be paused and continued
-- from any device. Finishing never changes stock.
CREATE TABLE "InventoryCount" (
    "id" SERIAL NOT NULL,
    "filluarMe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "perfunduarMe" TIMESTAMP(3),
    -- Who started it.
    "userEmail" TEXT NOT NULL,
    -- Set when finished: how many products there were to count then.
    "produkteGjithsej" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryCount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InventoryCount_produkteGjithsej_non_negative" CHECK ("produkteGjithsej" >= 0)
);

-- At most one open count at a time: every open row has the same index key
-- (true), so a second open count is a unique violation.
CREATE UNIQUE INDEX "InventoryCount_one_open" ON "InventoryCount" ((true)) WHERE "perfunduarMe" IS NULL;

-- One counted product in a count. "sasiaApp" is the app's stock when it was
-- counted; the difference is "sasiaNumeruar" - "sasiaApp". Name, category,
-- unit and purchase price are copied so a past count reads the same later.
CREATE TABLE "InventoryCountLine" (
    "id" SERIAL NOT NULL,
    "countId" INTEGER NOT NULL,
    -- NULL once the product itself is deleted; the line stays.
    "productId" INTEGER,
    "emriProduktit" TEXT NOT NULL,
    "kategoria" TEXT NOT NULL,
    "njesia" TEXT NOT NULL,
    "sasiaApp" DOUBLE PRECISION NOT NULL,
    "sasiaNumeruar" DOUBLE PRECISION NOT NULL,
    "cmimiBlerjes" DOUBLE PRECISION NOT NULL,
    "numeruarMe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userEmail" TEXT NOT NULL,

    CONSTRAINT "InventoryCountLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InventoryCountLine_sasiaNumeruar_non_negative" CHECK ("sasiaNumeruar" >= 0),
    CONSTRAINT "InventoryCountLine_cmimiBlerjes_non_negative" CHECK ("cmimiBlerjes" >= 0)
);

-- A product is counted once per count; counting it again replaces the line.
CREATE UNIQUE INDEX "InventoryCountLine_countId_productId_key" ON "InventoryCountLine"("countId", "productId");
CREATE INDEX "InventoryCountLine_productId_idx" ON "InventoryCountLine"("productId");

ALTER TABLE "InventoryCountLine" ADD CONSTRAINT "InventoryCountLine_countId_fkey"
  FOREIGN KEY ("countId") REFERENCES "InventoryCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InventoryCountLine" ADD CONSTRAINT "InventoryCountLine_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Deny-by-default, matching every other table: the app reaches these only
-- through Prisma (the table owner), never through the Supabase API.
ALTER TABLE "InventoryCount" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InventoryCountLine" ENABLE ROW LEVEL SECURITY;
