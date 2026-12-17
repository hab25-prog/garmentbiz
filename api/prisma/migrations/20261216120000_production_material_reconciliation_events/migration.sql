BEGIN;

-- New references use the existing business-scoped allocator. No sequence rows
-- or historical issue references need to be backfilled.
ALTER TYPE "BusinessCodeType" ADD VALUE 'PRODUCTION_MATERIAL_ISSUE';

-- Add nullable issuance snapshots so every existing usage row remains intact
-- and retains its recordedAt/aggregate reconciliation meaning.
ALTER TABLE "ProductionMaterialUsage"
  ADD COLUMN "issueReference" VARCHAR(32),
  ADD COLUMN "idempotencyKey" VARCHAR(128),
  ADD COLUMN "requestHash" VARCHAR(64),
  ADD COLUMN "issuedByMembershipId" TEXT,
  ADD COLUMN "issuedAt" TIMESTAMP(3),
  ADD COLUMN "unitNameSnapshot" VARCHAR(80),
  ADD COLUMN "unitCodeSnapshot" VARCHAR(32),
  ADD COLUMN "issuedValue" DECIMAL(14,2);

ALTER TABLE "ProductionMaterialUsage"
  ADD CONSTRAINT "ProductionMaterialUsage_new_issue_snapshot_check"
  CHECK (
    (
      "issueReference" IS NULL
      AND "idempotencyKey" IS NULL
      AND "requestHash" IS NULL
      AND "issuedByMembershipId" IS NULL
      AND "issuedAt" IS NULL
      AND "unitNameSnapshot" IS NULL
      AND "unitCodeSnapshot" IS NULL
      AND "issuedValue" IS NULL
    )
    OR
    (
      "issueReference" IS NOT NULL AND length("issueReference") > 0
      AND "idempotencyKey" IS NOT NULL AND length(btrim("idempotencyKey")) BETWEEN 1 AND 128
      AND "requestHash" ~ '^[0-9a-f]{64}$'
      AND "issuedByMembershipId" IS NOT NULL
      AND "issuedAt" IS NOT NULL
      AND "unitNameSnapshot" IS NOT NULL AND length(btrim("unitNameSnapshot")) > 0
      AND "unitCodeSnapshot" IS NOT NULL AND length(btrim("unitCodeSnapshot")) > 0
      AND "issuedValue" IS NOT NULL AND "issuedValue" >= 0
      AND "issuedQuantity" > 0
      AND "consumedQuantity" >= 0
      AND "returnedQuantity" >= 0
      AND "wastedQuantity" >= 0
      AND "unitCostSnapshot" >= 0
      AND "totalCost" >= 0
    )
  ),
  ADD CONSTRAINT "ProductionMaterialUsage_issuedValue_check"
  CHECK ("issuedValue" IS NULL OR "issuedValue" >= 0);

-- Composite keys make new event links enforce business/issue identity.
-- Membership already has a unique (businessId, id) key in the established
-- schema, so the actor foreign keys reuse that existing target.
CREATE UNIQUE INDEX "ProductionMaterialUsage_business_id_key" ON "ProductionMaterialUsage"("businessId", "id");
CREATE UNIQUE INDEX "MaterialCostAllocation_business_issue_id_key"
  ON "MaterialCostAllocation"("businessId", "productionMaterialUsageId", "id");

CREATE UNIQUE INDEX "ProductionMaterialUsage_business_issueReference_key"
  ON "ProductionMaterialUsage"("businessId", "issueReference");
CREATE UNIQUE INDEX "ProductionMaterialUsage_business_idempotencyKey_key"
  ON "ProductionMaterialUsage"("businessId", "idempotencyKey");

ALTER TABLE "ProductionMaterialUsage"
  ADD CONSTRAINT "ProductionMaterialUsage_issuedByMembership_fkey"
  FOREIGN KEY ("businessId", "issuedByMembershipId")
  REFERENCES "Membership"("businessId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ProductionMaterialReconciliationEvent" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "productionMaterialUsageId" TEXT NOT NULL,
  "actorMembershipId" TEXT NOT NULL,
  "idempotencyKey" VARCHAR(128) NOT NULL,
  "requestHash" VARCHAR(64) NOT NULL,
  "consumedQuantity" DECIMAL(14,3) NOT NULL,
  "returnedQuantity" DECIMAL(14,3) NOT NULL,
  "wastedQuantity" DECIMAL(14,3) NOT NULL,
  "notes" TEXT,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductionMaterialReconciliationEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductionMaterialReconciliationEvent_quantity_check"
    CHECK ("consumedQuantity" >= 0 AND "returnedQuantity" >= 0 AND "wastedQuantity" >= 0
      AND ("consumedQuantity" + "returnedQuantity" + "wastedQuantity") > 0)
);

CREATE UNIQUE INDEX "ProductionMaterialReconciliationEvent_business_issue_id_key"
  ON "ProductionMaterialReconciliationEvent"("businessId", "productionMaterialUsageId", "id");
CREATE UNIQUE INDEX "ProductionMaterialReconciliationEvent_biz_idempotency_key"
  ON "ProductionMaterialReconciliationEvent"("businessId", "idempotencyKey");
CREATE INDEX "ProductionMaterialReconciliationEvent_issue_recorded_idx"
  ON "ProductionMaterialReconciliationEvent"("businessId", "productionMaterialUsageId", "recordedAt");

ALTER TABLE "ProductionMaterialReconciliationEvent"
  ADD CONSTRAINT "ProductionMaterialReconciliationEvent_business_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProductionMaterialReconciliationEvent_issue_fkey"
  FOREIGN KEY ("businessId", "productionMaterialUsageId")
  REFERENCES "ProductionMaterialUsage"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProductionMaterialReconciliationEvent_actor_fkey"
  FOREIGN KEY ("businessId", "actorMembershipId")
  REFERENCES "Membership"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ProductionMaterialReconciliationAllocation" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "productionMaterialUsageId" TEXT NOT NULL,
  "reconciliationEventId" TEXT NOT NULL,
  "materialCostAllocationId" TEXT NOT NULL,
  "consumedQuantity" DECIMAL(14,3) NOT NULL,
  "returnedQuantity" DECIMAL(14,3) NOT NULL,
  "wastedQuantity" DECIMAL(14,3) NOT NULL,
  "unitCostSnapshot" DECIMAL(14,2) NOT NULL,
  CONSTRAINT "ProductionMaterialReconciliationAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductionMaterialReconciliationAllocation_quantity_check"
    CHECK ("consumedQuantity" >= 0 AND "returnedQuantity" >= 0 AND "wastedQuantity" >= 0
      AND "unitCostSnapshot" >= 0
      AND ("consumedQuantity" + "returnedQuantity" + "wastedQuantity") > 0)
);

CREATE UNIQUE INDEX "ProductionMaterialReconciliationAllocation_event_allocation_key"
  ON "ProductionMaterialReconciliationAllocation"("reconciliationEventId", "materialCostAllocationId");
CREATE INDEX "ProductionMaterialReconciliationAllocation_issue_idx"
  ON "ProductionMaterialReconciliationAllocation"("businessId", "productionMaterialUsageId");

ALTER TABLE "ProductionMaterialReconciliationAllocation"
  ADD CONSTRAINT "ProductionMaterialReconciliationAllocation_event_fkey"
  FOREIGN KEY ("businessId", "productionMaterialUsageId", "reconciliationEventId")
  REFERENCES "ProductionMaterialReconciliationEvent"("businessId", "productionMaterialUsageId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ProductionMaterialReconciliationAllocation_issueAllocation_fkey"
  FOREIGN KEY ("businessId", "productionMaterialUsageId", "materialCostAllocationId")
  REFERENCES "MaterialCostAllocation"("businessId", "productionMaterialUsageId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reconciliation history is append-only. Inserts are allowed; updates/deletes
-- are rejected for every application path using these tables.
CREATE OR REPLACE FUNCTION "reject_production_reconciliation_mutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Production reconciliation history is append-only'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "ProductionMaterialReconciliationEvent_append_only"
  BEFORE UPDATE OR DELETE ON "ProductionMaterialReconciliationEvent"
  FOR EACH ROW EXECUTE FUNCTION "reject_production_reconciliation_mutation"();

CREATE TRIGGER "ProductionMaterialReconciliationAllocation_append_only"
  BEFORE UPDATE OR DELETE ON "ProductionMaterialReconciliationAllocation"
  FOR EACH ROW EXECUTE FUNCTION "reject_production_reconciliation_mutation"();

CREATE TRIGGER "ProductionMaterialReconciliationEvent_no_truncate"
  BEFORE TRUNCATE ON "ProductionMaterialReconciliationEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_production_reconciliation_mutation"();

CREATE TRIGGER "ProductionMaterialReconciliationAllocation_no_truncate"
  BEFORE TRUNCATE ON "ProductionMaterialReconciliationAllocation"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_production_reconciliation_mutation"();

COMMIT;
