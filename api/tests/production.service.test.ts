import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import { createBatch, getMaterialSuggestions, issueMaterial, reconcileUsage, updateBatch, updateBatchStatus, saveCostSheet } from "../src/modules/production/production.service.js";

function stub(target: object, key: string, replacement: (...args: never[]) => unknown) { const original=Reflect.get(target,key); Reflect.set(target,key,replacement); return ()=>Reflect.set(target,key,original); }
function txStub(tx: object) { return stub(prisma,"$transaction",(async (callback:(t:object)=>Promise<unknown>)=>callback(tx)) as never); }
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

function issueDb(stock:string,layers:Array<{id:string;remainingQty:string;unitCost:string}>) { const state={stock:dec(stock),layers:layers.map(x=>({...x,remainingQty:dec(x.remainingQty),unitCost:dec(x.unitCost)})),usageData:undefined as Record<string,unknown>|undefined,movements:[] as Record<string,unknown>[]}; const tx={ $queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b1"})},material:{findFirst:async()=>({id:"m1"})},employee:{findFirst:async()=>({id:"e1"})},stockMovement:{aggregate:async()=>({_sum:{quantity:state.stock}}),create:async(a:{data:Record<string,unknown>})=>{state.movements.push(a.data);return a.data}},materialCostLayer:{findMany:async()=>state.layers,update:async(a:{where:{id:string};data:Record<string,unknown>})=>{const l=state.layers.find(x=>x.id===a.where.id)!;const decrement=(a.data.remainingQty as {decrement:Prisma.Decimal}|undefined)?.decrement;if(decrement)l.remainingQty=l.remainingQty.sub(decrement);if((a.data.status as string)==="DEPLETED")l.remainingQty=dec("0");return l}},productionMaterialUsage:{create:async(a:{data:Record<string,unknown>})=>{state.usageData=a.data;state.stock=state.stock.sub(a.data.issuedQuantity as Prisma.Decimal);return {id:"u1",...a.data}}}}; return {state,tx}; }

test("material issue uses FIFO layers and creates a single outbound stock movement",async t=>{const db=issueDb("10",[{id:"l1",remainingQty:"2",unitCost:"3.00"},{id:"l2",remainingQty:"8",unitCost:"5.00"}]);t.after(txStub(db.tx));const result=await issueMaterial("biz","b1",{materialId:"m1",quantity:"4"}) as {id:string};assert.equal(result.id,"u1");const nested=db.state.usageData!.costAllocations as {create:Array<{allocatedQuantity:Prisma.Decimal;materialCostLayer:{connect:{id:string}}}>};assert.deepEqual(nested.create.map(a=>[a.materialCostLayer.connect.id,String(a.allocatedQuantity)]),[["l1","2"],["l2","2"]]);assert.equal(String(db.state.layers[0]!.remainingQty),"0");assert.equal(String(db.state.layers[1]!.remainingQty),"6");assert.equal(db.state.movements.length,1);assert.equal(String(db.state.movements[0]!.quantity),"-4");});

test("material issue rejects insufficient stock before creating usage",async t=>{const db=issueDb("2",[{id:"l1",remainingQty:"2",unitCost:"3"}]);t.after(txStub(db.tx));await assert.rejects(issueMaterial("biz","b1",{materialId:"m1",quantity:"3"}),/Insufficient available stock/);assert.equal(db.state.usageData,undefined);});

test("material reconciliation restores returned units to FIFO layers and stock, and charges waste once", async t => {
 let updateData: Record<string, unknown> | undefined;
 const movements: Record<string, unknown>[] = [];
 const allocations = [
  { id: "a1", materialCostLayerId: "l1", allocatedQuantity: dec("2"), returnedQuantity: dec("0"), unitCostSnapshot: dec("3") },
  { id: "a2", materialCostLayerId: "l2", allocatedQuantity: dec("2"), returnedQuantity: dec("0"), unitCostSnapshot: dec("5") },
 ];
 const layers = [{ id: "l1", remainingQty: dec("0") }, { id: "l2", remainingQty: dec("6") }];
 const tx = {
  $queryRaw: async () => [],
  productionMaterialUsage: {
   findFirst: async () => ({ id: "u1", businessId: "biz", materialId: "m1", issuedQuantity: dec("4"), returnedQuantity: dec("0"), costAllocations: allocations }),
   update: async (args: { data: Record<string, unknown> }) => (updateData = args.data, { ...args.data }),
   findMany: async () => [{ totalCost: dec("8") }],
  },
  materialCostAllocation: {
   findMany: async () => allocations,
   update: async (args: { where: { id: string }; data: { returnedQuantity: { increment: Prisma.Decimal } } }) => {
    const allocation = allocations.find((row) => row.id === args.where.id)!;
    allocation.returnedQuantity = allocation.returnedQuantity.add(args.data.returnedQuantity.increment);
   },
  },
  materialCostLayer: {
   update: async (args: { where: { id: string }; data: { remainingQty: { increment: Prisma.Decimal } } }) => {
    const layer = layers.find((row) => row.id === args.where.id)!;
    layer.remainingQty = layer.remainingQty.add(args.data.remainingQty.increment);
   },
  },
  stockMovement: { create: async (args: { data: Record<string, unknown> }) => (movements.push(args.data), args.data) },
  productionCostSheet: { findUnique: async () => null },
 };
 t.after(txStub(tx));
 await reconcileUsage("biz", "b1", "u1", { consumedQuantity: "1", returnedQuantity: "2", wastedQuantity: "1" });
 assert.equal(String(layers[0]!.remainingQty), "2");
 assert.equal(String(layers[1]!.remainingQty), "6");
 assert.equal(String(updateData!.totalCost), "10");
 assert.equal(String(updateData!.consumedQuantity), "1");
 assert.equal(String(updateData!.wastedQuantity), "1");
 assert.equal(movements.length, 1);
 assert.equal(String(movements[0]!.quantity), "2");
 assert.equal(movements[0]!.movementType, "PRODUCTION_RETURN");
});

test("reconciliation enforces issued equals consumed plus returned plus wasted",async t=>{const tx={$queryRaw:async()=>[],productionMaterialUsage:{findFirst:async()=>({id:"u",issuedQuantity:dec("3"),returnedQuantity:dec("0"),costAllocations:[]})}};t.after(txStub(tx));await assert.rejects(reconcileUsage("biz","b","u",{consumedQuantity:"1",returnedQuantity:"1",wastedQuantity:"0"}),/must equal consumed/);});

test("production status rejects invalid transitions and incomplete reconciliation",async t=>{let status="PLANNED";const batch={id:"b",orderId:"o1",status,plannedQuantity:2,completedQuantity:0,materialUsages:[{issuedQuantity:dec("2"),consumedQuantity:dec("0"),returnedQuantity:dec("0"),wastedQuantity:dec("0")} ]};const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({...batch,status}),update:async(a:{data:{status:string}})=>{status=a.data.status;return {status}}}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",2),/Cannot change production status/);status="IN_PROGRESS";await assert.rejects(updateBatchStatus("biz","b","COMPLETED",2),/Material usage must be reconciled/);});

test("batch cannot be completed below planned quantity",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:2,materialUsages:[]})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",4),/must equal planned quantity.*4 of 5/);});

test("batch cannot report completed quantity above planned quantity",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:2,materialUsages:[]})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",6),/Completed quantity cannot exceed planned quantity/);});

test("batch cancellation cannot leave an IN_PRODUCTION order with no active batch",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:0,materialUsages:[]}),count:async()=>1},customerOrder:{findFirst:async()=>({status:"IN_PRODUCTION"})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","CANCELLED"),/must retain at least one active production batch/);});

test("batch cancellation is allowed when another active batch remains",async t=>{let changed=false;const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:0,materialUsages:[]}),count:async()=>2,update:async()=>{changed=true;return {status:"CANCELLED"}}},customerOrder:{findFirst:async()=>({status:"IN_PRODUCTION"})}};t.after(txStub(tx));await updateBatchStatus("biz","b","CANCELLED");assert.equal(changed,true);});

test("cost sheet includes material, labor, other costs, break-even and markup",async t=>{let stored:Record<string,unknown>|undefined;const tx={productionBatch:{findFirst:async()=>({id:"b"})},productionMaterialUsage:{findMany:async()=>[{totalCost:dec("30.00")} ]},productionCostSheet:{upsert:async(a:{create:Record<string,unknown>})=>(stored=a.create,a.create)}};t.after(txStub(tx));await saveCostSheet("biz","b",{laborCost:"20.00",otherDirectCost:"10.00",costedQuantity:3,markupPercent:"20.00"});assert.equal(String(stored!.materialCost),"30");assert.equal(String(stored!.totalDirectCost),"60");assert.equal(String(stored!.breakEvenUnitPrice),"20");assert.equal(String(stored!.suggestedUnitPrice),"24");});
