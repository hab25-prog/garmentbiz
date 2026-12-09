-- Global product-size reference templates. Applying entries copies their labels
-- into a business-owned ProductSize; no template relation is stored on products.
CREATE TABLE "ProductSizeTemplate" (
  "id" TEXT NOT NULL,
  "code" VARCHAR(50) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductSizeTemplate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductSizeTemplate_sortOrder_check" CHECK ("sortOrder" >= 0)
);
CREATE UNIQUE INDEX "ProductSizeTemplate_code_key"
  ON "ProductSizeTemplate"("code");
CREATE INDEX "ProductSizeTemplate_sortOrder_code_idx"
  ON "ProductSizeTemplate"("sortOrder", "code");

CREATE TABLE "ProductSizeTemplateEntry" (
  "id" TEXT NOT NULL,
  "templateId" TEXT NOT NULL,
  "label" VARCHAR(80) NOT NULL,
  "normalizedLabel" VARCHAR(80) NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProductSizeTemplateEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductSizeTemplateEntry_label_check" CHECK (
    length(btrim("label")) > 0 AND "normalizedLabel" = lower(btrim("label"))
  ),
  CONSTRAINT "ProductSizeTemplateEntry_sortOrder_check" CHECK ("sortOrder" >= 0)
);
CREATE UNIQUE INDEX "ProductSizeTemplateEntry_templateId_normalizedLabel_key"
  ON "ProductSizeTemplateEntry"("templateId", "normalizedLabel");
CREATE INDEX "ProductSizeTemplateEntry_templateId_sortOrder_idx"
  ON "ProductSizeTemplateEntry"("templateId", "sortOrder");
ALTER TABLE "ProductSizeTemplateEntry"
  ADD CONSTRAINT "ProductSizeTemplateEntry_templateId_fkey"
  FOREIGN KEY ("templateId") REFERENCES "ProductSizeTemplate"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "ProductSizeTemplate" ("id", "code", "name", "sortOrder", "createdAt", "updatedAt") VALUES
  ('size-template-adult-alpha', 'ADULT_ALPHA', 'Adult Alpha', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-template-trouser-waist', 'TROUSER_WAIST', 'Trouser Waist', 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-template-childrens-age', 'CHILDRENS_AGE', 'Children''s Age', 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-template-shoe-size', 'SHOE_SIZE', 'Shoe Size', 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

INSERT INTO "ProductSizeTemplateEntry" ("id", "templateId", "label", "normalizedLabel", "sortOrder", "createdAt", "updatedAt") VALUES
  ('size-entry-adult-alpha-xs', 'size-template-adult-alpha', 'XS', 'xs', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-adult-alpha-s', 'size-template-adult-alpha', 'S', 's', 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-adult-alpha-m', 'size-template-adult-alpha', 'M', 'm', 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-adult-alpha-l', 'size-template-adult-alpha', 'L', 'l', 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-adult-alpha-xl', 'size-template-adult-alpha', 'XL', 'xl', 5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-adult-alpha-xxl', 'size-template-adult-alpha', 'XXL', 'xxl', 6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-adult-alpha-xxxl', 'size-template-adult-alpha', 'XXXL', 'xxxl', 7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-trouser-waist-28', 'size-template-trouser-waist', '28', '28', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-trouser-waist-30', 'size-template-trouser-waist', '30', '30', 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-trouser-waist-32', 'size-template-trouser-waist', '32', '32', 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-trouser-waist-34', 'size-template-trouser-waist', '34', '34', 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-trouser-waist-36', 'size-template-trouser-waist', '36', '36', 5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-trouser-waist-38', 'size-template-trouser-waist', '38', '38', 6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-trouser-waist-40', 'size-template-trouser-waist', '40', '40', 7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-childrens-age-2', 'size-template-childrens-age', '2', '2', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-childrens-age-4', 'size-template-childrens-age', '4', '4', 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-childrens-age-6', 'size-template-childrens-age', '6', '6', 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-childrens-age-8', 'size-template-childrens-age', '8', '8', 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-childrens-age-10', 'size-template-childrens-age', '10', '10', 5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-childrens-age-12', 'size-template-childrens-age', '12', '12', 6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-childrens-age-14', 'size-template-childrens-age', '14', '14', 7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-shoe-size-36', 'size-template-shoe-size', '36', '36', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-shoe-size-37', 'size-template-shoe-size', '37', '37', 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-shoe-size-38', 'size-template-shoe-size', '38', '38', 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-shoe-size-39', 'size-template-shoe-size', '39', '39', 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-shoe-size-40', 'size-template-shoe-size', '40', '40', 5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-shoe-size-41', 'size-template-shoe-size', '41', '41', 6, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('size-entry-shoe-size-42', 'size-template-shoe-size', '42', '42', 7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
