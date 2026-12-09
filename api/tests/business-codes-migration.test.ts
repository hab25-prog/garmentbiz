import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const migrationPath = new URL("../prisma/migrations/20261208120000_system_business_code_generation/migration.sql", import.meta.url);

test("business-code migration preserves existing values and adds business-scoped uniqueness", async () => {
  const sql = await readFile(migrationPath, "utf8");
  const executableSql = sql.replace(/--.*$/gm, "");
  assert.match(sql, /ALTER TABLE "EmployeeCodeSequence" RENAME TO "BusinessCodeSequence"/);
  assert.match(sql, /CREATE UNIQUE INDEX "Customer_businessId_customerCode_key"/);
  assert.match(sql, /CREATE UNIQUE INDEX "Supplier_businessId_supplierCode_key"/);
  assert.match(sql, /ALTER TABLE "Product" ALTER COLUMN "sku" SET NOT NULL/);
  assert.match(sql, /ALTER TABLE "Material" ALTER COLUMN "sku" SET NOT NULL/);
  assert.match(sql, /WHERE p\."sku" IS NULL OR btrim\(p\."sku"\) = ''/);
  assert.match(sql, /WHERE m\."sku" IS NULL OR btrim\(m\."sku"\) = ''/);
  assert.match(sql, /PARTITION BY "businessId" ORDER BY "createdAt", "id"/);
  assert.doesNotMatch(executableSql, /\b(?:DROP TABLE|TRUNCATE|DELETE FROM)\b/i);
  assert.doesNotMatch(executableSql, /UPDATE "Purchase"[\s\S]*SET "purchaseNo"/);
  assert.doesNotMatch(executableSql, /UPDATE "CustomerOrder"[\s\S]*SET "orderNo"/);
  assert.doesNotMatch(executableSql, /UPDATE "Invoice"[\s\S]*SET "invoiceNo"/);
  assert.doesNotMatch(executableSql, /UPDATE "ProductionBatch"[\s\S]*SET "batchNo"/);
});
