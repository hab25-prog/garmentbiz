import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { isPositiveSizeBomQuantity, parseOptionalSizeSortOrder } from "../src/features/products/utils/product-size-management.js";

test("size BOM quantities are validated as decimal strings to three places", () => {
  assert.equal(isPositiveSizeBomQuantity("0.001"), true);
  assert.equal(isPositiveSizeBomQuantity("12"), true);
  assert.equal(isPositiveSizeBomQuantity(" 1.250 "), true);
  assert.equal(isPositiveSizeBomQuantity("0"), false);
  assert.equal(isPositiveSizeBomQuantity("0.000"), false);
  assert.equal(isPositiveSizeBomQuantity("1.0000"), false);
  assert.equal(isPositiveSizeBomQuantity("1.2x"), false);
  assert.equal(isPositiveSizeBomQuantity("-1"), false);
});

test("size display order accepts only a non-negative 32-bit integer", () => {
  assert.equal(parseOptionalSizeSortOrder(""), undefined);
  assert.equal(parseOptionalSizeSortOrder("  "), undefined);
  assert.equal(parseOptionalSizeSortOrder("0"), 0);
  assert.equal(parseOptionalSizeSortOrder("15"), 15);
  assert.equal(parseOptionalSizeSortOrder("1.5"), null);
  assert.equal(parseOptionalSizeSortOrder("-1"), null);
  assert.equal(parseOptionalSizeSortOrder("2147483648"), null);
});

test("product size API methods match the product-scoped backend contracts", () => {
  const api = readFileSync(new URL("../src/features/products/api/products.api.ts", import.meta.url), "utf8");
  assert.match(api, /getSizeTemplates\(\): Promise<ProductSizeTemplate\[]>[\s\S]*?\/api\/products\/size-templates/);
  assert.match(api, /applySizeTemplate\([\s\S]*?\/sizes\/apply-template[\s\S]*?\{ templateId, entryIds \}/);
  assert.match(api, /getSizeRequirements\([\s\S]*?\/sizes\/\$\{encodeURIComponent\(sizeId\)\}\/material-requirements/);
  assert.match(api, /requirements: \[input\]/);
  assert.match(api, /quantityPerUnit \}\)/);
  assert.match(api, /encodeURIComponent\(requirementId\)/);
});

test("product size manager exposes role-gated controls, confirmation, statuses, and accessible modal semantics", () => {
  const component = readFileSync(new URL("../src/features/products/components/ProductSizesManager.tsx", import.meta.url), "utf8");
  assert.match(component, /role="dialog" aria-modal="true"/);
  assert.match(component, /if \(event\.key === "Escape"\)/);
  assert.match(component, /role="status"/);
  assert.match(component, /ConfirmationDialog/);
  assert.match(component, /confirmDeleteSize/);
  assert.match(component, /canManage &&/);
  assert.match(component, /inactive_size/);
  assert.match(component, /orderItemSizes/);
});

test("all newly introduced product size interface labels have Amharic entries", () => {
  const language = readFileSync(new URL("../src/app/providers/LanguageProvider.tsx", import.meta.url), "utf8");
  for (const key of ["Product sizes", "Configured sizes", "Add a custom size", "Apply a size template", "Size-specific material requirements", "Matching inactive size exists; it was left inactive."]) {
    assert.ok(language.includes(`"${key}"`), `Missing dictionary key ${key}`);
  }
});
