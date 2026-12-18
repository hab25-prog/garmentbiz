import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import { createBatch, getCostSheet, getMaterialSuggestions, getUsage, issueMaterial, ProductionIdempotencyConflictError, ProductionValidationError, reconcileUsage, recordReconciliationEvent, updateBatch, updateBatchStatus, saveCostSheet } from "../src/modules/production/production.service.js";

function stub(target: object, key: string, replacement: (...args: never[]) => unknown) { const original=Reflect.get(target,key); Reflect.set(target,key,replacement); return ()=>Reflect.set(target,key,original); }
function txStub(tx: object) { return stub(prisma,"$transaction",(async (callback:(t:object)=>Promise<unknown>)=>callback(tx)) as never); }
function serializedTxStub(tx: object) {
 let tail = Promise.resolve();
 return stub(prisma, "$transaction", (async (callback: (t: object) => Promise<unknown>) => {
  const previous = tail;
  let release!: () => void;
  tail = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try { return await callback(tx); } finally { release(); }
 }) as never);
}
const dec=(n:string)=>new Prisma.Decimal(n);

test("batch creation scopes order and employee to business and enforces ordered quantity",async t=>{
 let created:Record<string,unknown>|undefined;
 const tx={ $queryRaw:async()=>[], customerOrder:{findFirst:async()=>({id:"o1",status:"CONFIRMED",items:[{id:"i1",quantity:5}] }),updateMany:async()=>({count:1})},productionBatch:{aggregate:async()=>({_sum:{plannedQuantity:3}}),create:async(a:{data:Record<string,unknown>})=>(created=a.data,a.data)},employee:{findFirst:async()=>({id:"e1"})},};
 t.after(txStub(tx)); await assert.rejects(createBatch("biz",{orderId:"o1",orderItemId:"i1",employeeId:"e1",plannedQuantity:3}),/exceeds remaining ordered quantity/); assert.equal(created,undefined);
});

test("new production batches receive the approved BAT business code", async t => {
 let created: Record<string, unknown> | undefined;
 let sequence = 0n;
 const tx = {
  $queryRaw: async (strings: TemplateStringsArray) => strings.join(" ").includes('UPDATE "BusinessCodeSequence"') ? [{ lastValue: ++sequence }] : [],
  $executeRaw: async () => 1,
  customerOrder: { findFirst: async () => ({ id: "o1", status: "CONFIRMED", items: [{ id: "i1", quantity: 5 }] }), updateMany: async () => ({ count: 1 }) },
  productionBatch: { aggregate: async () => ({ _sum: { plannedQuantity: 0 } }), create: async ({ data }: { data: Record<string, unknown> }) => (created = data, data) },
  employee: { findFirst: async () => ({ id: "e1" }) },
 };
 t.after(txStub(tx));
 await createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: 2 });
 assert.equal(created?.batchNo, "BAT-0001");
});

function standardBatchCreationDb(options: { sizes?: Array<Record<string, unknown>>; inactive?: boolean; orderedQuantity?: number; existingPlanned?: number; existingAllocations?: Array<{ orderItemSizeId: string; quantity: number }> } = {}) {
 let sequence = 0n;
 let batchCreated = false;
 let allocationRows: Array<Record<string, unknown>> = [];
 const tx = {
  $queryRaw: async () => [{ lastValue: ++sequence }],
  $executeRaw: async () => 1,
  customerOrder: {
   findFirst: async () => ({ id: "o1", status: "CONFIRMED", items: [{ id: "i1", productId: "p1", sizingMethod: "STANDARD", quantity: options.orderedQuantity ?? 12 }] }),
   updateMany: async () => ({ count: 1 }),
  },
  productionBatch: {
   aggregate: async () => ({ _sum: { plannedQuantity: options.existingPlanned ?? 0 } }),
   create: async (args: { data: Record<string, unknown> }) => { batchCreated = true; return { id: "b1", ...args.data }; },
  },
  orderItemSize: {
   findMany: async (args?: { where?: { id?: { in?: string[] } } }) => (options.sizes ?? [
    { id: "ois-s", productId: "p1", productSizeId: "ps-s", sizeLabelSnapshot: "S", quantity: 5, productSize: { isActive: !options.inactive } },
    { id: "ois-m", productId: "p1", productSizeId: "ps-m", sizeLabelSnapshot: "M", quantity: 7, productSize: { isActive: true } },
   ]).filter((size) => !args?.where?.id?.in || args.where.id.in.includes(String(size.id))),
  },
  productionBatchSizeAllocation: {
   createMany: async (args: { data: Array<Record<string, unknown>> }) => { allocationRows = args.data; return { count: allocationRows.length }; },
   findMany: async (args?: { where?: { productionBatch?: unknown } }) => args?.where?.productionBatch ? options.existingAllocations ?? [] : allocationRows,
  },
 };
 return { tx, created: () => batchCreated, allocations: () => allocationRows };
}

test("standard batch records its exact per-size allocation and saved size-label snapshots atomically", async t => {
 const db = standardBatchCreationDb();
 t.after(txStub(db.tx));
 const batch = await createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: 5, sizeAllocations: [
  { orderItemSizeId: "ois-s", quantity: 2 }, { orderItemSizeId: "ois-m", quantity: 3 },
 ] }) as { id: string; sizeAllocations: Array<Record<string, unknown>> };
 assert.equal(batch.id, "b1");
 assert.deepEqual(db.allocations().map((row) => [row.orderItemSizeId, row.productSizeId, row.sizeLabelSnapshot, row.quantity]), [
  ["ois-s", "ps-s", "S", 2], ["ois-m", "ps-m", "M", 3],
 ]);
 assert.equal(db.allocations().every((row) => row.businessId === "biz" && row.orderId === "o1" && row.orderItemId === "i1"), true);
 assert.equal(db.created(), true);
});

test("standard batch preserves the sibling-batch ordered-quantity limit", async t => {
 const db = standardBatchCreationDb({ orderedQuantity: 4 });
 t.after(txStub(db.tx));
 await assert.rejects(createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: 5, sizeAllocations: [
  { orderItemSizeId: "ois-s", quantity: 2 }, { orderItemSizeId: "ois-m", quantity: 3 },
 ] }), /Planned quantity exceeds remaining ordered quantity/);
 assert.equal(db.created(), false);
});

test("size allocations across different sizes and repeated batches stay within each ordered size quantity", async t => {
 const differentSizes = standardBatchCreationDb({ existingPlanned: 2, existingAllocations: [{ orderItemSizeId: "ois-s", quantity: 2 }] });
 const restoreDifferent = txStub(differentSizes.tx);
 try {
  await createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: 3, sizeAllocations: [
   { orderItemSizeId: "ois-s", quantity: 1 }, { orderItemSizeId: "ois-m", quantity: 2 },
  ] });
  assert.equal(differentSizes.created(), true);
 } finally { restoreDifferent(); }

 const sameSize = standardBatchCreationDb({ existingPlanned: 2, existingAllocations: [{ orderItemSizeId: "ois-s", quantity: 2 }] });
 const restoreSame = txStub(sameSize.tx);
 try {
  await createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: 3, sizeAllocations: [
   { orderItemSizeId: "ois-s", quantity: 3 },
  ] });
  assert.equal(sameSize.created(), true);
 } finally { restoreSame(); }
});

test("later batch cannot exceed a size's remaining ordered quantity even when total item quantity remains valid", async t => {
 const db = standardBatchCreationDb({ existingPlanned: 2, existingAllocations: [{ orderItemSizeId: "ois-s", quantity: 2 }] });
 t.after(txStub(db.tx));
 await assert.rejects(createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: 4, sizeAllocations: [
  { orderItemSizeId: "ois-s", quantity: 4 },
 ] }), /exceeds the ordered quantity for S/);
 assert.equal(db.created(), false);
});

test("cancelled batch allocations are excluded from cumulative size limits", async t => {
 const db = standardBatchCreationDb();
 let siblingFilter: Record<string, unknown> | undefined;
 const original = db.tx.productionBatchSizeAllocation.findMany;
 db.tx.productionBatchSizeAllocation.findMany = async (args?: { where?: { productionBatch?: unknown } }) => {
  if (args?.where?.productionBatch) {
   siblingFilter = args.where as Record<string, unknown>;
   // The database relation filter excludes cancelled batches.
   return [];
  }
  return original(args);
 };
 t.after(txStub(db.tx));
 await createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: 5, sizeAllocations: [
  { orderItemSizeId: "ois-s", quantity: 5 },
 ] });
 assert.deepEqual(siblingFilter, {
  businessId: "biz", orderId: "o1", orderItemId: "i1",
  productionBatch: { is: { status: { not: "CANCELLED" } } },
 });
});

test("standard batch rejects duplicate, invalid, inactive, foreign, and quantity-mismatched allocations", async t => {
 const cases: Array<{ title: string; input: Array<{ orderItemSizeId: string; quantity: number }>; options?: { sizes?: Array<Record<string, unknown>>; inactive?: boolean }; planned?: number; message: RegExp }> = [
  { title: "duplicate sizes", input: [{ orderItemSizeId: "ois-s", quantity: 1 }, { orderItemSizeId: "ois-s", quantity: 1 }], message: /Duplicate size allocations/ },
  { title: "fractional quantities", input: [{ orderItemSizeId: "ois-s", quantity: 1.5 }], message: /positive whole numbers/ },
  { title: "inactive sizes", input: [{ orderItemSizeId: "ois-s", quantity: 1 }], options: { sizes: [{ id: "ois-s", productId: "p1", productSizeId: "ps-s", sizeLabelSnapshot: "S", productSize: { isActive: false } }] }, planned: 1, message: /Inactive product sizes/ },
  { title: "cross-business or another item size", input: [{ orderItemSizeId: "foreign", quantity: 1 }], options: { sizes: [] }, planned: 1, message: /does not belong/ },
  { title: "quantity mismatch", input: [{ orderItemSizeId: "ois-s", quantity: 1 }], message: /must equal the planned quantity/ },
 ];
 for (const scenario of cases) {
  const db = standardBatchCreationDb(scenario.options);
  const restore = txStub(db.tx);
  try {
   await assert.rejects(createBatch("biz", { orderId: "o1", orderItemId: "i1", plannedQuantity: scenario.planned ?? (scenario.title === "duplicate sizes" ? 2 : 5), sizeAllocations: scenario.input }), scenario.message, scenario.title);
   assert.equal(db.created(), false, `${scenario.title} must not create a batch`);
  } finally { restore(); }
 }
});

test("existing standard allocations prevent planned-quantity changes", async t => {
 const tx = { $queryRaw: async () => [], productionBatch: { findFirst: async () => ({ id: "b1", orderId: "o1", orderItemId: "i1", status: "PLANNED", plannedQuantity: 4, orderItem: { quantity: 8 }, sizeAllocations: [{ quantity: 4 }] }) } };
 t.after(txStub(tx));
 await assert.rejects(updateBatch("biz", "b1", { plannedQuantity: 5 }), /cannot change after standard size allocations/);
});

function materialSuggestionDb(options: {
 batch?: Record<string, unknown> | null;
 allocations?: Array<Record<string, unknown>>;
 sizeRequirements?: Array<Record<string, unknown>>;
 generalRequirements?: Array<Record<string, unknown>>;
 usageRows?: Array<{ materialId: string; issuedQuantity: Prisma.Decimal; consumedQuantity: Prisma.Decimal; returnedQuantity: Prisma.Decimal; wastedQuantity: Prisma.Decimal }>;
 movements?: Array<{ materialId: string; quantity: string }>;
 layers?: Array<{ materialId: string; remainingQty: string }>;
} = {}) {
 const material = { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } };
 const tx = {
  productionBatch: { findFirst: async ({ where }: { where: Record<string, unknown> }) => where.businessId === "biz" ? options.batch ?? { id: "b1", batchNo: "BAT-0001", plannedQuantity: 5, orderItem: { id: "i1", productId: "p1", sizingMethod: "STANDARD", product: { name: "Shirt" } } } : null },
  productionBatchSizeAllocation: { findMany: async () => options.allocations ?? [
   { productSizeId: "ps-s", quantity: 2, sizeLabelSnapshot: "S", orderItemSize: { productSizeId: "ps-s", sizeLabelSnapshot: "S" } },
   { productSizeId: "ps-m", quantity: 3, sizeLabelSnapshot: "M", orderItemSize: { productSizeId: "ps-m", sizeLabelSnapshot: "M" } },
  ] },
  productSizeMaterialRequirement: { findMany: async () => options.sizeRequirements ?? [
   { materialId: "m1", productSizeId: "ps-s", quantityPerUnit: dec("1.250"), material },
   { materialId: "m1", productSizeId: "ps-m", quantityPerUnit: dec("0.500"), material },
  ] },
  productMaterialRequirement: { findMany: async () => options.generalRequirements ?? [{ materialId: "m1", quantityPerUnit: dec("1.250"), material }] },
  productionMaterialUsage: { findMany: async () => options.usageRows ?? [{ materialId: "m1", issuedQuantity: dec("1.000"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0") }] },
  stockMovement: { findMany: async () => (options.movements ?? [{ materialId: "m1", quantity: "20.000" }]).map((row) => ({ materialId: row.materialId, quantity: dec(row.quantity) })) },
  materialCostLayer: { findMany: async () => (options.layers ?? [{ materialId: "m1", remainingQty: "20.000" }]).map((row) => ({ materialId: row.materialId, remainingQty: dec(row.remainingQty) })) },
  material: { findMany: async () => [material] },
 };
 return tx;
}

test("standard material suggestions multiply allocations per size and aggregate shared materials exactly", async t => {
 const tx = materialSuggestionDb();
 t.after(txStub(tx));
 const result = await getMaterialSuggestions("biz", "b1");
 assert.equal(result?.calculationBasis, "STANDARD_SIZE_BOM");
 assert.equal(result?.materials[0]?.requiredQuantity, "4.000");
 assert.equal(result?.materials[0]?.previouslyIssuedQuantity, "1.000");
 assert.equal(result?.materials[0]?.remainingSuggestedIssueQuantity, "3.000");
 assert.equal(result?.materials[0]?.status, "SUFFICIENT");
});

test("suggestions keep issued, consumed, returned, wasted, unreconciled, and recommended quantities distinct", async t => {
 const standardTen = {
  allocations: [
   { productSizeId: "ps-s", quantity: 4, sizeLabelSnapshot: "S", orderItemSize: { productSizeId: "ps-s", sizeLabelSnapshot: "S" } },
   { productSizeId: "ps-m", quantity: 4, sizeLabelSnapshot: "M", orderItemSize: { productSizeId: "ps-m", sizeLabelSnapshot: "M" } },
  ],
  sizeRequirements: [
   { materialId: "m1", productSizeId: "ps-s", quantityPerUnit: dec("1.250"), material: { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } } },
   { materialId: "m1", productSizeId: "ps-m", quantityPerUnit: dec("1.250"), material: { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } } },
  ],
 };
 const cases = [
  { title: "no previous issue", rows: [], expectedRemaining: "10.000", expectedStatus: "RECONCILED" },
  { title: "issued but not reconciled", rows: [{ issuedQuantity: "8", consumedQuantity: "0", returnedQuantity: "0", wastedQuantity: "0" }], expectedRemaining: "2.000", expectedUnreconciled: "8.000", expectedStatus: "INCOMPLETE" },
  { title: "fully consumed issue", rows: [{ issuedQuantity: "4", consumedQuantity: "4", returnedQuantity: "0", wastedQuantity: "0" }], expectedRemaining: "6.000", expectedStatus: "RECONCILED" },
  { title: "consumed and returned example", rows: [{ issuedQuantity: "8", consumedQuantity: "4", returnedQuantity: "3", wastedQuantity: "1" }], expectedRemaining: "6.000", expectedStatus: "RECONCILED" },
  { title: "waste must be replaced", rows: [{ issuedQuantity: "8", consumedQuantity: "4", returnedQuantity: "2", wastedQuantity: "2" }], expectedRemaining: "6.000", expectedStatus: "RECONCILED" },
  { title: "multiple reconciled and unreconciled issues", rows: [
   { issuedQuantity: "2", consumedQuantity: "2", returnedQuantity: "0", wastedQuantity: "0" },
   { issuedQuantity: "3", consumedQuantity: "0", returnedQuantity: "0", wastedQuantity: "0" },
  ], expectedRemaining: "5.000", expectedUnreconciled: "3.000", expectedStatus: "INCOMPLETE" },
  { title: "excessive reconciliation is reported", rows: [{ issuedQuantity: "2", consumedQuantity: "3", returnedQuantity: "0", wastedQuantity: "0" }], expectedRemaining: "8.000", expectedUnreconciled: "-1.000", expectedStatus: "INCONSISTENT" },
 ] as const;
 for (const scenario of cases) {
  const tx = materialSuggestionDb({
   ...standardTen,
   usageRows: scenario.rows.map((row) => ({
    materialId: "m1", issuedQuantity: dec(row.issuedQuantity), consumedQuantity: dec(row.consumedQuantity),
    returnedQuantity: dec(row.returnedQuantity), wastedQuantity: dec(row.wastedQuantity),
   })),
  });
  const restore = txStub(tx);
  try {
   const material = (await getMaterialSuggestions("biz", "b1"))!.materials[0]!;
   assert.equal(material.requiredQuantity, "10.000", scenario.title);
   assert.equal(material.remainingSuggestedIssueQuantity, scenario.expectedRemaining, scenario.title);
   assert.equal(material.reconciliationStatus, scenario.expectedStatus, scenario.title);
   if (scenario.expectedUnreconciled !== undefined) assert.equal(material.unreconciledQuantity, scenario.expectedUnreconciled, scenario.title);
   if (scenario.expectedStatus === "INCOMPLETE") assert.equal((await getMaterialSuggestions("biz", "b1"))?.warnings.some((warning) => warning.code === "INCOMPLETE_MATERIAL_RECONCILIATION"), true);
   if (scenario.title === "consumed and returned example") {
    assert.equal(material.previouslyIssuedQuantity, "8.000");
    assert.equal(material.consumedQuantity, "4.000");
    assert.equal(material.returnedQuantity, "3.000");
    assert.equal(material.wastedQuantity, "1.000");
    assert.equal(material.unreconciledQuantity, "0.000");
   }
   if (scenario.expectedStatus === "INCONSISTENT") assert.equal((await getMaterialSuggestions("biz", "b1"))?.warnings.some((warning) => warning.code === "INCONSISTENT_MATERIAL_RECONCILIATION"), true);
  } finally { restore(); }
 }
});

test("returned quantities restore FIFO availability and do not remain counted as held by the batch", async t => {
 const tx = materialSuggestionDb({
  allocations: [
   { productSizeId: "ps-s", quantity: 4, sizeLabelSnapshot: "S", orderItemSize: { productSizeId: "ps-s", sizeLabelSnapshot: "S" } },
   { productSizeId: "ps-m", quantity: 4, sizeLabelSnapshot: "M", orderItemSize: { productSizeId: "ps-m", sizeLabelSnapshot: "M" } },
  ],
  sizeRequirements: [
   { materialId: "m1", productSizeId: "ps-s", quantityPerUnit: dec("1.25"), material: { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } } },
   { materialId: "m1", productSizeId: "ps-m", quantityPerUnit: dec("1.25"), material: { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } } },
  ],
  usageRows: [{ materialId: "m1", issuedQuantity: dec("8"), consumedQuantity: dec("4"), returnedQuantity: dec("3"), wastedQuantity: dec("1") }],
  movements: [{ materialId: "m1", quantity: "3.000" }],
  layers: [{ materialId: "m1", remainingQty: "3.000" }],
 });
 t.after(txStub(tx));
 const material = (await getMaterialSuggestions("biz", "b1"))!.materials[0]!;
 assert.equal(material.returnedQuantity, "3.000");
 assert.equal(material.remainingSuggestedIssueQuantity, "6.000");
 assert.equal(material.availableFifoLayerQuantity, "3.000");
 assert.equal(material.shortageQuantity, "3.000");
});

test("custom and legacy batches use general BOM and label their calculation basis", async t => {
 for (const [sizingMethod, expectedBasis] of [["CUSTOM", "GENERAL_BOM"], [null, "LEGACY_GENERAL_BOM"]] as const) {
  const tx = materialSuggestionDb({
   batch: { id: "b1", batchNo: "BAT-0001", plannedQuantity: 5, orderItem: { id: "i1", productId: "p1", sizingMethod, product: { name: "Shirt" } } },
   generalRequirements: [{ materialId: "m1", quantityPerUnit: dec("1.250"), material: { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } } }],
  });
  const restore = txStub(tx);
  try {
   const result = await getMaterialSuggestions("biz", "b1");
   assert.equal(result?.calculationBasis, expectedBasis);
   assert.equal(result?.materials[0]?.requiredQuantity, "6.250");
  } finally { restore(); }
 }
});

test("historical standard batches without allocations and sizes without BOM are incomplete without general-BOM fallback", async t => {
 const emptyAllocationDb = materialSuggestionDb({ allocations: [], issued: [], movements: [], layers: [] });
 t.after(txStub(emptyAllocationDb));
 const missingAllocations = await getMaterialSuggestions("biz", "b1");
 assert.equal(missingAllocations?.complete, false);
 assert.equal(missingAllocations?.warnings[0]?.code, "STANDARD_SIZE_ALLOCATIONS_MISSING");

 const missingBomDb = materialSuggestionDb({ sizeRequirements: [], generalRequirements: [{ materialId: "m1", quantityPerUnit: dec("99"), material: { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } } }] });
 t.after(txStub(missingBomDb));
 const missingBom = await getMaterialSuggestions("biz", "b1");
 assert.equal(missingBom?.complete, false);
 assert.equal(missingBom?.warnings.some((warning) => warning.code === "SIZE_BOM_MISSING" && warning.sizeLabel === "S"), true);
 assert.equal(missingBom?.materials[0]?.requiredQuantity, "0.000");
});

test("missing BOM for one size preserves other valid size contributions as a partial suggestion", async t => {
 const tx = materialSuggestionDb({
  sizeRequirements: [{ materialId: "m1", productSizeId: "ps-s", quantityPerUnit: dec("1.250"), material: { id: "m1", name: "Cotton", unit: { name: "Meter", code: "M" } } }],
 });
 t.after(txStub(tx));
 const result = await getMaterialSuggestions("biz", "b1");
 assert.equal(result?.complete, false);
 assert.equal(result?.warnings.some((warning) => warning.code === "SIZE_BOM_MISSING" && warning.sizeLabel === "M"), true);
 assert.equal(result?.materials[0]?.requiredQuantity, "2.500");
});

test("short stock is distinguished from a movement/FIFO discrepancy", async t => {
 const tx = materialSuggestionDb({ movements: [{ materialId: "m1", quantity: "2.000" }], layers: [{ materialId: "m1", remainingQty: "2.000" }] });
 t.after(txStub(tx));
 const result = await getMaterialSuggestions("biz", "b1");
 assert.equal(result?.materials[0]?.inventoryDiscrepancy, false);
 assert.equal(result?.materials[0]?.shortageQuantity, "1.000");
 assert.equal(result?.materials[0]?.status, "INSUFFICIENT_STOCK");
});

test("suggestions report insufficient stock and movement/FIFO discrepancy without mutating inventory", async t => {
 const tx = materialSuggestionDb({ movements: [{ materialId: "m1", quantity: "2.000" }], layers: [{ materialId: "m1", remainingQty: "1.500" }] });
 t.after(txStub(tx));
 const result = await getMaterialSuggestions("biz", "b1");
 assert.equal(result?.materials[0]?.currentStockMovementBalance, "2.000");
 assert.equal(result?.materials[0]?.availableFifoLayerQuantity, "1.500");
 assert.equal(result?.materials[0]?.inventoryDiscrepancy, true);
 assert.equal(result?.materials[0]?.shortageQuantity, "1.500");
 // The mocked transaction exposes only read methods; any stock, layer, or usage mutation would fail the test.
});

test("material suggestions return not found for a batch outside the authenticated business scope", async t => {
 const tx = materialSuggestionDb({ batch: null });
 t.after(txStub(tx));
 assert.equal(await getMaterialSuggestions("other-business", "b1"), null);
});

function productionMaterialDb(stock: string, layersInput: Array<{ id: string; remainingQty: string; unitCost: string }>) {
 const state = {
  stock: dec(stock),
  layers: layersInput.map((row, index) => ({ id: row.id, remainingQty: dec(row.remainingQty), unitCost: dec(row.unitCost), status: "OPEN", receivedAt: new Date(index), createdAt: new Date(index) })),
  usage: undefined as Record<string, unknown> | undefined,
  usageRows: [] as Array<Record<string, unknown>>,
  usageData: undefined as Record<string, unknown> | undefined,
  issueAllocations: [] as Array<Record<string, unknown>>,
  allocationsByUsage: new Map<string, Array<Record<string, unknown>>>(),
  events: [] as Array<Record<string, unknown>>,
  eventAllocations: [] as Array<Record<string, unknown>>,
  movements: [] as Array<Record<string, unknown>>,
 };
 let codeSequence = 0n;
 const tx = {
  $queryRaw: async (strings: TemplateStringsArray) => strings.join(" ").includes('UPDATE "BusinessCodeSequence"') ? [{ lastValue: ++codeSequence }] : [],
  $executeRaw: async () => 1,
  productionBatch: { findFirst: async () => ({ id: "b1", status: "IN_PROGRESS" }) },
  material: { findFirst: async () => ({ id: "m1", unitId: "unit-m", unit: { id: "unit-m", name: "meter", code: "m", businessId: "biz" } }) },
  employee: { findFirst: async () => ({ id: "e1" }) },
  stockMovement: {
   aggregate: async () => ({ _sum: { quantity: state.stock } }),
   create: async (args: { data: Record<string, unknown> }) => { state.movements.push(args.data); state.stock = state.stock.add(args.data.quantity as Prisma.Decimal); return args.data; },
  },
  materialCostLayer: {
   aggregate: async () => ({ _sum: { remainingQty: state.layers.filter(row => row.status === "OPEN").reduce((sum, row) => sum.add(row.remainingQty), dec("0")) } }),
   findMany: async () => state.layers.filter(row => row.status === "OPEN" && row.remainingQty.greaterThan(0)),
   updateMany: async (args: { where: { id: string }; data: { remainingQty?: { decrement?: Prisma.Decimal; increment?: Prisma.Decimal }; status?: string } }) => {
    const layer = state.layers.find(row => row.id === args.where.id)!;
    if (args.data.remainingQty?.decrement) layer.remainingQty = layer.remainingQty.sub(args.data.remainingQty.decrement);
    if (args.data.remainingQty?.increment) layer.remainingQty = layer.remainingQty.add(args.data.remainingQty.increment);
    if (args.data.status) layer.status = args.data.status;
    return { count: 1 };
   },
  },
  productionMaterialUsage: {
   findUnique: async (args: { where: { businessId_idempotencyKey?: { idempotencyKey: string } } }) => {
    const row = state.usageRows.find(candidate => args.where.businessId_idempotencyKey?.idempotencyKey === candidate.idempotencyKey) ??
      (state.usage && args.where.businessId_idempotencyKey?.idempotencyKey === state.usage.idempotencyKey ? state.usage : null);
    return row ? { ...row, costAllocations: state.allocationsByUsage.get(String(row.id)) ?? state.issueAllocations } : null;
   },
   create: async (args: { data: Record<string, unknown> }) => {
    state.usageData = args.data;
    const nested = args.data.costAllocations as { create: Array<Record<string, unknown>> };
    const id = `usage-${state.usageRows.length + 1}`;
    state.issueAllocations = nested.create.map((row, index) => ({ id: `alloc-${id}-${index + 1}`, materialCostLayerId: ((row.materialCostLayer as { connect: { id: string } }).connect.id), allocatedQuantity: row.allocatedQuantity, returnedQuantity: dec("0"), unitCostSnapshot: row.unitCostSnapshot }));
    state.usage = { id, businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: args.data.issuedQuantity, consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), idempotencyKey: args.data.idempotencyKey, requestHash: args.data.requestHash, issueReference: args.data.issueReference };
    state.usageRows.push(state.usage);
    state.allocationsByUsage.set(id, state.issueAllocations);
    return { ...state.usage, ...args.data, id, costAllocations: state.issueAllocations };
   },
   findFirst: async () => state.usage ? { ...state.usage, costAllocations: state.issueAllocations } : null,
   update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
    assert.ok(state.usage && args.where.id === state.usage.id);
    for (const key of ["consumedQuantity", "returnedQuantity", "wastedQuantity"] as const) {
     const change = args.data[key] as { increment: Prisma.Decimal } | undefined;
     if (change) state.usage[key] = (state.usage[key] as Prisma.Decimal).add(change.increment);
    }
    if (args.data.totalCost) state.usage.totalCost = args.data.totalCost;
    return state.usage;
   },
   findMany: async () => state.usage ? [state.usage] : [],
  },
  materialCostAllocation: {
   update: async (args: { where: { id: string }; data: { returnedQuantity: { increment: Prisma.Decimal } } }) => {
    const row = state.issueAllocations.find(allocation => allocation.id === args.where.id)!;
    row.returnedQuantity = (row.returnedQuantity as Prisma.Decimal).add(args.data.returnedQuantity.increment);
    return row;
   },
  },
  productionMaterialReconciliationEvent: {
   findUnique: async (args: { where: { businessId_idempotencyKey?: { idempotencyKey: string }; id?: string } }) => state.events.find(event => (args.where.id && event.id === args.where.id) || (args.where.businessId_idempotencyKey && event.idempotencyKey === args.where.businessId_idempotencyKey.idempotencyKey)) ?? null,
   findMany: async () => state.events,
   create: async (args: { data: Record<string, unknown> }) => { const event = { id: `event-${state.events.length + 1}`, ...args.data, costAllocations: [] as Array<Record<string, unknown>> }; state.events.push(event); return event; },
  },
  productionMaterialReconciliationAllocation: {
   createMany: async (args: { data: Array<Record<string, unknown>> }) => {
    state.eventAllocations.push(...args.data);
    const event = state.events.find(row => row.id === args.data[0]?.reconciliationEventId);
    if (event) event.costAllocations = args.data;
    return { count: args.data.length };
   },
  },
  productionCostSheet: { findUnique: async () => null },
 };
 return { state, tx };
}

function rollbackTxStub(db: ReturnType<typeof productionMaterialDb>) {
 return stub(prisma, "$transaction", (async (callback: (t: object) => Promise<unknown>) => {
  const state = db.state;
  const snapshot = {
   stock: dec(String(state.stock)),
   layers: state.layers.map(row => ({ remainingQty: dec(String(row.remainingQty)), status: row.status })),
   usage: state.usage ? Object.fromEntries(Object.entries(state.usage).map(([key, value]) => [key, value instanceof Prisma.Decimal ? dec(String(value)) : value])) : undefined,
   usageData: state.usageData,
   issueAllocations: state.issueAllocations.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Prisma.Decimal ? dec(String(value)) : value]))),
   events: [...state.events], eventAllocations: [...state.eventAllocations], movements: [...state.movements],
  };
  try { return await callback(db.tx); } catch (error) {
   state.stock = snapshot.stock;
   state.layers.forEach((row, index) => { row.remainingQty = snapshot.layers[index]!.remainingQty; row.status = snapshot.layers[index]!.status; });
   state.usage = snapshot.usage;
   state.usageData = snapshot.usageData;
   state.issueAllocations.splice(0, state.issueAllocations.length, ...snapshot.issueAllocations);
   state.events.splice(0, state.events.length, ...snapshot.events);
   state.eventAllocations.splice(0, state.eventAllocations.length, ...snapshot.eventAllocations);
   state.movements.splice(0, state.movements.length, ...snapshot.movements);
   throw error;
  }
 }) as never);
}

test("material issue uses multiple FIFO layers, snapshots the issued value and creates one outbound movement", async t => {
 const db = productionMaterialDb("10", [{ id: "l1", remainingQty: "2", unitCost: "3.00" }, { id: "l2", remainingQty: "8", unitCost: "5.00" }]);
 t.after(txStub(db.tx));
 const result = await issueMaterial("biz", "b1", "membership-1", { materialId: "m1", quantity: "4", idempotencyKey: "issue-key-1" }) as { id: string; issueReference: string; issuedValue: Prisma.Decimal };
 assert.equal(result.id, "usage-1");
 assert.equal(result.issueReference, "ISS-0001");
 assert.equal(String(result.issuedValue), "16");
 const nested = db.state.usageData!.costAllocations as { create: Array<{ allocatedQuantity: Prisma.Decimal; materialCostLayer: { connect: { id: string } } }> };
 assert.deepEqual(nested.create.map(a => [a.materialCostLayer.connect.id, String(a.allocatedQuantity)]), [["l1", "2"], ["l2", "2"]]);
 assert.equal(String(db.state.layers[0]!.remainingQty), "0");
 assert.equal(String(db.state.layers[1]!.remainingQty), "6");
 assert.equal(db.state.movements.length, 1);
 assert.equal(String(db.state.movements[0]!.quantity), "-4");
});

test("material issue validates malformed and negative decimal strings and accepts exact three-place quantities", async t => {
 for (const quantity of ["abc", "", "1.2.3", "-1"]) {
  await assert.rejects(
   issueMaterial("biz", "b1", "membership-1", { materialId: "m1", quantity, idempotencyKey: `invalid-${quantity}` }),
   ProductionValidationError,
  );
 }
 const db = productionMaterialDb("2", [{ id: "layer-fraction", remainingQty: "2", unitCost: "3.00" }]);
 t.after(txStub(db.tx));
 const result = await issueMaterial("biz", "b1", "membership-1", { materialId: "m1", quantity: "1.125", idempotencyKey: "valid-three-place" }) as { issuedQuantity: Prisma.Decimal };
 assert.equal(String(result.issuedQuantity), "1.125");
 assert.equal(String(db.state.layers[0]!.remainingQty), "0.875");
});

test("material issue idempotency returns the original record and rejects changed payloads", async t => {
 const db = productionMaterialDb("10", [{ id: "l1", remainingQty: "10", unitCost: "3.00" }]);
 t.after(txStub(db.tx));
 const input = { materialId: "m1", quantity: "4", idempotencyKey: "issue-retry-key" };
 const first = await issueMaterial("biz", "b1", "membership-1", input) as { id: string };
 const retry = await issueMaterial("biz", "b1", "membership-1", input) as { id: string };
 assert.equal(retry.id, first.id);
 assert.equal(db.state.movements.length, 1);
 assert.equal(String(db.state.layers[0]!.remainingQty), "6");
 await assert.rejects(issueMaterial("biz", "b1", "membership-1", { ...input, quantity: "5" }), ProductionIdempotencyConflictError);
 await assert.rejects(issueMaterial("biz", "b2", "membership-1", input), ProductionIdempotencyConflictError);
 assert.equal(db.state.movements.length, 1);
});

test("different idempotency keys create distinct issues for the same batch and material", async t => {
 const db = productionMaterialDb("10", [{ id: "layer-a", remainingQty: "10", unitCost: "2" }]);
 t.after(txStub(db.tx));
 const first = await issueMaterial("biz", "b1", "membership-1", { materialId: "m1", quantity: "2", idempotencyKey: "issue-first" }) as { id: string; issueReference: string };
 const second = await issueMaterial("biz", "b1", "membership-1", { materialId: "m1", quantity: "3", idempotencyKey: "issue-second" }) as { id: string; issueReference: string };
 assert.notEqual(first.id, second.id);
 assert.notEqual(first.issueReference, second.issueReference);
 assert.equal(db.state.usageRows.length, 2);
 assert.equal(db.state.movements.length, 2);
 assert.equal(String(db.state.layers[0]!.remainingQty), "5");
});

test("material issue rejects insufficient stock and inventory movement/FIFO discrepancy before creating an issue", async t => {
 const short = productionMaterialDb("2", [{ id: "l1", remainingQty: "2", unitCost: "3" }]);
 const restoreShort = txStub(short.tx);
 await assert.rejects(issueMaterial("biz", "b1", "membership-1", { materialId: "m1", quantity: "3", idempotencyKey: "issue-short" }), /Insufficient available stock/);
 assert.equal(short.state.usageData, undefined);
 restoreShort();
 const discrepancy = productionMaterialDb("3", [{ id: "l1", remainingQty: "2", unitCost: "3" }]);
 const originalAggregate = discrepancy.tx.stockMovement.aggregate;
 discrepancy.tx.stockMovement.aggregate = async () => ({ _sum: { quantity: dec("3") } });
 t.after(() => { discrepancy.tx.stockMovement.aggregate = originalAggregate; });
 t.after(txStub(discrepancy.tx));
 await assert.rejects(issueMaterial("biz", "b1", "membership-1", { materialId: "m1", quantity: "1", idempotencyKey: "issue-discrepancy" }), /Inventory discrepancy/);
 assert.equal(discrepancy.state.usageData, undefined);
});

test("incremental reconciliation applies each delta to original FIFO allocations in allocation order", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "0", unitCost: "100" }, { id: "layer-b", remainingQty: "0", unitCost: "120" }]);
 // Seed an already issued 4 m / 2 m FIFO allocation exactly as an issued issue would look.
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("6"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), issueReference: "ISS-0001", issuedValue: dec("640") };
 db.state.issueAllocations = [
  { id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("4"), returnedQuantity: dec("0"), unitCostSnapshot: dec("100") },
  { id: "alloc-b", materialCostLayerId: "layer-b", allocatedQuantity: dec("2"), returnedQuantity: dec("0"), unitCostSnapshot: dec("120") },
 ];
 db.state.layers[0]!.remainingQty = dec("0"); db.state.layers[1]!.remainingQty = dec("0");
 t.after(txStub(db.tx));
 const event = (key: string, consumedQuantity: string, returnedQuantity: string, wastedQuantity: string) => recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: key, consumedQuantity, returnedQuantity, wastedQuantity });
 await event("rec-1", "2", "0", "0");
 await event("rec-2", "1", "1", "0");
 await event("rec-3", "1", "0", "1");
 assert.equal(String(db.state.usage!.consumedQuantity), "4");
 assert.equal(String(db.state.usage!.returnedQuantity), "1");
 assert.equal(String(db.state.usage!.wastedQuantity), "1");
 assert.equal(String(db.state.usage!.totalCost), "540");
 assert.equal(db.state.events.length, 3);
 assert.equal(String(db.state.layers[0]!.remainingQty), "1");
 assert.equal(String(db.state.layers[1]!.remainingQty), "0");
 assert.equal(String(db.state.movements.at(-1)!.quantity), "1");
 const returnedAllocation = db.state.eventAllocations.find(row => (row.returnedQuantity as Prisma.Decimal).greaterThan(0));
 assert.equal(returnedAllocation?.materialCostAllocationId, "alloc-a");
 assert.equal(String(returnedAllocation?.unitCostSnapshot), "100");
});

test("five-event FIFO acceptance scenario preserves layer values and recognized cost totals", async t => {
 const db = productionMaterialDb("0", [
  { id: "layer-a", remainingQty: "0", unitCost: "100" },
  { id: "layer-b", remainingQty: "0", unitCost: "120" },
 ]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("6"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), issueReference: "ISS-0001", issuedValue: dec("640") };
 db.state.issueAllocations = [
  { id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("4"), returnedQuantity: dec("0"), unitCostSnapshot: dec("100") },
  { id: "alloc-b", materialCostLayerId: "layer-b", allocatedQuantity: dec("2"), returnedQuantity: dec("0"), unitCostSnapshot: dec("120") },
 ];
 t.after(txStub(db.tx));
 const reconcile = (idempotencyKey: string, consumedQuantity: string, returnedQuantity: string, wastedQuantity: string) =>
  recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey, consumedQuantity, returnedQuantity, wastedQuantity });
 await reconcile("fifo-1", "2", "0", "0");
 await reconcile("fifo-2", "0", "1", "0");
 await reconcile("fifo-3", "1", "0", "0");
 await reconcile("fifo-4", "0", "0", "1");
 await reconcile("fifo-5", "0", "1", "0");

 assert.equal(String(db.state.usage!.consumedQuantity), "3");
 assert.equal(String(db.state.usage!.returnedQuantity), "2");
 assert.equal(String(db.state.usage!.wastedQuantity), "1");
 assert.equal(String(db.state.usage!.issuedQuantity.sub(db.state.usage!.consumedQuantity).sub(db.state.usage!.returnedQuantity).sub(db.state.usage!.wastedQuantity)), "0");
 assert.equal(String(db.state.usage!.totalCost), "420");
 assert.equal(String(db.state.layers[0]!.remainingQty), "1");
 assert.equal(String(db.state.layers[1]!.remainingQty), "1");
 assert.equal(String(db.state.movements.reduce((sum, movement) => sum.add(movement.quantity), new Prisma.Decimal(0))), "2");

 const consumedCost = db.state.eventAllocations.reduce((sum, row) => sum.add((row.consumedQuantity as Prisma.Decimal).mul(row.unitCostSnapshot as Prisma.Decimal)), new Prisma.Decimal(0));
 const wastedCost = db.state.eventAllocations.reduce((sum, row) => sum.add((row.wastedQuantity as Prisma.Decimal).mul(row.unitCostSnapshot as Prisma.Decimal)), new Prisma.Decimal(0));
 const returnedValue = db.state.eventAllocations.reduce((sum, row) => sum.add((row.returnedQuantity as Prisma.Decimal).mul(row.unitCostSnapshot as Prisma.Decimal)), new Prisma.Decimal(0));
 assert.equal(String(consumedCost), "300");
 assert.equal(String(wastedCost), "120");
 assert.equal(String(returnedValue), "220");
 assert.deepEqual(db.state.eventAllocations.map(row => row.materialCostAllocationId), ["alloc-a", "alloc-a", "alloc-a", "alloc-b", "alloc-b"]);
});

test("reconciliation rejects cumulative and per-FIFO-allocation overage", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "0", unitCost: "10" }]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("3"), consumedQuantity: dec("2"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("20"), issueReference: "ISS-0001", issuedValue: dec("30") };
 db.state.issueAllocations = [{ id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("3"), returnedQuantity: dec("0"), unitCostSnapshot: dec("10") }];
 t.after(txStub(db.tx));
 await assert.rejects(recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: "over-total", consumedQuantity: "1.001", returnedQuantity: "0", wastedQuantity: "0" }), /Cumulative reconciliation cannot exceed/);
 // Corrupt aggregate/allocation history cannot be extended beyond its remaining layer allocation.
 db.state.usage!.consumedQuantity = dec("0");
 db.state.issueAllocations[0]!.allocatedQuantity = dec("0.5");
 await assert.rejects(recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: "over-allocation", consumedQuantity: "1", returnedQuantity: "0", wastedQuantity: "0" }), /remaining FIFO allocation quantity/);
 assert.equal(db.state.events.length, 0);
});

test("identical reconciliation retry does not create a second event or return movement; changed payload conflicts", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "0", unitCost: "10" }]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("2"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), issueReference: "ISS-0001", issuedValue: dec("20") };
 db.state.issueAllocations = [{ id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("2"), returnedQuantity: dec("0"), unitCostSnapshot: dec("10") }];
 t.after(txStub(db.tx));
 const input = { idempotencyKey: "return-retry", consumedQuantity: "0", returnedQuantity: "1", wastedQuantity: "0" };
 const first = await recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", input);
 const replay = await recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", input);
 assert.equal(first.replayed, false);
 assert.equal(replay.replayed, true);
 assert.equal(db.state.events.length, 1);
 assert.equal(db.state.movements.length, 1);
 await assert.rejects(recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { ...input, returnedQuantity: "0.5" }), ProductionIdempotencyConflictError);
 await assert.rejects(recordReconciliationEvent("biz", "b1", "usage-other", "membership-1", input), ProductionIdempotencyConflictError);
 assert.equal(db.state.movements.length, 1);
});

test("legacy aggregate usage is reconciled without fabricating prior events or references", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "1", unitCost: "10" }]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("3"), consumedQuantity: dec("1"), returnedQuantity: dec("1"), wastedQuantity: dec("0"), totalCost: dec("10"), issueReference: null, issuedValue: null };
 db.state.issueAllocations = [{ id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("3"), returnedQuantity: dec("1"), unitCostSnapshot: dec("10") }];
 t.after(txStub(db.tx));
 await recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: "legacy-next", consumedQuantity: "1", returnedQuantity: "0", wastedQuantity: "0" });
 assert.equal(db.state.usage!.issueReference, null);
 assert.equal(db.state.events.length, 1);
 assert.equal(String(db.state.usage!.consumedQuantity), "2");
});

test("legacy issue reads preserve recordedAt and null historical snapshots", async t => {
 const recordedAt = new Date("2026-12-01T10:00:00.000Z");
 const usage = { id: "legacy-usage", issueReference: null, issuedAt: null, issuedValue: null, recordedAt,
  issuedQuantity: dec("2"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"),
  material: { id: "m1", unit: { code: "m" } }, employee: null, issuedBy: null, costAllocations: [], reconciliationEvents: [] };
 const restore = stub(prisma.productionMaterialUsage, "findMany", (async () => [usage]) as never);
 t.after(restore);
 const [result] = await getUsage("biz", "b1");
 assert.equal(result?.isLegacyIssue, true);
 assert.equal(result?.issuedAt, recordedAt);
 assert.equal(result?.issuedValue, null);
 assert.equal(result?.costBreakdownStatus, "LEGACY_AGGREGATE");
 assert.deepEqual(result?.reconciliationEvents, []);
});

test("cumulative PATCH compatibility adapter is idempotent and preserves append-only event calls", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "0", unitCost: "10" }]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("3"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), issueReference: "ISS-0001", issuedValue: dec("30") };
 db.state.issueAllocations = [{ id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("3"), returnedQuantity: dec("0"), unitCostSnapshot: dec("10") }];
 t.after(txStub(db.tx));
 const input = { consumedQuantity: "2", returnedQuantity: "0", wastedQuantity: "0" };
 await reconcileUsage("biz", "b1", "usage-1", "membership-1", input);
 await reconcileUsage("biz", "b1", "usage-1", "membership-1", input);
 assert.equal(db.state.events.length, 1);
 assert.equal(String(db.state.usage!.consumedQuantity), "2");
});

test("concurrent identical material issue retries create one issue and one movement in a serialized transaction simulation", async t => {
 const db = productionMaterialDb("10", [{ id: "layer-a", remainingQty: "10", unitCost: "2" }]);
 t.after(serializedTxStub(db.tx));
 const input = { materialId: "m1", quantity: "3", idempotencyKey: "concurrent-issue" };
 const results = await Promise.all([
  issueMaterial("biz", "b1", "membership-1", input),
  issueMaterial("biz", "b1", "membership-1", input),
 ]);
 assert.equal(results[0]!.id, results[1]!.id);
 assert.equal(db.state.movements.length, 1);
 assert.equal(String(db.state.layers[0]!.remainingQty), "7");
});

test("concurrent reconciliation attempts cannot cumulatively exceed an issue in a serialized transaction simulation", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "0", unitCost: "10" }]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("3"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), issueReference: "ISS-0001", issuedValue: dec("30") };
 db.state.issueAllocations = [{ id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("3"), returnedQuantity: dec("0"), unitCostSnapshot: dec("10") }];
 t.after(serializedTxStub(db.tx));
 const settled = await Promise.allSettled([
  recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: "concurrent-a", consumedQuantity: "2", returnedQuantity: "0", wastedQuantity: "0" }),
  recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: "concurrent-b", consumedQuantity: "2", returnedQuantity: "0", wastedQuantity: "0" }),
 ]);
 assert.equal(settled.filter(result => result.status === "fulfilled").length, 1);
 assert.equal(db.state.events.length, 1);
 assert.equal(String(db.state.usage!.consumedQuantity), "2");
});

test("failed return movement rolls back the event, FIFO restoration, allocation and cache updates", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "0", unitCost: "10" }]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("2"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), issueReference: "ISS-0001", issuedValue: dec("20") };
 db.state.issueAllocations = [{ id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("2"), returnedQuantity: dec("0"), unitCostSnapshot: dec("10") }];
 db.tx.stockMovement.create = async () => { throw new Error("simulated movement write failure"); };
 t.after(rollbackTxStub(db));
 await assert.rejects(recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: "rollback-return", consumedQuantity: "0", returnedQuantity: "1", wastedQuantity: "0" }), /simulated movement write failure/);
 assert.equal(db.state.events.length, 0);
 assert.equal(db.state.eventAllocations.length, 0);
 assert.equal(String(db.state.layers[0]!.remainingQty), "0");
 assert.equal(String(db.state.issueAllocations[0]!.returnedQuantity), "0");
 assert.equal(String(db.state.usage!.returnedQuantity), "0");
});

test("reconciliation history is insert-only in services and migration triggers reject updates/deletes", async t => {
 const db = productionMaterialDb("0", [{ id: "layer-a", remainingQty: "0", unitCost: "10" }]);
 db.state.usage = { id: "usage-1", businessId: "biz", productionBatchId: "b1", materialId: "m1", issuedQuantity: dec("1"), consumedQuantity: dec("0"), returnedQuantity: dec("0"), wastedQuantity: dec("0"), totalCost: dec("0"), issueReference: "ISS-0001", issuedValue: dec("10") };
 db.state.issueAllocations = [{ id: "alloc-a", materialCostLayerId: "layer-a", allocatedQuantity: dec("1"), returnedQuantity: dec("0"), unitCostSnapshot: dec("10") }];
 let eventMutations = 0;
 db.tx.productionMaterialReconciliationEvent.update = async () => { eventMutations += 1; throw new Error("event history mutation is forbidden"); };
 db.tx.productionMaterialReconciliationEvent.delete = async () => { eventMutations += 1; throw new Error("event history mutation is forbidden"); };
 t.after(txStub(db.tx));
 await recordReconciliationEvent("biz", "b1", "usage-1", "membership-1", { idempotencyKey: "append-only-test", consumedQuantity: "1", returnedQuantity: "0", wastedQuantity: "0" });
 assert.equal(eventMutations, 0);
 const sql = readFileSync(new URL("../prisma/migrations/20261216120000_production_material_reconciliation_events/migration.sql", import.meta.url), "utf8");
 assert.match(sql, /BEFORE UPDATE OR DELETE ON "ProductionMaterialReconciliationEvent"/);
 assert.match(sql, /BEFORE UPDATE OR DELETE ON "ProductionMaterialReconciliationAllocation"/);
 assert.match(sql, /BEFORE TRUNCATE ON "ProductionMaterialReconciliationEvent"/);
 assert.match(sql, /BEFORE TRUNCATE ON "ProductionMaterialReconciliationAllocation"/);
 assert.match(sql, /"issueReference" IS NULL[\s\S]*"issuedValue" IS NULL/);
 assert.match(sql, /"issueReference" IS NOT NULL[\s\S]*"idempotencyKey" IS NOT NULL[\s\S]*"requestHash" ~ '\^\[0-9a-f\]\{64\}\$'/);
 assert.match(sql, /"issuedQuantity" > 0[\s\S]*"consumedQuantity" >= 0[\s\S]*"totalCost" >= 0/);
});

test("production status rejects invalid transitions and incomplete reconciliation",async t=>{let status="PLANNED";const batch={id:"b",orderId:"o1",status,plannedQuantity:2,completedQuantity:0,materialUsages:[{issuedQuantity:dec("2"),consumedQuantity:dec("0"),returnedQuantity:dec("0"),wastedQuantity:dec("0")} ]};const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({...batch,status}),update:async(a:{data:{status:string}})=>{status=a.data.status;return {status}}}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",2),/Cannot change production status/);status="IN_PROGRESS";await assert.rejects(updateBatchStatus("biz","b","COMPLETED",2),/Material usage must be reconciled/);});

test("batch cannot be completed below planned quantity",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:2,materialUsages:[]})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",4),/must equal planned quantity.*4 of 5/);});

test("batch cannot report completed quantity above planned quantity",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:2,materialUsages:[]})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",6),/Completed quantity cannot exceed planned quantity/);});

test("IN_PROGRESS batch can record partial completed quantity without changing status", async t => {
 let saved: Record<string, unknown> | undefined;
 const batch = { id: "b1", orderId: "o1", status: "IN_PROGRESS", plannedQuantity: 20, completedQuantity: 0, startDate: new Date("2026-12-01T00:00:00.000Z"), materialUsages: [] };
 const tx = {
  $queryRaw: async () => [],
  productionBatch: {
   findFirst: async (args?: { select?: unknown }) => args?.select ? { orderId: "o1" } : batch,
   update: async (args: { data: Record<string, unknown> }) => { saved = args.data; return { ...batch, ...args.data }; },
  },
 };
 t.after(txStub(tx));
 const result = await updateBatchStatus("biz", "b1", undefined, 5) as { status: string; completedQuantity: number };
 assert.equal(result.status, "IN_PROGRESS");
 assert.equal(result.completedQuantity, 5);
 assert.equal(saved?.completedQuantity, 5);
 assert.equal(Object.hasOwn(saved ?? {}, "status"), false);
});

test("quantity-only progress updates are rejected before a batch enters IN_PROGRESS", async t => {
 const batch = { id: "b1", orderId: "o1", status: "PLANNED", plannedQuantity: 20, completedQuantity: 0, materialUsages: [] };
 const tx = {
  $queryRaw: async () => [],
  productionBatch: { findFirst: async (args?: { select?: unknown }) => args?.select ? { orderId: "o1" } : batch },
 };
 t.after(txStub(tx));
 await assert.rejects(updateBatchStatus("biz", "b1", undefined, 5), /only be updated while a batch is IN_PROGRESS/);
});

test("IN_PROGRESS batch can transition to COMPLETED when quantity reaches the plan", async t => {
 let saved: Record<string, unknown> | undefined;
 const batch = { id: "b1", orderId: "o1", status: "IN_PROGRESS", plannedQuantity: 20, completedQuantity: 15, startDate: new Date("2026-12-01T00:00:00.000Z"), materialUsages: [] };
 const tx = {
  $queryRaw: async () => [],
  productionBatch: {
   findFirst: async (args?: { select?: unknown }) => args?.select ? { orderId: "o1" } : batch,
   update: async (args: { data: Record<string, unknown> }) => { saved = args.data; return { ...batch, ...args.data }; },
  },
 };
 t.after(txStub(tx));
 const result = await updateBatchStatus("biz", "b1", "COMPLETED", 20) as { status: string; completedQuantity: number };
 assert.equal(result.status, "COMPLETED");
 assert.equal(result.completedQuantity, 20);
 assert.equal(saved?.status, "COMPLETED");
});

test("batch cancellation cannot leave an IN_PRODUCTION order with no active batch",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:0,materialUsages:[]}),count:async()=>1},customerOrder:{findFirst:async()=>({status:"IN_PRODUCTION"})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","CANCELLED"),/must retain at least one active production batch/);});

test("batch cancellation is allowed when another active batch remains",async t=>{let changed=false;const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:0,materialUsages:[]}),count:async()=>2,update:async()=>{changed=true;return {status:"CANCELLED"}}},customerOrder:{findFirst:async()=>({status:"IN_PRODUCTION"})}};t.after(txStub(tx));await updateBatchStatus("biz","b","CANCELLED");assert.equal(changed,true);});

test("cost sheet includes material, labor, other costs, break-even and markup",async t=>{let stored:Record<string,unknown>|undefined;const tx={productionBatch:{findFirst:async()=>({id:"b"})},productionMaterialUsage:{findMany:async()=>[{totalCost:dec("30.00")} ]},productionCostSheet:{upsert:async(a:{create:Record<string,unknown>})=>(stored=a.create,a.create)}};t.after(txStub(tx));await saveCostSheet("biz","b",{laborCost:"20.00",otherDirectCost:"10.00",costedQuantity:3,markupPercent:"20.00"});assert.equal(String(stored!.materialCost),"30");assert.equal(String(stored!.totalDirectCost),"60");assert.equal(String(stored!.breakEvenUnitPrice),"20");assert.equal(String(stored!.suggestedUnitPrice),"24");});

test("saving a cost sheet returns the saved nonzero markup percentage and per-unit amount", async t => {
  const tx = {
    productionBatch: { findFirst: async () => ({ id: "b1" }) },
    productionMaterialUsage: { findMany: async () => [{ totalCost: dec("4254.00") }] },
    productionCostSheet: {
      upsert: async ({ create }: { create: Record<string, unknown> }) => create,
    },
  };
  t.after(txStub(tx));

  const sheet = await saveCostSheet("biz", "b1", {
    laborCost: "0",
    otherDirectCost: "0",
    costedQuantity: 20,
    markupPercent: "5",
  }) as { breakEvenUnitPrice: Prisma.Decimal; markupPercent: Prisma.Decimal; markupAmount: string; suggestedUnitPrice: Prisma.Decimal };

  assert.equal(String(sheet.markupPercent), "5");
  assert.equal(sheet.markupAmount, "10.635");
  assert.equal(String(sheet.breakEvenUnitPrice), "212.7");
  assert.equal(String(sheet.suggestedUnitPrice), "223.34");
});

test("retrieving a cost sheet preserves its saved markup percentage and derives its per-unit amount", async t => {
  const sheet = {
    id: "sheet-1",
    businessId: "biz",
    productionBatchId: "b1",
    breakEvenUnitPrice: dec("212.70"),
    markupPercent: dec("5.00"),
    suggestedUnitPrice: dec("223.34"),
  };
  t.after(stub(prisma.productionCostSheet, "findFirst", (async () => sheet) as never));

  const result = await getCostSheet("biz", "b1");

  assert.equal(result?.markupPercent.toString(), "5");
  assert.equal(result?.markupAmount, "10.635");
  assert.equal(result?.suggestedUnitPrice.toString(), "223.34");
});
