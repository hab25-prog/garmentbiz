-- Preserve missing size-specific BOMs in immutable estimate history.
CREATE TABLE "OrderMaterialEstimateMissingSizeBom" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "estimateId" TEXT NOT NULL,
  "estimateItemId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "productSizeId" TEXT NOT NULL,
  "sizeLabelSnapshot" VARCHAR(80) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderMaterialEstimateMissingSizeBom_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EstimateMissingSizeBom_item_size_key"
  ON "OrderMaterialEstimateMissingSizeBom"("estimateItemId", "productSizeId");
CREATE INDEX "EstimateMissingSizeBom_est_item_idx"
  ON "OrderMaterialEstimateMissingSizeBom"("businessId", "estimateId", "estimateItemId");
CREATE INDEX "EstimateMissingSizeBom_size_idx"
  ON "OrderMaterialEstimateMissingSizeBom"("businessId", "productId", "productSizeId");

ALTER TABLE "OrderMaterialEstimateMissingSizeBom"
  ADD CONSTRAINT "EstimateMissingSizeBom_business_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateMissingSizeBom"
  ADD CONSTRAINT "EstimateMissingSizeBom_item_fkey"
  FOREIGN KEY ("businessId", "estimateId", "estimateItemId", "productId")
  REFERENCES "OrderMaterialEstimateItem"("businessId", "estimateId", "id", "productId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMaterialEstimateMissingSizeBom"
  ADD CONSTRAINT "EstimateMissingSizeBom_size_fkey"
  FOREIGN KEY ("businessId", "productId", "productSizeId")
  REFERENCES "ProductSize"("businessId", "productId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
