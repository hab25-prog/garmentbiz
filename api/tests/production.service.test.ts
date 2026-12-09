import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import { createBatch, issueMaterial, reconcileUsage, updateBatchStatus, saveCostSheet } from "../src/modules/production/production.service.js";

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

function issueDb(stock:string,layers:Array<{id:string;remainingQty:string;unitCost:string}>) { const state={stock:dec(stock),layers:layers.map(x=>({...x,remainingQty:dec(x.remainingQty),unitCost:dec(x.unitCost)})),usageData:undefined as Record<string,unknown>|undefined,movements:[] as Record<string,unknown>[]}; const tx={ $queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b1"})},material:{findFirst:async()=>({id:"m1"})},employee:{findFirst:async()=>({id:"e1"})},stockMovement:{aggregate:async()=>({_sum:{quantity:state.stock}}),create:async(a:{data:Record<string,unknown>})=>{state.movements.push(a.data);return a.data}},materialCostLayer:{findMany:async()=>state.layers,update:async(a:{where:{id:string};data:Record<string,unknown>})=>{const l=state.layers.find(x=>x.id===a.where.id)!;const decrement=(a.data.remainingQty as {decrement:Prisma.Decimal}|undefined)?.decrement;if(decrement)l.remainingQty=l.remainingQty.sub(decrement);if((a.data.status as string)==="DEPLETED")l.remainingQty=dec("0");return l}},productionMaterialUsage:{create:async(a:{data:Record<string,unknown>})=>{state.usageData=a.data;state.stock=state.stock.sub(a.data.issuedQuantity as Prisma.Decimal);return {id:"u1",...a.data}}}}; return {state,tx}; }

test("material issue uses FIFO layers and creates a single outbound stock movement",async t=>{const db=issueDb("10",[{id:"l1",remainingQty:"2",unitCost:"3.00"},{id:"l2",remainingQty:"8",unitCost:"5.00"}]);t.after(txStub(db.tx));const result=await issueMaterial("biz","b1",{materialId:"m1",quantity:"4"}) as {id:string};assert.equal(result.id,"u1");const nested=db.state.usageData!.costAllocations as {create:Array<{allocatedQuantity:Prisma.Decimal;materialCostLayer:{connect:{id:string}}}>};assert.deepEqual(nested.create.map(a=>[a.materialCostLayer.connect.id,String(a.allocatedQuantity)]),[["l1","2"],["l2","2"]]);assert.equal(String(db.state.layers[0]!.remainingQty),"0");assert.equal(String(db.state.layers[1]!.remainingQty),"6");assert.equal(db.state.movements.length,1);assert.equal(String(db.state.movements[0]!.quantity),"-4");});

test("material issue rejects insufficient stock before creating usage",async t=>{const db=issueDb("2",[{id:"l1",remainingQty:"2",unitCost:"3"}]);t.after(txStub(db.tx));await assert.rejects(issueMaterial("biz","b1",{materialId:"m1",quantity:"3"}),/Insufficient available stock/);assert.equal(db.state.usageData,undefined);});

test("material reconciliation restores returned units to allocated FIFO layers and charges waste once",async t=>{let updateData:Record<string,unknown>|undefined;const allocations=[{id:"a1",materialCostLayerId:"l1",allocatedQuantity:dec("2"),returnedQuantity:dec("0"),unitCostSnapshot:dec("3")},{id:"a2",materialCostLayerId:"l2",allocatedQuantity:dec("2"),returnedQuantity:dec("0"),unitCostSnapshot:dec("5")}];const layers=[{id:"l1",remainingQty:dec("0")},{id:"l2",remainingQty:dec("6")}];const tx={$queryRaw:async()=>[],productionMaterialUsage:{findFirst:async()=>({id:"u1",businessId:"biz",materialId:"m1",issuedQuantity:dec("4"),returnedQuantity:dec("0"),costAllocations:allocations}),update:async(a:{data:Record<string,unknown>})=>(updateData=a.data,{...a.data}),findMany:async()=>[{totalCost:dec("8")}]},materialCostAllocation:{findMany:async()=>allocations,update:async(a:{where:{id:string};data:{returnedQuantity:{increment:Prisma.Decimal}}})=>{const x=allocations.find(y=>y.id===a.where.id)!;x.returnedQuantity=x.returnedQuantity.add(a.data.returnedQuantity.increment);}},materialCostLayer:{update:async(a:{where:{id:string};data:{remainingQty:{increment:Prisma.Decimal}}})=>{const x=layers.find(y=>y.id===a.where.id)!;x.remainingQty=x.remainingQty.add(a.data.remainingQty.increment);}},stockMovement:{create:async()=>({})},productionCostSheet:{findUnique:async()=>null},};t.after(txStub(tx));await reconcileUsage("biz","b1","u1",{consumedQuantity:"1",returnedQuantity:"2",wastedQuantity:"1"});assert.equal(String(layers[0]!.remainingQty),"2");assert.equal(String(layers[1]!.remainingQty),"6");assert.equal(String(updateData!.totalCost),"10");assert.equal(String(updateData!.consumedQuantity),"1");assert.equal(String(updateData!.wastedQuantity),"1");});

test("reconciliation enforces issued equals consumed plus returned plus wasted",async t=>{const tx={$queryRaw:async()=>[],productionMaterialUsage:{findFirst:async()=>({id:"u",issuedQuantity:dec("3"),returnedQuantity:dec("0"),costAllocations:[]})}};t.after(txStub(tx));await assert.rejects(reconcileUsage("biz","b","u",{consumedQuantity:"1",returnedQuantity:"1",wastedQuantity:"0"}),/must equal consumed/);});

test("production status rejects invalid transitions and incomplete reconciliation",async t=>{let status="PLANNED";const batch={id:"b",orderId:"o1",status,plannedQuantity:2,completedQuantity:0,materialUsages:[{issuedQuantity:dec("2"),consumedQuantity:dec("0"),returnedQuantity:dec("0"),wastedQuantity:dec("0")} ]};const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({...batch,status}),update:async(a:{data:{status:string}})=>{status=a.data.status;return {status}}}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",2),/Cannot change production status/);status="IN_PROGRESS";await assert.rejects(updateBatchStatus("biz","b","COMPLETED",2),/Material usage must be reconciled/);});

test("batch cannot be completed below planned quantity",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:2,materialUsages:[]})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",4),/must equal planned quantity.*4 of 5/);});

test("batch cannot report completed quantity above planned quantity",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:2,materialUsages:[]})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","COMPLETED",6),/Completed quantity cannot exceed planned quantity/);});

test("batch cancellation cannot leave an IN_PRODUCTION order with no active batch",async t=>{const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:0,materialUsages:[]}),count:async()=>1},customerOrder:{findFirst:async()=>({status:"IN_PRODUCTION"})}};t.after(txStub(tx));await assert.rejects(updateBatchStatus("biz","b","CANCELLED"),/must retain at least one active production batch/);});

test("batch cancellation is allowed when another active batch remains",async t=>{let changed=false;const tx={$queryRaw:async()=>[],productionBatch:{findFirst:async()=>({id:"b",orderId:"o1",status:"IN_PROGRESS",plannedQuantity:5,completedQuantity:0,materialUsages:[]}),count:async()=>2,update:async()=>{changed=true;return {status:"CANCELLED"}}},customerOrder:{findFirst:async()=>({status:"IN_PRODUCTION"})}};t.after(txStub(tx));await updateBatchStatus("biz","b","CANCELLED");assert.equal(changed,true);});

test("cost sheet includes material, labor, other costs, break-even and markup",async t=>{let stored:Record<string,unknown>|undefined;const tx={productionBatch:{findFirst:async()=>({id:"b"})},productionMaterialUsage:{findMany:async()=>[{totalCost:dec("30.00")} ]},productionCostSheet:{upsert:async(a:{create:Record<string,unknown>})=>(stored=a.create,a.create)}};t.after(txStub(tx));await saveCostSheet("biz","b",{laborCost:"20.00",otherDirectCost:"10.00",costedQuantity:3,markupPercent:"20.00"});assert.equal(String(stored!.materialCost),"30");assert.equal(String(stored!.totalDirectCost),"60");assert.equal(String(stored!.breakEvenUnitPrice),"20");assert.equal(String(stored!.suggestedUnitPrice),"24");});
