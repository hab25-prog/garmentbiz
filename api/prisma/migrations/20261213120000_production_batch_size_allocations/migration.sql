-- Additive production batch size allocation support. Existing batches are intentionally not backfilled.

CREATE UNIQUE INDEX "OrderItemSize_business_item_product_size_key"
  ON "OrderItemSize"("businessId", "orderItemId", "productId", "productSizeId");

CREATE UNIQUE INDEX "OrderItemSize_business_id_item_product_size_key"
  ON "OrderItemSize"("businessId", "id", "orderItemId", "productId", "productSizeId");

CREATE UNIQUE INDEX "ProductionBatch_business_order_item_id_key"
  ON "ProductionBatch"("businessId", "orderId", "orderItemId", "id");

CREATE TABLE "ProductionBatchSizeAllocation" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "productionBatchId" TEXT NOT NULL,
  "orderItemId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "orderItemSizeId" TEXT NOT NULL,
  "productSizeId" TEXT NOT NULL,
  "sizeLabelSnapshot" VARCHAR(80) NOT NULL,
  "quantity" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ProductionBatchSizeAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductionBatchSizeAllocation_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "ProductionBatchSizeAllocation_sizeLabelSnapshot_check" CHECK (length(btrim("sizeLabelSnapshot")) > 0)
);

CREATE UNIQUE INDEX "ProductionBatchSizeAllocation_batch_size_key"
  ON "ProductionBatchSizeAllocation"("businessId", "productionBatchId", "productSizeId");
CREATE INDEX "ProductionBatchSizeAllocation_business_batch_idx"
  ON "ProductionBatchSizeAllocation"("businessId", "productionBatchId");
CREATE INDEX "ProductionBatchSizeAllocation_business_item_size_idx"
  ON "ProductionBatchSizeAllocation"("businessId", "orderItemId", "productSizeId");

ALTER TABLE "ProductionBatchSizeAllocation"
  ADD CONSTRAINT "ProductionBatchSizeAllocation_batch_fkey"
  FOREIGN KEY ("businessId", "orderId", "orderItemId", "productionBatchId")
  REFERENCES "ProductionBatch"("businessId", "orderId", "orderItemId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProductionBatchSizeAllocation"
  ADD CONSTRAINT "ProductionBatchSizeAllocation_order_item_fkey"
  FOREIGN KEY ("businessId", "orderId", "orderItemId", "productId")
  REFERENCES "OrderItem"("businessId", "orderId", "id", "productId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ProductionBatchSizeAllocation"
  ADD CONSTRAINT "ProductionBatchSizeAllocation_order_item_size_fkey"
  FOREIGN KEY ("businessId", "orderItemSizeId", "orderItemId", "productId", "productSizeId")
  REFERENCES "OrderItemSize"("businessId", "id", "orderItemId", "productId", "productSizeId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
