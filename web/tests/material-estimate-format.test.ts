import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { formatEstimateDecimal, formatEstimateEtb, getEstimateComponentDisplay, getEstimateMissingSizeLabel, isPositiveEstimateDecimal } from "../src/features/orders/utils/material-estimate-format.js";
import type { OrderMaterialEstimateComponentSnapshot, OrderMaterialEstimateMissingSizeBomSnapshot, OrderMaterialEstimateSummary } from "../src/features/orders/types/orders.types.js";

test("formats estimate decimals by grouping text without losing precision", () => {
  assert.equal(formatEstimateDecimal("123456789012345.678"), "123,456,789,012,345.678");
  assert.equal(formatEstimateDecimal("0.000000000000000001"), "0.000000000000000001");
  assert.equal(formatEstimateDecimal("-1234.50"), "-1,234.50");
  assert.equal(formatEstimateDecimal(null), "—");
  assert.equal(formatEstimateDecimal("not-a-decimal"), "—");
});

test("adds ETB display prefix without numeric conversion", () => {
  assert.equal(formatEstimateEtb("999999999999.99"), "ETB 999,999,999,999.99");
  assert.equal(formatEstimateEtb("30"), "ETB 30.00");
  assert.equal(formatEstimateEtb("30.5"), "ETB 30.50");
  assert.equal(formatEstimateEtb("30.25"), "ETB 30.25");
  assert.equal(formatEstimateEtb("999999999999999999999999999999.1"), "ETB 999,999,999,999,999,999,999,999,999,999.10");
  assert.equal(formatEstimateEtb("999.995"), "ETB 1,000.00");
  assert.equal(formatEstimateEtb(null), "—");
});

test("INCOMPLETE estimate status is present in English and Amharic", () => {
  const provider = readFileSync(new URL("../src/app/providers/LanguageProvider.tsx", import.meta.url), "utf8");
  const component = readFileSync(new URL("../src/features/orders/components/OrderMaterialCostEstimate.tsx", import.meta.url), "utf8");
  assert.match(provider, /INCOMPLETE:\s*"ያልተሟላ"/);
  assert.match(provider, /Object\.keys\(amharic\)\.map\(\(key\) => \[key, key\]\)/);
  assert.match(component, /translateCurrent\(estimate\.status\)/);
});

test("estimate material names have safe wrapping styles", () => {
  const css = readFileSync(new URL("../src/features/orders/components/order-material-estimate.css", import.meta.url), "utf8");
  assert.match(css, /\.estimate-material>header>div>strong[^}]*overflow-wrap:anywhere/);
  assert.match(css, /\.estimate-component-heading>strong[^}]*word-break:break-word/);
});

test("checks shortage quantities exactly from decimal strings", () => {
  assert.equal(isPositiveEstimateDecimal("0.000"), false);
  assert.equal(isPositiveEstimateDecimal("000.001"), true);
  assert.equal(isPositiveEstimateDecimal("100000000000000000000.000"), true);
  assert.equal(isPositiveEstimateDecimal("-1"), false);
  assert.equal(isPositiveEstimateDecimal("invalid"), false);
});

test("component display preserves STANDARD size, garment count, BOM quantity, and material snapshot", () => {
  const component: OrderMaterialEstimateComponentSnapshot = {
    id: "component-1", businessId: "business-1", estimateId: "estimate-1", estimateItemId: "item-1", productId: "product-1", materialEstimateId: "material-estimate-1",
    productSizeId: "size-1", sizingMethod: "STANDARD", basis: "STANDARD_SIZE_BOM", sizeLabelSnapshot: "XL", garmentQuantity: 4,
    quantityPerGarment: "0.125", requiredQuantity: "0.500", createdAt: "2026-12-09T00:00:00.000Z",
  };
  const material = {
    id: "material-estimate-1", businessId: "business-1", estimateId: "estimate-1", materialId: "material-1", materialNameSnapshot: "Cotton fabric",
    baseUnitId: "unit-1", baseUnitNameSnapshot: "Meter", baseUnitCodeSnapshot: "m", requiredQuantity: "0.500", availableQuantity: "2.000",
    fifoAvailableQuantity: "2.000", shortageQuantity: "0.000", status: "COMPLETE" as const, estimatedCost: "12.50", fifoLayers: [],
  };
  assert.deepEqual(getEstimateComponentDisplay(component, material), {
    basis: "STANDARD_SIZE_BOM", materialName: "Cotton fabric", unitCode: "m", unitName: "Meter (m)", sizeLabel: "XL",
    garmentQuantity: 4, quantityPerGarment: "0.125", requiredQuantity: "0.500",
  });
});

test("component display distinguishes CUSTOM and LEGACY general-BOM snapshots", () => {
  const base: OrderMaterialEstimateComponentSnapshot = {
    id: "component-1", businessId: "business-1", estimateId: "estimate-1", estimateItemId: "item-1", productId: "product-1", materialEstimateId: "material-estimate-1",
    productSizeId: null, sizingMethod: "CUSTOM", basis: "GENERAL_BOM", sizeLabelSnapshot: null, garmentQuantity: 3,
    quantityPerGarment: "1.250", requiredQuantity: "3.750", createdAt: "2026-12-09T00:00:00.000Z",
  };
  const custom = getEstimateComponentDisplay(base, undefined);
  assert.equal(custom.basis, "GENERAL_BOM");
  assert.equal(custom.garmentQuantity, 3);
  assert.equal(custom.quantityPerGarment, "1.250");
  assert.equal(custom.requiredQuantity, "3.750");
  const legacy = getEstimateComponentDisplay({ ...base, id: "component-2", sizingMethod: null, basis: "LEGACY_GENERAL_BOM" }, undefined);
  assert.equal(legacy.basis, "LEGACY_GENERAL_BOM");
  assert.equal(legacy.garmentQuantity, 3);
});

test("missing BOM label uses the saved historical size label and estimate types accept revisions and null unit quantities", () => {
  const missing: OrderMaterialEstimateMissingSizeBomSnapshot = {
    id: "missing-1", businessId: "business-1", estimateId: "estimate-1", estimateItemId: "item-1", productId: "product-1",
    productSizeId: "size-1", sizeLabelSnapshot: "Old XL label", createdAt: "2026-12-09T00:00:00.000Z",
  };
  assert.equal(getEstimateMissingSizeLabel(missing), "Old XL label");
  const summary: OrderMaterialEstimateSummary = {
    id: "estimate-1", orderId: "order-1", status: "INCOMPLETE", revision: 4, totalMaterialCost: null,
    estimatedAt: "2026-12-09T00:00:00.000Z", _count: { items: 1, materials: 1 },
  };
  assert.equal(summary.revision, 4);
  const nullableQuantityPerProduct: string | null = null;
  assert.equal(formatEstimateDecimal(nullableQuantityPerProduct), "—");
});
