-- 11_sasia_pakete. Additive only: one nullable column. Nothing existing
-- changes, so code that predates this migration keeps working.

-- Pieces in one box/pack ("Copë në kuti/pako" on Produktet). NULL = not set.
-- Lista e blerjeve adds a product one box at a time when it is set. Only for
-- counted products; the API keeps it NULL for weighed units (kg, ...).
ALTER TABLE "Product" ADD COLUMN "sasiaPakete" INTEGER;

ALTER TABLE "Product" ADD CONSTRAINT "Product_sasiaPakete_positive"
  CHECK ("sasiaPakete" IS NULL OR "sasiaPakete" > 0);
