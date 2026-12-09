BEGIN;

CREATE TYPE "BusinessCodeType" AS ENUM (
  'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'PRODUCT', 'MATERIAL',
  'PURCHASE', 'ORDER', 'INVOICE', 'PRODUCTION_BATCH'
);

-- The shared counter uses BIGINT. Fail safely rather than truncate a legacy
-- numeric suffix that cannot be represented by the sequence column.
DO $$
DECLARE largest_suffix NUMERIC;
BEGIN
  WITH suffixes AS (
    SELECT substring("employeeCode" FROM '^EMP-([0-9]+)$')::NUMERIC AS n FROM "Employee"
    UNION ALL SELECT substring("sku" FROM '^PRD-([0-9]+)$')::NUMERIC FROM "Product" WHERE "sku" ~ '^PRD-[0-9]+$'
    UNION ALL SELECT substring("sku" FROM '^MAT-([0-9]+)$')::NUMERIC FROM "Material" WHERE "sku" ~ '^MAT-[0-9]+$'
    UNION ALL SELECT substring("purchaseNo" FROM '^PUR-([0-9]+)$')::NUMERIC FROM "Purchase" WHERE "purchaseNo" ~ '^PUR-[0-9]+$'
    UNION ALL SELECT substring("orderNo" FROM '^ORD-(?:[0-9]{4}-)?([0-9]+)$')::NUMERIC FROM "CustomerOrder" WHERE "orderNo" ~ '^ORD-(?:[0-9]{4}-)?[0-9]+$'
    UNION ALL SELECT substring("invoiceNo" FROM '^INV-([0-9]+)$')::NUMERIC FROM "Invoice" WHERE "invoiceNo" ~ '^INV-[0-9]+$'
    UNION ALL SELECT substring("batchNo" FROM '^(?:BAT-|BATCH-)(?:[0-9]{4}-)?([0-9]+)$')::NUMERIC FROM "ProductionBatch" WHERE "batchNo" ~ '^(?:BAT-|BATCH-)(?:[0-9]{4}-)?[0-9]+$'
  )
  SELECT MAX(n) INTO largest_suffix FROM suffixes;
  IF largest_suffix > 9223372036854775807::NUMERIC THEN
    RAISE EXCEPTION 'A historical business code exceeds the supported sequence range';
  END IF;
END $$;

-- Reuse the employee counter as the first type in one shared, typed sequence
-- table. Existing EMP sequence values remain intact.
ALTER TABLE "EmployeeCodeSequence" RENAME TO "BusinessCodeSequence";
ALTER TABLE "BusinessCodeSequence" RENAME CONSTRAINT "EmployeeCodeSequence_pkey" TO "BusinessCodeSequence_pkey";
ALTER TABLE "BusinessCodeSequence" RENAME CONSTRAINT "EmployeeCodeSequence_businessId_fkey" TO "BusinessCodeSequence_businessId_fkey";
ALTER TABLE "BusinessCodeSequence"
  ADD COLUMN "codeType" "BusinessCodeType" NOT NULL DEFAULT 'EMPLOYEE';
ALTER TABLE "BusinessCodeSequence" DROP CONSTRAINT "BusinessCodeSequence_pkey";
ALTER TABLE "BusinessCodeSequence"
  ADD CONSTRAINT "BusinessCodeSequence_pkey" PRIMARY KEY ("businessId", "codeType");
ALTER TABLE "BusinessCodeSequence" ALTER COLUMN "codeType" DROP DEFAULT;

ALTER TABLE "Customer" ADD COLUMN "customerCode" TEXT;
ALTER TABLE "Supplier" ADD COLUMN "supplierCode" TEXT;

-- Deterministic, business-scoped backfills. Existing product/material SKUs are
-- retained; only rows with no SKU receive generated codes.
WITH numbered AS (
  SELECT "id", "businessId",
         ROW_NUMBER() OVER (PARTITION BY "businessId" ORDER BY "createdAt", "id") AS n
  FROM "Customer"
)
UPDATE "Customer" c
SET "customerCode" = 'CUS-' || LPAD(n.n::TEXT, GREATEST(4, LENGTH(n.n::TEXT)), '0')
FROM numbered n WHERE c."id" = n."id";

WITH numbered AS (
  SELECT "id", "businessId",
         ROW_NUMBER() OVER (PARTITION BY "businessId" ORDER BY "createdAt", "id") AS n
  FROM "Supplier"
)
UPDATE "Supplier" s
SET "supplierCode" = 'SUP-' || LPAD(n.n::TEXT, GREATEST(4, LENGTH(n.n::TEXT)), '0')
FROM numbered n WHERE s."id" = n."id";

WITH existing AS (
  SELECT "businessId", COALESCE(MAX(substring("sku" FROM '^PRD-([0-9]+)$')::NUMERIC), 0) AS max_n
  FROM "Product" WHERE "sku" ~ '^PRD-[0-9]+$' GROUP BY "businessId"
), missing AS (
  SELECT p."id", p."businessId", COALESCE(e.max_n, 0) +
         ROW_NUMBER() OVER (PARTITION BY p."businessId" ORDER BY p."createdAt", p."id") AS n
  FROM "Product" p LEFT JOIN existing e ON e."businessId" = p."businessId"
  WHERE p."sku" IS NULL OR btrim(p."sku") = ''
)
UPDATE "Product" p
SET "sku" = 'PRD-' || LPAD(m.n::TEXT, GREATEST(4, LENGTH(m.n::TEXT)), '0')
FROM missing m WHERE p."id" = m."id";

WITH existing AS (
  SELECT "businessId", COALESCE(MAX(substring("sku" FROM '^MAT-([0-9]+)$')::NUMERIC), 0) AS max_n
  FROM "Material" WHERE "sku" ~ '^MAT-[0-9]+$' GROUP BY "businessId"
), missing AS (
  SELECT m."id", m."businessId", COALESCE(e.max_n, 0) +
         ROW_NUMBER() OVER (PARTITION BY m."businessId" ORDER BY m."createdAt", m."id") AS n
  FROM "Material" m LEFT JOIN existing e ON e."businessId" = m."businessId"
  WHERE m."sku" IS NULL OR btrim(m."sku") = ''
)
UPDATE "Material" m
SET "sku" = 'MAT-' || LPAD(missing.n::TEXT, GREATEST(4, LENGTH(missing.n::TEXT)), '0')
FROM missing WHERE m."id" = missing."id";

ALTER TABLE "Customer" ALTER COLUMN "customerCode" SET NOT NULL;
ALTER TABLE "Supplier" ALTER COLUMN "supplierCode" SET NOT NULL;
ALTER TABLE "Product" ALTER COLUMN "sku" SET NOT NULL;
ALTER TABLE "Material" ALTER COLUMN "sku" SET NOT NULL;

CREATE UNIQUE INDEX "Customer_businessId_customerCode_key" ON "Customer"("businessId", "customerCode");
CREATE UNIQUE INDEX "Supplier_businessId_supplierCode_key" ON "Supplier"("businessId", "supplierCode");

-- Initialize all counters from preserved historical codes. For year-bearing
-- order and batch formats, the final numeric segment seeds the next sequence.
WITH seeds AS (
  SELECT b."id" AS "businessId", 'EMPLOYEE'::"BusinessCodeType" AS "codeType",
         GREATEST(COALESCE(seq."lastValue", 0), COALESCE(MAX(substring(e."employeeCode" FROM '^EMP-([0-9]+)$')::NUMERIC), 0))::BIGINT AS last_value
  FROM "Business" b LEFT JOIN "BusinessCodeSequence" seq ON seq."businessId" = b."id" AND seq."codeType" = 'EMPLOYEE'
  LEFT JOIN "Employee" e ON e."businessId" = b."id" GROUP BY b."id", seq."lastValue"
  UNION ALL
  SELECT b."id", 'CUSTOMER'::"BusinessCodeType", COALESCE(MAX(substring(c."customerCode" FROM '^CUS-([0-9]+)$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "Customer" c ON c."businessId" = b."id" GROUP BY b."id"
  UNION ALL
  SELECT b."id", 'SUPPLIER'::"BusinessCodeType", COALESCE(MAX(substring(s."supplierCode" FROM '^SUP-([0-9]+)$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "Supplier" s ON s."businessId" = b."id" GROUP BY b."id"
  UNION ALL
  SELECT b."id", 'PRODUCT'::"BusinessCodeType", COALESCE(MAX(substring(p."sku" FROM '^PRD-([0-9]+)$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "Product" p ON p."businessId" = b."id" GROUP BY b."id"
  UNION ALL
  SELECT b."id", 'MATERIAL'::"BusinessCodeType", COALESCE(MAX(substring(m."sku" FROM '^MAT-([0-9]+)$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "Material" m ON m."businessId" = b."id" GROUP BY b."id"
  UNION ALL
  SELECT b."id", 'PURCHASE'::"BusinessCodeType", COALESCE(MAX(substring(p."purchaseNo" FROM '^PUR-([0-9]{1,9})$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "Purchase" p ON p."businessId" = b."id" GROUP BY b."id"
  UNION ALL
  SELECT b."id", 'ORDER'::"BusinessCodeType", COALESCE(MAX(substring(o."orderNo" FROM '^ORD-(?:[0-9]{4}-)?([0-9]+)$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "CustomerOrder" o ON o."businessId" = b."id" GROUP BY b."id"
  UNION ALL
  SELECT b."id", 'INVOICE'::"BusinessCodeType", COALESCE(MAX(substring(i."invoiceNo" FROM '^INV-([0-9]+)$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "Invoice" i ON i."businessId" = b."id" GROUP BY b."id"
  UNION ALL
  SELECT b."id", 'PRODUCTION_BATCH'::"BusinessCodeType", COALESCE(MAX(substring(pb."batchNo" FROM '^(?:BAT-|BATCH-)(?:[0-9]{4}-)?([0-9]+)$')::NUMERIC), 0)::BIGINT
  FROM "Business" b LEFT JOIN "ProductionBatch" pb ON pb."businessId" = b."id" GROUP BY b."id"
)
INSERT INTO "BusinessCodeSequence" ("businessId", "codeType", "lastValue")
SELECT "businessId", "codeType", last_value FROM seeds
ON CONFLICT ("businessId", "codeType") DO UPDATE
SET "lastValue" = GREATEST("BusinessCodeSequence"."lastValue", EXCLUDED."lastValue");

COMMIT;
