# GarmentBiz first-demo audit

Inspection date: 2026-12-03. Scope: the checked-out source tree and local automated checks only. No database connection, SMTP send, deployment, or browser session was used. A green build is not an end-to-end workflow test.

## Feature audit

| Area | Frontend / backend connection | Authorization and isolation | Validation, states, tests, and remaining notes |
|---|---|---|---|
| Registration and login | `web/src/features/auth/pages/*` calls `/api/auth/*`; `api/src/modules/auth/*` creates accounts/business/OWNER membership and sessions. | Public registration/login; protected requests use auth and active membership middleware. | Passwords use Argon2id; verification gates login and refresh. Unit tests cover auth branches. Real SMTP delivery is not tested here. |
| Email verification | Verification link is generated in `api/src/modules/auth/email.service.ts`; frontend extracts fragment token and posts it in body. Resend endpoint exists. | Token hash, single-use consumption, expiry and CSRF are implemented. | Found and fixed a delivery-status gap: verification email now requires Nodemailer to report accepted recipient(s), not merely resolve `sendMail`. Tests cover recipient acceptance helper. SMTP provider acceptance still does not prove inbox delivery. |
| Sessions and password security | `auth.service.ts`, `auth.security.ts`, auth middleware and `AuthProvider.tsx`. | Access identity is membership-scoped; refresh rotation and CSRF are present. | Automated auth tests exist. No live browser/session expiry test was run. |
| Business registration/isolation | Registration creates business/default units/OWNER membership in a transaction. Business APIs derive scope from membership. | Shared membership middleware; business-scoped services and constraints are used throughout. | API suite exercises many mocked authorization cases. PostgreSQL integration tests were not run; current DB migration status was not checked. |
| Employees and invitations | Employee screens and employee APIs; invitation create/resend/revoke and public accept-invitation page/API are connected. | OWNER/ADMIN personnel controls, role assignment constraints, business scoping, invitation-token hashing and status checks. | Invitation and auth unit tests exist. No SMTP or real PostgreSQL concurrency test was run. |
| Customers | Customer page, API, receivables UI/API. | Business-scoped; receivables use financial role restrictions. | Forms, list and error/empty states exist; API tests are included in suite. No browser workflow was run. |
| Suppliers | Supplier page and API. | Business-scoped membership routes. | Search/forms and query states exist; no isolated supplier E2E run. |
| Materials and units | `MaterialsPage`, material/unit APIs; inventory references actual material base unit. | Business-scoped queries and unit ownership validation. | Forms and list states exist. Legacy unreferenced `web/src/components/Materials.tsx` still contains an old direct-fetch path with client-supplied business ID; it is not mounted by `App.tsx`, but should be removed or retired in a separate cleanup after confirming no external import. |
| Products and BOM | Product page/API and product material requirement services. | Business-scoped. | BOM supports per-product material quantity per unit. It does not model per-garment-size fabric use or order size breakdown. |
| Purchases | Purchase pages/forms call purchase endpoints. | Business-scoped; receiving controls stock effects. | Draft/receive behavior and tests exist. Receiving, not order creation, changes inventory. Real DB receiving path not exercised in this audit. |
| Inventory and FIFO | Inventory operations/balance UI calls inventory APIs; purchase receive creates layers/movements; production issue/return/waste flows are separate. | Business scope and role checks for adjustments; cost visibility is restricted. | Quantity is movement-derived; valuation uses FIFO layers. Page states exist. No real PostgreSQL FIFO transaction test was run in this task. |
| Orders and pricing | Order pages and order detail integrate BOM estimates, pricing, invoice, and production progress. | Business-scoped; minimum selling price mutation is OWNER-only; manager price restrictions are enforced on backend. | Lifecycle and estimate tests exist. Size-specific planning is not supported yet. |
| Production and usage | Batch list/detail includes material issue, reconcile, progress and cost-sheet UI. | Business-scoped; employee response is sanitized by role. | Stage 4 lifecycle and actual usage aggregation exist. Material usage costs use usage records; cost sheet is not added a second time. No end-to-end production workflow run. |
| Invoices and payments | Billing workspace and order invoice panel call invoice/payment endpoints. | Financial reads/writes require authorized roles; business-scoped. | Decimal calculations, idempotency, partial payments, history and receivables are implemented. Browser retry scenarios were not run. |
| Expenses | Expenses page, filters, details/audit, create/edit/void flows call expense APIs. | OWNER/ADMIN/ACCOUNTANT manage; MANAGER reads; business-scoped. | Idempotent create retry storage and append-only audit exist. Reports exclude voided rows. Tests are API-focused; browser storage behavior has not been manually exercised in this pass. |
| Dashboard and reports | Dashboard and Reports call dedicated aggregation endpoints, not paginated-list totals. | Operational and financial permissions are separated; inventory valuation checks cost permission. | Sales receipts, purchases, production cost and operating expenses remain distinct. No net-profit claim. API tests/build passed below; no live data or browser check. |
| Settings and language | Settings updates the authenticated user's language preference via API; provider loads/saves `en`/`am`. | User may update only their own preference. | English/Amharic dictionaries and audit script exist. UI language is supported for translated keys; arbitrary server/user text is not translated. |
| Navigation and UI | `App.tsx` uses existing active-page state and React Router only for public/app route boundary. | Feature pages and backend remain authoritative. | This pass connected Low Stock, Material Usage, Production Costing, and Salaries sidebar entries to their existing feature views. Shared native select styling was added. No browser/responsive visual test was performed. |
| Deployment and metadata | Vite builds static HTML; initial HTML contains Open Graph/Twitter metadata and public preview assets. | No deployment service contacted. | Production domain, deployed host configuration, API URL, CORS origins, database and SMTP deployment variables remain externally configured/verified. Absolute canonical and social image URLs cannot be finalized without the production domain. |

## Severity summary

### Critical

- None confirmed in the inspected code changes during this stabilization pass.

### High

- Verification mail could be reported as sent when Nodemailer completed without throwing but did not accept the recipient. Fixed in `api/src/modules/auth/email.service.ts`; a regression test now covers accepted/rejected results.
- Four visible navigation entries opened a generic “Module under development” placeholder despite corresponding implemented screens. Fixed in `web/src/App.tsx` and feature pages.

### Medium

- Product-specific garment-size consumption and size quantities per order item are not supported. A database-backed design is proposed below; no schema or migration is changed pending explicit review.
- Production social metadata cannot be fully valid until the domain is supplied. Current relative image path is fine for local preview but not a production absolute URL.
- SMTP success means provider acceptance only; no provider delivery receipt is configured or claimed.

### Low

- The unmounted legacy `web/src/components/Materials.tsx` directly fetches with a business ID from Vite config. It is not connected by current `App.tsx`, but leaving a second stale implementation can confuse future maintenance.
- No browser/mobile manual pass was possible in this task. Responsive behavior remains unverified visually.

## Order sizes and fabric use: proposed additive schema

Current source has `ProductMaterialRequirement.quantityPerUnit` and `OrderItem.quantity`, but no size configuration or per-order size breakdown. Product BOM values are not universal size values. The design below snapshots order requirements so later configuration edits cannot rewrite prior orders/estimates. A direct measurement becomes a one-row `DIRECT` breakdown; configured sizes use `ProductSize` and per-material consumption. The estimate service must use the order snapshot when present and retain current BOM behavior for legacy items. Inventory is still only issued during production.

The migration needs a reviewed data preflight because `OrderItem` currently has no `businessId`. The SQL below checks existing order/product tenant consistency, derives `OrderItem.businessId` from its order, and adds business-composite references for new records. Any preflight mismatch aborts the transaction before constraints are installed. No historical order-size data is fabricated.

### Complete proposed migration SQL (draft only; not created/applied)

```sql
BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "OrderItem" oi
    JOIN "CustomerOrder" o ON o."id" = oi."orderId"
    JOIN "Product" p ON p."id" = oi."productId"
    WHERE o."businessId" <> p."businessId"
  ) THEN
    RAISE EXCEPTION 'Cannot add size planning: an order item references a product from another business';
  END IF;
END $$;

ALTER TABLE "Product" ADD CONSTRAINT "Product_businessId_id_key" UNIQUE ("businessId", "id");
ALTER TABLE "Material" ADD CONSTRAINT "Material_businessId_id_key" UNIQUE ("businessId", "id");
ALTER TABLE "OrderItem" ADD COLUMN "businessId" TEXT;
UPDATE "OrderItem" oi SET "businessId" = o."businessId"
FROM "CustomerOrder" o WHERE o."id" = oi."orderId";
ALTER TABLE "OrderItem" ALTER COLUMN "businessId" SET NOT NULL;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_businessId_id_key" UNIQUE ("businessId", "id");
ALTER TABLE "OrderItem" DROP CONSTRAINT "OrderItem_orderId_fkey";
ALTER TABLE "OrderItem" DROP CONSTRAINT "OrderItem_productId_fkey";
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_business_order_fkey"
  FOREIGN KEY ("businessId", "orderId") REFERENCES "CustomerOrder"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_business_product_fkey"
  FOREIGN KEY ("businessId", "productId") REFERENCES "Product"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ProductSize" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "code" VARCHAR(32) NOT NULL,
  "name" VARCHAR(64) NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductSize_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductSize_business_product_fkey" FOREIGN KEY ("businessId", "productId")
    REFERENCES "Product"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductSize_code_check" CHECK (length(trim("code")) > 0),
  CONSTRAINT "ProductSize_name_check" CHECK (length(trim("name")) > 0),
  CONSTRAINT "ProductSize_business_product_code_key" UNIQUE ("businessId", "productId", "code"),
  CONSTRAINT "ProductSize_business_product_id_key" UNIQUE ("businessId", "productId", "id")
);
CREATE INDEX "ProductSize_businessId_productId_isActive_idx" ON "ProductSize"("businessId", "productId", "isActive");

CREATE TABLE "ProductSizeMaterialRequirement" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "productSizeId" TEXT NOT NULL,
  "materialId" TEXT NOT NULL,
  "quantityPerUnit" DECIMAL(14,3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductSizeMaterialRequirement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductSizeMaterialRequirement_size_fkey" FOREIGN KEY ("businessId", "productId", "productSizeId")
    REFERENCES "ProductSize"("businessId", "productId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductSizeMaterialRequirement_material_fkey" FOREIGN KEY ("businessId", "materialId")
    REFERENCES "Material"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ProductSizeMaterialRequirement_quantity_check" CHECK ("quantityPerUnit" > 0),
  CONSTRAINT "ProductSizeMaterialRequirement_size_material_key" UNIQUE ("productSizeId", "materialId")
);
CREATE INDEX "ProductSizeMaterialRequirement_businessId_productId_idx" ON "ProductSizeMaterialRequirement"("businessId", "productId");
CREATE INDEX "ProductSizeMaterialRequirement_businessId_materialId_idx" ON "ProductSizeMaterialRequirement"("businessId", "materialId");

CREATE TABLE "OrderItemSizeSnapshot" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "orderItemId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "productSizeId" TEXT,
  "sizeCodeSnapshot" VARCHAR(32) NOT NULL,
  "sizeNameSnapshot" VARCHAR(64) NOT NULL,
  "consumptionMode" VARCHAR(16) NOT NULL,
  "quantity" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderItemSizeSnapshot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderItemSizeSnapshot_order_item_fkey" FOREIGN KEY ("businessId", "orderItemId")
    REFERENCES "OrderItem"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrderItemSizeSnapshot_business_id_key" UNIQUE ("businessId", "id"),
  CONSTRAINT "OrderItemSizeSnapshot_product_size_fkey" FOREIGN KEY ("businessId", "productId", "productSizeId")
    REFERENCES "ProductSize"("businessId", "productId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrderItemSizeSnapshot_mode_check" CHECK (
    ("consumptionMode" = 'CONFIGURED' AND "productSizeId" IS NOT NULL)
    OR ("consumptionMode" = 'DIRECT' AND "productSizeId" IS NULL)
  ),
  CONSTRAINT "OrderItemSizeSnapshot_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "OrderItemSizeSnapshot_code_check" CHECK (length(trim("sizeCodeSnapshot")) > 0),
  CONSTRAINT "OrderItemSizeSnapshot_name_check" CHECK (length(trim("sizeNameSnapshot")) > 0),
  CONSTRAINT "OrderItemSizeSnapshot_item_size_key" UNIQUE ("orderItemId", "sizeCodeSnapshot")
);
CREATE INDEX "OrderItemSizeSnapshot_businessId_orderItemId_idx" ON "OrderItemSizeSnapshot"("businessId", "orderItemId");

CREATE TABLE "OrderItemSizeMaterialSnapshot" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "sizeSnapshotId" TEXT NOT NULL,
  "materialId" TEXT NOT NULL,
  "materialNameSnapshot" VARCHAR(160) NOT NULL,
  "baseUnitCodeSnapshot" VARCHAR(32) NOT NULL,
  "quantityPerUnit" DECIMAL(14,3) NOT NULL,
  "requiredQuantity" DECIMAL(14,3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderItemSizeMaterialSnapshot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderItemSizeMaterialSnapshot_size_fkey" FOREIGN KEY ("businessId", "sizeSnapshotId")
    REFERENCES "OrderItemSizeSnapshot"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrderItemSizeMaterialSnapshot_material_fkey" FOREIGN KEY ("businessId", "materialId")
    REFERENCES "Material"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrderItemSizeMaterialSnapshot_quantity_check" CHECK ("quantityPerUnit" > 0 AND "requiredQuantity" > 0),
  CONSTRAINT "OrderItemSizeMaterialSnapshot_material_name_check" CHECK (length(trim("materialNameSnapshot")) > 0),
  CONSTRAINT "OrderItemSizeMaterialSnapshot_unit_code_check" CHECK (length(trim("baseUnitCodeSnapshot")) > 0),
  CONSTRAINT "OrderItemSizeMaterialSnapshot_size_material_key" UNIQUE ("sizeSnapshotId", "materialId")
);
CREATE INDEX "OrderItemSizeMaterialSnapshot_businessId_materialId_idx" ON "OrderItemSizeMaterialSnapshot"("businessId", "materialId");

COMMIT;
```

This is a proposal for schema review, not an applied or generated migration. Before authorizing it, review the composite foreign-key changes and confirm the order item/product consistency preflight passes on the target database. API work must additionally enforce that the sum of size quantities equals the order item quantity and that each material is business-owned. A later implementation should create the order, item, and snapshots atomically; estimate snapshots should consume these rows without changing actual production issuance/costing.
