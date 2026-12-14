import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildStandardBatchAllocation,
  getDraftPlannedQuantity,
  getSizeAllocationAvailability,
  isPositiveMaterialQuantity,
  materialSuggestionWarning,
} from "../src/features/production/utils/batch-sizing.js";
import type { OrderItemSize, ProductionBatch } from "../src/features/production/types/production.types.js";

const sizes: OrderItemSize[] = [
  { id: "size-s", productSizeId: "ps-s", sizeLabelSnapshot: "S", quantity: 5 },
  { id: "size-m", productSizeId: "ps-m", sizeLabelSnapshot: "M", quantity: 3 },
];

function batch(orderItemId: string, status: ProductionBatch["status"], allocations: NonNullable<ProductionBatch["sizeAllocations"]>): ProductionBatch {
  return { id: "batch", businessId: "business", orderId: "order", orderItemId, employeeId: null, batchNo: "BAT-1", status, plannedQuantity: allocations.reduce((sum, entry) => sum + entry.quantity, 0), completedQuantity: 0, startDate: null, completedAt: null, notes: null, createdAt: "2026-01-01", order: { id: "order", orderNo: "ORD-1", status: "IN_PRODUCTION", customer: { name: "Customer" } }, orderItem: null, employee: null, sizeAllocations: allocations };
}

function allocation(orderItemSizeId: string, quantity: number) {
  return { id: `alloc-${orderItemSizeId}`, businessId: "business", orderId: "order", productionBatchId: "batch", orderItemId: "item", productId: "product", orderItemSizeId, productSizeId: orderItemSizeId, sizeLabelSnapshot: "snapshot", quantity, createdAt: "2026-01-01" };
}

test("availability sums non-cancelled sibling allocations by saved order size", () => {
  const batches = [
    batch("item", "PLANNED", [allocation("size-s", 2)]),
    batch("item", "IN_PROGRESS", [allocation("size-s", 1), allocation("size-m", 2)]),
    batch("item", "CANCELLED", [allocation("size-s", 2)]),
    batch("other-item", "PLANNED", [allocation("size-m", 3)]),
  ];
  assert.deepEqual(getSizeAllocationAvailability(sizes, batches, "item").map(({ allocatedQuantity, remainingQuantity }) => ({ allocatedQuantity, remainingQuantity })), [
    { allocatedQuantity: 3, remainingQuantity: 2 },
    { allocatedQuantity: 2, remainingQuantity: 1 },
  ]);
});

test("standard batch quantity is derived from valid size allocations and exact payload fields", () => {
  const availability = getSizeAllocationAvailability(sizes, [], "item");
  const result = buildStandardBatchAllocation(availability, { "size-s": "2", "size-m": "1" });
  assert.deepEqual(result, { ok: true, plannedQuantity: 3, sizeAllocations: [{ orderItemSizeId: "size-s", quantity: 2 }, { orderItemSizeId: "size-m", quantity: 1 }] });
  assert.equal(getDraftPlannedQuantity({ "size-s": "2", "size-m": "1", bad: "1.5" }), 3);
});

test("standard batch allocation rejects empty, fractional, and over-remaining quantities", () => {
  const availability = getSizeAllocationAvailability(sizes, [batch("item", "PLANNED", [allocation("size-s", 4)])], "item");
  assert.deepEqual(buildStandardBatchAllocation(availability, {}), { ok: false, error: "Allocate at least one garment size." });
  assert.equal(buildStandardBatchAllocation(availability, { "size-s": "1" }).ok, true);
  assert.deepEqual(buildStandardBatchAllocation(availability, { "size-s": "2.5" }), { ok: false, error: "Enter a positive whole quantity for S." });
  assert.deepEqual(buildStandardBatchAllocation(availability, { "size-s": "3" }), { ok: false, error: "Quantity for S exceeds its remaining allocation of 1." });
});

test("material issue quantities use decimal text validation without floating point", () => {
  assert.equal(isPositiveMaterialQuantity("0.001"), true);
  assert.equal(isPositiveMaterialQuantity("1.250"), true);
  assert.equal(isPositiveMaterialQuantity("0"), false);
  assert.equal(isPositiveMaterialQuantity("1.0000"), false);
  assert.equal(isPositiveMaterialQuantity("1.2x"), false);
});

test("material issue submission validates the displayed suggestion when the user has not edited it", () => {
  const page = readFileSync(new URL("../src/features/production/pages/ProductionPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const form = new FormData\(event\.currentTarget\);\s*const quantity = String\(form\.get\("quantity"\) \?\? ""\)\.trim\(\);/);
  assert.match(page, /value=\{issueQuantities\[material\.materialId\] \?\? material\.remainingSuggestedIssueQuantity\}/);
  assert.match(page, /if \(!isPositiveMaterialQuantity\(quantity\)\)/);
});

test("historical standard-batch warning explains that no general BOM fallback was used", () => {
  assert.deepEqual(materialSuggestionWarning({ code: "STANDARD_SIZE_ALLOCATIONS_MISSING", productName: "Shirt" }), {
    key: "This historical standard batch for {product} has no saved size allocations. Exact size-based material suggestions are unavailable; no general BOM fallback was used.",
    values: { product: "Shirt" },
  });
});

test("production UI preserves non-standard batch flow and renders suggestion reconciliation and warnings", () => {
  const page = readFileSync(new URL("../src/features/production/pages/ProductionPage.tsx", import.meta.url), "utf8");
  assert.match(page, /orderItem\.sizingMethod === "STANDARD"[\s\S]*?sizeAllocations/);
  assert.match(page, /<LocalizedText text="Planned quantity" \/><input name="plannedQuantity"/);
  assert.match(page, /useProductionMaterialSuggestions\(id, tab === "Materials"\)/);
  assert.match(page, /material\.reconciliationStatus/);
  assert.match(page, /remainingSuggestedIssueQuantity/);
  assert.match(page, /ConfirmationDialog/);
  assert.match(page, /setIssueConfirmation\(\{ material, quantity, notes \}\)/);
  assert.match(page, /These material suggestions are incomplete/);
  assert.match(page, /Available inventory is below the required quantity/);
});

test("production API uses batch allocation and material suggestion/issue contracts", () => {
  const api = readFileSync(new URL("../src/features/production/api/production.api.ts", import.meta.url), "utf8");
  const hooks = readFileSync(new URL("../src/features/production/hooks/useProduction.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/features/production/pages/ProductionPage.tsx", import.meta.url), "utf8");
  assert.match(api, /create:\(input:CreateBatchInput\)=>post<ProductionBatch>\(root,input\)/);
  assert.match(api, /materialSuggestions:\(id:string\)=>apiClient\.get<ProductionMaterialSuggestions>\(`\$\{root\}\/\$\{encodeURIComponent\(id\)\}\/material-suggestions`\)/);
  assert.match(api, /issue:\(id:string,input:\{materialId:string;quantity:string;notes\?:string\}\)=>post<MaterialUsage>\(`\$\{root\}\/\$\{encodeURIComponent\(id\)\}\/material-issues`,input\)/);
  assert.match(hooks, /productionKeys\.suggestions\(batchId\)/);
  assert.match(hooks, /inventoryKeys\.balances/);
  assert.match(page, /sizeAllocations \? \{ sizeAllocations \} : \{\}/);
  assert.match(page, /issue\.mutateAsync\(\{ id, materialId: issueConfirmation\.material\.materialId, quantity: issueConfirmation\.quantity/);
});

test("new production UI messages have Amharic translations", () => {
  const language = readFileSync(new URL("../src/app/providers/LanguageProvider.tsx", import.meta.url), "utf8");
  for (const key of [
    "These material suggestions are incomplete. Review the warnings before issuing materials.",
    "Available inventory is below the required quantity. Reduce the issue amount or replenish stock before continuing.",
    "Confirm material issue of {quantity} {unit} of {material} to this batch?",
    "INCONSISTENT",
  ]) assert.ok(language.includes(`"${key}"`), `Missing Amharic translation: ${key}`);
  assert.match(language, /INCOMPLETE:\s*"ያልተሟላ"/);
});
