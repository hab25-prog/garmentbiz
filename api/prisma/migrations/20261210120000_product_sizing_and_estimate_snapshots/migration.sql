-- Product-specific sizing, per-size BOMs, order sizing snapshots, and immutable
-- material-estimate calculation components. This migration preserves existing
-- order, production, inventory, invoice, payment, and estimate records.

CREATE TYPE "OrderSizingMethod" AS ENUM ('STANDARD', 'CUSTOM');
CREATE TYPE "GarmentMeasurementUnit" AS ENUM ('METER', 'CENTIMETER');
CREATE TYPE "OrderMaterialEstimateBasis" AS ENUM (
  'STANDARD_SIZE_BOM',
  'GENERAL_BOM',
  'LEGACY_GENERAL_BOM'
);

-- Add candidate keys needed by tenant-scoped composite foreign keys.
CREATE UNIQUE INDEX "Product_businessId_id_key" ON "Product"("businessId", "id");
CREATE UNIQUE INDEX "Material_businessId_id_key" ON "Material"("businessId", "id");
CREATE UNIQUE INDEX "UnitOfMeasure_businessId_id_key" ON "UnitOfMeasure"("businessId", "id");

-- Backfill the tenant key on existing order lines from their owning order.
ALTER TABLE "OrderItem" ADD COLUMN "businessId" TEXT;
UPDATE "OrderItem" AS oi
SET "businessId" = o."businessId"
FROM "CustomerOrder" AS o
WHERE oi."orderId" = o."id";
CREATE UNIQUE INDEX "OrderItem_businessId_orderId_id_key"
  ON "OrderItem"("businessId", "orderId", "id");
CREATE UNIQUE INDEX "OrderItem_businessId_orderId_id_productId_key"
  ON "OrderItem"("businessId", "orderId", "id", "productId");

ALTER TABLE "OrderMaterialEstimateItem" ADD COLUMN "orderId" TEXT;
UPDATE "OrderMaterialEstimateItem" ei
SET "orderId" = e."orderId"
FROM "OrderMaterialEstimate" e
WHERE e."id" = ei."estimateId";

-- Fail safely rather than installing constraints over inconsistent legacy links.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "OrderItem" oi
    LEFT JOIN "CustomerOrder" o ON o."id" = oi."orderId"
    LEFT JOIN "Product" p ON p."id" = oi."productId"
    WHERE oi."businessId" IS NULL OR o."id" IS NULL
       OR p."id" IS NULL OR oi."businessId" <> p."businessId"
  ) THEN
    RAISE EXCEPTION 'Cannot add tenant-scoped order item keys: an order item has missing or cross-business parent data';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "ProductMaterialRequirement" r
    LEFT JOIN "Product" p ON p."id" = r."productId"
    LEFT JOIN "Material" m ON m."id" = r."materialId"
    WHERE p."id" IS NULL OR m."id" IS NULL
       OR r."businessId" <> p."businessId"
       OR r."businessId" <> m."businessId"
  ) THEN
    RAISE EXCEPTION 'Cannot add tenant-scoped BOM keys: a product requirement has missing or cross-business data';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "OrderMaterialEstimate" e
    LEFT JOIN "CustomerOrder" o ON o."id" = e."orderId"
    WHERE o."id" IS NULL OR e."businessId" <> o."businessId"
  ) THEN
    RAISE EXCEPTION 'Cannot add tenant-scoped estimate keys: an estimate has missing or cross-business order data';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "OrderMaterialEstimateItem" ei
    JOIN "OrderMaterialEstimate" e ON e."id" = ei."estimateId"
    LEFT JOIN "OrderItem" oi ON oi."id" = ei."orderItemId"
    LEFT JOIN "Product" p ON p."id" = ei."productId"
    WHERE ei."businessId" <> e."businessId"
       OR oi."id" IS NULL OR p."id" IS NULL
       OR ei."businessId" <> oi."businessId"
       OR ei."businessId" <> p."businessId"
       OR oi."productId" <> ei."productId"
       OR oi."orderId" <> e."orderId"
       OR ei."orderId" <> e."orderId"
  ) THEN
    RAISE EXCEPTION 'Cannot add tenant-scoped estimate item keys: an estimate item has missing or inconsistent parent data';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "OrderMaterialEstimateMaterial" em
    JOIN "OrderMaterialEstimate" e ON e."id" = em."estimateId"
    LEFT JOIN "Material" m ON m."id" = em."materialId"
    LEFT JOIN "UnitOfMeasure" u ON u."id" = em."baseUnitId"
    WHERE em."businessId" <> e."businessId"
       OR m."id" IS NULL OR u."id" IS NULL
       OR em."businessId" <> m."businessId"
       OR em."businessId" <> u."businessId"
  ) THEN
    RAISE EXCEPTION 'Cannot add tenant-scoped estimate material keys: an estimate material has missing or cross-business data';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM "OrderMaterialEstimateRequirement" r
    JOIN "OrderMaterialEstimateItem" ei ON ei."id" = r."estimateItemId"
    JOIN "OrderMaterialEstimateMaterial" em ON em."id" = r."materialEstimateId"
    WHERE ei."businessId" <> em."businessId"
       OR ei."estimateId" <> em."estimateId"
  ) THEN
    RAISE EXCEPTION 'Cannot add tenant-scoped estimate requirement keys: a requirement crosses estimate revisions';
  END IF;
END $$;

ALTER TABLE "OrderMaterialEstimateItem" ALTER COLUMN "orderId" SET NOT NULL;
CREATE INDEX "OrderMaterialEstimateItem_businessId_orderId_idx"
  ON "OrderMaterialEstimateItem"("businessId", "orderId");

ALTER TABLE "OrderItem" ALTER COLUMN "businessId" SET NOT NULL;
CREATE UNIQUE INDEX "OrderItem_businessId_id_key" ON "OrderItem"("businessId", "id");
CREATE UNIQUE INDEX "OrderItem_businessId_id_productId_key" ON "OrderItem"("businessId", "id", "productId");
CREATE INDEX "OrderItem_businessId_orderId_idx" ON "OrderItem"("businessId", "orderId");

ALTER TABLE "OrderItem" DROP CONSTRAINT "OrderItem_orderId_fkey";
ALTER TABLE "OrderItem" DROP CONSTRAINT "OrderItem_productId_fkey";
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_businessId_orderId_fkey"
  FOREIGN KEY ("businessId", "orderId") REFERENCES "CustomerOrder"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_businessId_productId_fkey"
  FOREIGN KEY ("businessId", "productId") REFERENCES "Product"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Upgrade the general BOM's product/material references to tenant-scoped FKs.
ALTER TABLE "ProductMaterialRequirement" DROP CONSTRAINT "ProductMaterialRequirement_productId_fkey";
ALTER TABLE "ProductMaterialRequirement" DROP CONSTRAINT "ProductMaterialRequirement_materialId_fkey";
ALTER TABLE "ProductMaterialRequirement" ADD CONSTRAINT "ProductMaterialRequirement_businessId_productId_fkey"
  FOREIGN KEY ("businessId", "productId") REFERENCES "Product"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductMaterialRequirement" ADD CONSTRAINT "ProductMaterialRequirement_businessId_materialId_fkey"
  FOREIGN KEY ("businessId", "materialId") REFERENCES "Material"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ProductSize" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "label" VARCHAR(80) NOT NULL,
  "normalizedLabel" VARCHAR(80) NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductSize_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductSize_label_check" CHECK (
    length(btrim("label")) > 0 AND "normalizedLabel" = lower(btrim("label"))
  ),
  CONSTRAINT "ProductSize_sortOrder_check" CHECK ("sortOrder" >= 0)
);
CREATE UNIQUE INDEX "ProductSize_businessId_id_key" ON "ProductSize"("businessId", "id");
CREATE UNIQUE INDEX "ProductSize_businessId_productId_id_key" ON "ProductSize"("businessId", "productId", "id");
CREATE UNIQUE INDEX "ProductSize_businessId_productId_normalizedLabel_key"
  ON "ProductSize"("businessId", "productId", "normalizedLabel");
CREATE INDEX "ProductSize_businessId_productId_isActive_sortOrder_idx"
  ON "ProductSize"("businessId", "productId", "isActive", "sortOrder");
ALTER TABLE "ProductSize" ADD CONSTRAINT "ProductSize_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductSize" ADD CONSTRAINT "ProductSize_businessId_productId_fkey"
  FOREIGN KEY ("businessId", "productId") REFERENCES "Product"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ProductSizeMaterialRequirement" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "productSizeId" TEXT NOT NULL,
  "materialId" TEXT NOT NULL,
  "quantityPerUnit" DECIMAL(14,3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductSizeMaterialRequirement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductSizeMaterialRequirement_quantity_check" CHECK ("quantityPerUnit" > 0)
);
CREATE UNIQUE INDEX "ProductSizeMaterialRequirement_productSizeId_materialId_key"
  ON "ProductSizeMaterialRequirement"("productSizeId", "materialId");
CREATE INDEX "ProductSizeMaterialRequirement_businessId_productSizeId_idx"
  ON "ProductSizeMaterialRequirement"("businessId", "productSizeId");
CREATE INDEX "ProductSizeMaterialRequirement_businessId_materialId_idx"
  ON "ProductSizeMaterialRequirement"("businessId", "materialId");
ALTER TABLE "ProductSizeMaterialRequirement" ADD CONSTRAINT "ProductSizeMaterialRequirement_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductSizeMaterialRequirement" ADD CONSTRAINT "ProductSizeMaterialRequirement_businessId_productSizeId_fkey"
  FOREIGN KEY ("businessId", "productSizeId") REFERENCES "ProductSize"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductSizeMaterialRequirement" ADD CONSTRAINT "ProductSizeMaterialRequirement_businessId_materialId_fkey"
  FOREIGN KEY ("businessId", "materialId") REFERENCES "Material"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "OrderItemSize" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "orderItemId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "productSizeId" TEXT NOT NULL,
  "sizeLabelSnapshot" VARCHAR(80) NOT NULL,
  "quantity" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderItemSize_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderItemSize_label_check" CHECK (length(btrim("sizeLabelSnapshot")) > 0),
  CONSTRAINT "OrderItemSize_quantity_check" CHECK ("quantity" > 0)
);
CREATE UNIQUE INDEX "OrderItemSize_orderItemId_productSizeId_key" ON "OrderItemSize"("orderItemId", "productSizeId");
CREATE INDEX "OrderItemSize_businessId_orderItemId_idx" ON "OrderItemSize"("businessId", "orderItemId");
ALTER TABLE "OrderItemSize" ADD CONSTRAINT "OrderItemSize_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItemSize" ADD CONSTRAINT "OrderItemSize_businessId_orderItemId_productId_fkey"
  FOREIGN KEY ("businessId", "orderItemId", "productId") REFERENCES "OrderItem"("businessId", "id", "productId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItemSize" ADD CONSTRAINT "OrderItemSize_businessId_productId_productSizeId_fkey"
  FOREIGN KEY ("businessId", "productId", "productSizeId") REFERENCES "ProductSize"("businessId", "productId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "OrderItemMeasurement" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "orderItemId" TEXT NOT NULL,
  "garmentNumber" INTEGER NOT NULL,
  "measurementUnit" "GarmentMeasurementUnit" NOT NULL,
  "chestCm" DECIMAL(5,2),
  "waistCm" DECIMAL(5,2),
  "hipCm" DECIMAL(5,2),
  "shoulderCm" DECIMAL(5,2),
  "sleeveLengthCm" DECIMAL(5,2),
  "garmentLengthCm" DECIMAL(5,2),
  "neckCm" DECIMAL(5,2),
  "inseamCm" DECIMAL(5,2),
  "thighCm" DECIMAL(5,2),
  "wristCm" DECIMAL(5,2),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderItemMeasurement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderItemMeasurement_garmentNumber_check" CHECK ("garmentNumber" > 0),
  CONSTRAINT "OrderItemMeasurement_has_value_check" CHECK (
    "chestCm" IS NOT NULL OR "waistCm" IS NOT NULL OR "hipCm" IS NOT NULL OR
    "shoulderCm" IS NOT NULL OR "sleeveLengthCm" IS NOT NULL OR "garmentLengthCm" IS NOT NULL OR
    "neckCm" IS NOT NULL OR "inseamCm" IS NOT NULL OR "thighCm" IS NOT NULL OR "wristCm" IS NOT NULL
  ),
  CONSTRAINT "OrderItemMeasurement_values_check" CHECK (
    ("chestCm" IS NULL OR ("chestCm" > 0 AND "chestCm" <= 300)) AND
    ("waistCm" IS NULL OR ("waistCm" > 0 AND "waistCm" <= 300)) AND
    ("hipCm" IS NULL OR ("hipCm" > 0 AND "hipCm" <= 300)) AND
    ("shoulderCm" IS NULL OR ("shoulderCm" > 0 AND "shoulderCm" <= 300)) AND
    ("sleeveLengthCm" IS NULL OR ("sleeveLengthCm" > 0 AND "sleeveLengthCm" <= 300)) AND
    ("garmentLengthCm" IS NULL OR ("garmentLengthCm" > 0 AND "garmentLengthCm" <= 300)) AND
    ("neckCm" IS NULL OR ("neckCm" > 0 AND "neckCm" <= 300)) AND
    ("inseamCm" IS NULL OR ("inseamCm" > 0 AND "inseamCm" <= 300)) AND
    ("thighCm" IS NULL OR ("thighCm" > 0 AND "thighCm" <= 300)) AND
    ("wristCm" IS NULL OR ("wristCm" > 0 AND "wristCm" <= 300))
  )
);
CREATE UNIQUE INDEX "OrderItemMeasurement_orderItemId_garmentNumber_key" ON "OrderItemMeasurement"("orderItemId", "garmentNumber");
CREATE INDEX "OrderItemMeasurement_businessId_orderItemId_idx" ON "OrderItemMeasurement"("businessId", "orderItemId");
ALTER TABLE "OrderItemMeasurement" ADD CONSTRAINT "OrderItemMeasurement_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItemMeasurement" ADD CONSTRAINT "OrderItemMeasurement_businessId_orderItemId_fkey"
  FOREIGN KEY ("businessId", "orderItemId") REFERENCES "OrderItem"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OrderItem" ADD COLUMN "sizingMethod" "OrderSizingMethod";

-- Give every pre-existing estimate a stable sequence number, preserving its timestamp/order.
ALTER TABLE "OrderMaterialEstimate" ADD COLUMN "revision" INTEGER;
WITH numbered AS (
  SELECT "id", row_number() OVER (
    PARTITION BY "businessId", "orderId" ORDER BY "estimatedAt", "id"
  )::INTEGER AS revision
  FROM "OrderMaterialEstimate"
)
UPDATE "OrderMaterialEstimate" e SET "revision" = numbered.revision
FROM numbered WHERE e."id" = numbered."id";
ALTER TABLE "OrderMaterialEstimate" ALTER COLUMN "revision" SET NOT NULL;
ALTER TABLE "OrderMaterialEstimate" ADD CONSTRAINT "OrderMaterialEstimate_revision_check" CHECK ("revision" > 0);
CREATE UNIQUE INDEX "OrderMaterialEstimate_businessId_id_key" ON "OrderMaterialEstimate"("businessId", "id");
CREATE UNIQUE INDEX "OrderMaterialEstimate_businessId_orderId_revision_key"
  ON "OrderMaterialEstimate"("businessId", "orderId", "revision");

-- Replace single-column estimate references with business- and revision-scoped FKs.
ALTER TABLE "OrderMaterialEstimate" DROP CONSTRAINT "OrderMaterialEstimate_orderId_fkey";
ALTER TABLE "OrderMaterialEstimate" ADD CONSTRAINT "OrderMaterialEstimate_businessId_orderId_fkey"
  FOREIGN KEY ("businessId", "orderId") REFERENCES "CustomerOrder"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "OrderMaterialEstimateItem_businessId_estimateId_id_key"
  ON "OrderMaterialEstimateItem"("businessId", "estimateId", "id");
CREATE UNIQUE INDEX "OrderMaterialEstimateItem_businessId_estimateId_id_productId_key"
  ON "OrderMaterialEstimateItem"("businessId", "estimateId", "id", "productId");
CREATE UNIQUE INDEX "OrderMaterialEstimateMaterial_businessId_estimateId_id_key"
  ON "OrderMaterialEstimateMaterial"("businessId", "estimateId", "id");

-- This exact candidate key was introduced by the earlier order-pricing
-- migration. Ensure it is present in this draft before the composite FK below;
-- IF NOT EXISTS makes the check safe when migrations are applied in order.
CREATE UNIQUE INDEX IF NOT EXISTS "OrderMaterialEstimate_businessId_orderId_id_key"
  ON "OrderMaterialEstimate"("businessId", "orderId", "id");

ALTER TABLE "OrderMaterialEstimateItem" DROP CONSTRAINT "OrderMaterialEstimateItem_estimateId_fkey";
ALTER TABLE "OrderMaterialEstimateItem" DROP CONSTRAINT "OrderMaterialEstimateItem_orderItemId_fkey";
ALTER TABLE "OrderMaterialEstimateItem" DROP CONSTRAINT "OrderMaterialEstimateItem_productId_fkey";
ALTER TABLE "OrderMaterialEstimateItem" ADD CONSTRAINT "OrderMaterialEstimateItem_businessId_orderId_estimateId_fkey"
  FOREIGN KEY ("businessId", "orderId", "estimateId") REFERENCES "OrderMaterialEstimate"("businessId", "orderId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateItem" ADD CONSTRAINT "OrderMaterialEstimateItem_businessId_orderId_orderItemId_fkey"
  FOREIGN KEY ("businessId", "orderId", "orderItemId", "productId") REFERENCES "OrderItem"("businessId", "orderId", "id", "productId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateItem" ADD CONSTRAINT "OrderMaterialEstimateItem_businessId_productId_fkey"
  FOREIGN KEY ("businessId", "productId") REFERENCES "Product"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OrderMaterialEstimateMaterial" DROP CONSTRAINT "OrderMaterialEstimateMaterial_estimateId_fkey";
ALTER TABLE "OrderMaterialEstimateMaterial" DROP CONSTRAINT "OrderMaterialEstimateMaterial_materialId_fkey";
ALTER TABLE "OrderMaterialEstimateMaterial" DROP CONSTRAINT "OrderMaterialEstimateMaterial_baseUnitId_fkey";
ALTER TABLE "OrderMaterialEstimateMaterial" ADD CONSTRAINT "OrderMaterialEstimateMaterial_businessId_estimateId_fkey"
  FOREIGN KEY ("businessId", "estimateId") REFERENCES "OrderMaterialEstimate"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateMaterial" ADD CONSTRAINT "OrderMaterialEstimateMaterial_businessId_materialId_fkey"
  FOREIGN KEY ("businessId", "materialId") REFERENCES "Material"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateMaterial" ADD CONSTRAINT "OrderMaterialEstimateMaterial_businessId_baseUnitId_fkey"
  FOREIGN KEY ("businessId", "baseUnitId") REFERENCES "UnitOfMeasure"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Add business/revision keys to existing aggregate requirement snapshots.
ALTER TABLE "OrderMaterialEstimateRequirement" ADD COLUMN "businessId" TEXT;
ALTER TABLE "OrderMaterialEstimateRequirement" ADD COLUMN "estimateId" TEXT;
UPDATE "OrderMaterialEstimateRequirement" r
SET "businessId" = ei."businessId", "estimateId" = ei."estimateId"
FROM "OrderMaterialEstimateItem" ei
WHERE ei."id" = r."estimateItemId";
ALTER TABLE "OrderMaterialEstimateRequirement" ALTER COLUMN "businessId" SET NOT NULL;
ALTER TABLE "OrderMaterialEstimateRequirement" ALTER COLUMN "estimateId" SET NOT NULL;
ALTER TABLE "OrderMaterialEstimateRequirement" ALTER COLUMN "quantityPerProduct" DROP NOT NULL;
ALTER TABLE "OrderMaterialEstimateRequirement" DROP CONSTRAINT "OrderMaterialEstimateRequirement_quantities_positive";
ALTER TABLE "OrderMaterialEstimateRequirement" ADD CONSTRAINT "OrderMaterialEstimateRequirement_quantities_check"
  CHECK (("quantityPerProduct" IS NULL OR "quantityPerProduct" > 0) AND "requiredQuantity" > 0);
CREATE INDEX "OrderMaterialEstimateRequirement_businessId_estimateId_materialEstimateId_idx"
  ON "OrderMaterialEstimateRequirement"("businessId", "estimateId", "materialEstimateId");
ALTER TABLE "OrderMaterialEstimateRequirement" DROP CONSTRAINT "OrderMaterialEstimateRequirement_estimateItemId_fkey";
ALTER TABLE "OrderMaterialEstimateRequirement" DROP CONSTRAINT "OrderMaterialEstimateRequirement_materialEstimateId_fkey";
ALTER TABLE "OrderMaterialEstimateRequirement" ADD CONSTRAINT "OrderMaterialEstimateRequirement_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateRequirement" ADD CONSTRAINT "OrderMaterialEstimateRequirement_businessId_estimateId_estimateItemId_fkey"
  FOREIGN KEY ("businessId", "estimateId", "estimateItemId") REFERENCES "OrderMaterialEstimateItem"("businessId", "estimateId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateRequirement" ADD CONSTRAINT "OrderMaterialEstimateRequirement_businessId_estimateId_materialEstimateId_fkey"
  FOREIGN KEY ("businessId", "estimateId", "materialEstimateId") REFERENCES "OrderMaterialEstimateMaterial"("businessId", "estimateId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OrderMaterialEstimateItem" ADD COLUMN "sizingMethodSnapshot" "OrderSizingMethod";

CREATE TABLE "OrderMaterialEstimateComponent" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "estimateId" TEXT NOT NULL,
  "estimateItemId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "materialEstimateId" TEXT NOT NULL,
  "productSizeId" TEXT,
  "sizingMethod" "OrderSizingMethod",
  "basis" "OrderMaterialEstimateBasis" NOT NULL,
  "sizeLabelSnapshot" VARCHAR(80),
  "garmentQuantity" INTEGER NOT NULL,
  "quantityPerGarment" DECIMAL(14,3) NOT NULL,
  "requiredQuantity" DECIMAL(14,3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderMaterialEstimateComponent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderMaterialEstimateComponent_values_check" CHECK (
    "garmentQuantity" > 0 AND "quantityPerGarment" > 0 AND "requiredQuantity" > 0
  ),
  CONSTRAINT "OrderMaterialEstimateComponent_basis_check" CHECK (
    ("basis" = 'STANDARD_SIZE_BOM' AND "sizingMethod" = 'STANDARD' AND "productSizeId" IS NOT NULL AND "sizeLabelSnapshot" IS NOT NULL) OR
    ("basis" = 'GENERAL_BOM' AND "sizingMethod" = 'CUSTOM' AND "productSizeId" IS NULL AND "sizeLabelSnapshot" IS NULL) OR
    ("basis" = 'LEGACY_GENERAL_BOM' AND "sizingMethod" IS NULL AND "productSizeId" IS NULL AND "sizeLabelSnapshot" IS NULL)
  )
);
CREATE INDEX "OrderMaterialEstimateComponent_businessId_estimateId_estimateItemId_idx"
  ON "OrderMaterialEstimateComponent"("businessId", "estimateId", "estimateItemId");
CREATE INDEX "OrderMaterialEstimateComponent_businessId_estimateId_materialEstimateId_idx"
  ON "OrderMaterialEstimateComponent"("businessId", "estimateId", "materialEstimateId");
ALTER TABLE "OrderMaterialEstimateComponent" ADD CONSTRAINT "OrderMaterialEstimateComponent_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateComponent" ADD CONSTRAINT "OrderMaterialEstimateComponent_businessId_estimateId_fkey"
  FOREIGN KEY ("businessId", "estimateId") REFERENCES "OrderMaterialEstimate"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateComponent" ADD CONSTRAINT "OrderMaterialEstimateComponent_businessId_estimateId_estimateItemId_productId_fkey"
  FOREIGN KEY ("businessId", "estimateId", "estimateItemId", "productId")
  REFERENCES "OrderMaterialEstimateItem"("businessId", "estimateId", "id", "productId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateComponent" ADD CONSTRAINT "OrderMaterialEstimateComponent_businessId_estimateId_materialEstimateId_fkey"
  FOREIGN KEY ("businessId", "estimateId", "materialEstimateId")
  REFERENCES "OrderMaterialEstimateMaterial"("businessId", "estimateId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateComponent" ADD CONSTRAINT "OrderMaterialEstimateComponent_businessId_productId_productSizeId_fkey"
  FOREIGN KEY ("businessId", "productId", "productSizeId")
  REFERENCES "ProductSize"("businessId", "productId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
