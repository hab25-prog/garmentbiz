-- Add the saved order-size reference omitted when missing-size BOM snapshots
-- were first introduced. Backfill historical rows before enforcing NOT NULL.
ALTER TABLE "OrderMaterialEstimateMissingSizeBom"
  ADD COLUMN "orderItemSizeId" TEXT;

UPDATE "OrderMaterialEstimateMissingSizeBom" AS missing
SET "orderItemSizeId" = order_size."id"
FROM "OrderMaterialEstimateItem" AS estimate_item
JOIN "OrderItemSize" AS order_size
  ON order_size."businessId" = estimate_item."businessId"
 AND order_size."orderItemId" = estimate_item."orderItemId"
 AND order_size."productId" = estimate_item."productId"
WHERE missing."estimateItemId" = estimate_item."id"
  AND missing."businessId" = estimate_item."businessId"
  AND missing."productId" = estimate_item."productId"
  AND order_size."productSizeId" = missing."productSizeId";

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "OrderMaterialEstimateMissingSizeBom"
    WHERE "orderItemSizeId" IS NULL
  ) THEN
    RAISE EXCEPTION 'Could not map every missing-size BOM snapshot to a saved order item size';
  END IF;
END
$$;

ALTER TABLE "OrderMaterialEstimateMissingSizeBom"
  ALTER COLUMN "orderItemSizeId" SET NOT NULL;
