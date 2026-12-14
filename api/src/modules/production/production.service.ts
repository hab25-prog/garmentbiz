import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { nextBusinessCode } from "../business-codes/business-codes.service.js";

const D = Prisma.Decimal;
type Tx = Prisma.TransactionClient;
function batchInclude(includeEmployeeDetails: boolean) {
  return {
    order: { include: { customer: true } },
    orderItem: { include: { product: true } },
    employee: includeEmployeeDetails
      ? true
      : { select: { id: true, fullName: true, employeeCode: true, jobTitle: true, isActive: true } },
    materialUsages: { include: { material: { include: { unit: true } }, costAllocations: { include: { materialCostLayer: true } } } },
    sizeAllocations: { orderBy: { productSizeId: "asc" } },
    costSheet: true,
  } as const;
}
function decimal(value: unknown, name: string, scale: number, allowZero = true) { let v: Prisma.Decimal; try { v = new D(String(value)); } catch { throw new Error(`${name} must be a valid number`); } if (!v.isFinite() || v.isNegative() || (!allowZero && v.isZero()) || v.decimalPlaces() > scale) throw new Error(`${name} must be ${allowZero ? "non-negative" : "positive"} with at most ${scale} decimal places`); return v; }
function validDate(value: unknown, name: string) { if (value === undefined || value === null || value === "") return undefined; if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`${name} must be a valid date`); return new Date(value); }
function isRetryableTransactionError(error: unknown) { return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034"; }
async function withSerializableRetry<T>(operation: (tx: Tx) => Promise<T>): Promise<T> { for (let attempt = 0; attempt < 3; attempt++) { try { return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); } catch (error) { if (!isRetryableTransactionError(error) || attempt === 2) throw error; } } throw new Error("The production update could not be completed. Please try again."); }
export interface BatchSizeAllocationInput {
  orderItemSizeId: string;
  quantity: number;
}

export async function createBatch(
  businessId: string,
  input: { orderId: string; orderItemId?: string; employeeId?: string; plannedQuantity: number; startDate?: string; notes?: string; sizeAllocations?: BatchSizeAllocationInput[] },
  includeEmployeeDetails = false,
) {
  if (!Number.isInteger(input.plannedQuantity) || input.plannedQuantity <= 0) throw new Error("Planned quantity must be a positive whole number");
  return withSerializableRetry(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${input.orderId} AND "businessId" = ${businessId} FOR UPDATE`;
    const order = await tx.customerOrder.findFirst({ where: { id: input.orderId, businessId }, include: { items: true } });
    if (!order) throw new Error("Order not found for this business");
    if (!["CONFIRMED", "IN_PRODUCTION"].includes(order.status)) throw new Error("Order must be confirmed before production");
    const item = input.orderItemId
      ? order.items.find((candidate) => candidate.id === input.orderItemId)
      : order.items.length === 1 ? order.items[0] : undefined;
    if (!item) throw new Error("A valid order item is required");

    const allocations = input.sizeAllocations ?? [];
    if (item.sizingMethod === "STANDARD") {
      if (allocations.length === 0) throw new Error("Standard-sized batches require size allocations");
      const seen = new Set<string>();
      let allocationTotal = 0;
      for (const allocation of allocations) {
        if (!allocation || typeof allocation.orderItemSizeId !== "string" || !allocation.orderItemSizeId.trim()) throw new Error("A valid order item size is required");
        if (seen.has(allocation.orderItemSizeId)) throw new Error("Duplicate size allocations are not allowed");
        seen.add(allocation.orderItemSizeId);
        if (!Number.isSafeInteger(allocation.quantity) || allocation.quantity <= 0) throw new Error("Size allocation quantities must be positive whole numbers");
        allocationTotal += allocation.quantity;
      }
      if (!Number.isSafeInteger(allocationTotal) || allocationTotal !== input.plannedQuantity) throw new Error("Size allocation quantities must equal the planned quantity");
    } else if (allocations.length > 0) {
      throw new Error("Size allocations are only allowed for standard-sized order items");
    }

    const existing = await tx.productionBatch.aggregate({ where: { businessId, orderId: order.id, orderItemId: item.id, status: { not: "CANCELLED" } }, _sum: { plannedQuantity: true } });
    if ((existing._sum.plannedQuantity ?? 0) + input.plannedQuantity > item.quantity) throw new Error("Planned quantity exceeds remaining ordered quantity");
    if (input.employeeId && !await tx.employee.findFirst({ where: { id: input.employeeId, businessId, isActive: true }, select: { id: true } })) throw new Error("Employee not found for this business");

    const selectedSizes = allocations.length
      ? await tx.orderItemSize.findMany({
          where: { businessId, orderItemId: item.id, productId: item.productId, id: { in: allocations.map((allocation) => allocation.orderItemSizeId) } },
          select: { id: true, productId: true, productSizeId: true, sizeLabelSnapshot: true, quantity: true, productSize: { select: { isActive: true } } },
        })
      : [];
    const sizesById = new Map(selectedSizes.map((size) => [size.id, size]));
    if (selectedSizes.length !== allocations.length || allocations.some((allocation) => !sizesById.has(allocation.orderItemSizeId))) throw new Error("A selected size does not belong to this order item and business");
    if (selectedSizes.some((size) => !size.productSize.isActive)) throw new Error("Inactive product sizes cannot be allocated to a new batch");

    if (allocations.length) {
      // All batch creation for an order takes the order-row lock above. This
      // query therefore sees committed, non-cancelled sibling allocations
      // before this transaction validates its proposed per-size quantities.
      const siblingAllocations = await tx.productionBatchSizeAllocation.findMany({
        where: {
          businessId,
          orderId: order.id,
          orderItemId: item.id,
          productionBatch: { is: { status: { not: "CANCELLED" } } },
        },
        select: { orderItemSizeId: true, quantity: true },
      });
      const allocatedBySize = new Map<string, number>();
      for (const allocation of siblingAllocations) {
        allocatedBySize.set(
          allocation.orderItemSizeId,
          (allocatedBySize.get(allocation.orderItemSizeId) ?? 0) + allocation.quantity,
        );
      }
      for (const allocation of allocations) {
        const size = sizesById.get(allocation.orderItemSizeId)!;
        const cumulative = (allocatedBySize.get(allocation.orderItemSizeId) ?? 0) + allocation.quantity;
        if (!Number.isSafeInteger(cumulative) || cumulative > size.quantity) {
          throw new Error(`Size allocation exceeds the ordered quantity for ${size.sizeLabelSnapshot}`);
        }
      }
    }

    const startDate = validDate(input.startDate, "Start date");
    const batchNo = await nextBusinessCode(tx, businessId, "PRODUCTION_BATCH", "BAT");
    await tx.customerOrder.updateMany({ where: { id: order.id, businessId, status: "CONFIRMED" }, data: { status: "IN_PRODUCTION" } });
    const batch = await tx.productionBatch.create({
      data: { businessId, orderId: order.id, orderItemId: item.id, batchNo, plannedQuantity: input.plannedQuantity, ...(input.employeeId ? { employeeId: input.employeeId } : {}), ...(startDate ? { startDate } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}) },
      include: batchInclude(includeEmployeeDetails),
    });
    if (allocations.length) {
      await tx.productionBatchSizeAllocation.createMany({
        data: allocations.map((allocation) => {
          const size = sizesById.get(allocation.orderItemSizeId)!;
          return { businessId, orderId: order.id, productionBatchId: batch.id, orderItemId: item.id, productId: item.productId, orderItemSizeId: size.id, productSizeId: size.productSizeId, sizeLabelSnapshot: size.sizeLabelSnapshot, quantity: allocation.quantity };
        }),
      });
      const savedAllocations = await tx.productionBatchSizeAllocation.findMany({ where: { businessId, productionBatchId: batch.id }, orderBy: { productSizeId: "asc" } });
      return { ...batch, sizeAllocations: savedAllocations };
    }
    return batch;
  });
}
export async function getBatches(businessId:string, filters:{orderId?:string;status?:string;from?:string;to?:string}, includeEmployeeDetails = false) { return prisma.productionBatch.findMany({where:{businessId,...(filters.orderId?{orderId:filters.orderId}:{}),...(filters.status?{status:filters.status as never}:{}),...(filters.from||filters.to?{createdAt:{...(filters.from?{gte:validDate(filters.from,"from") as Date}:{}),...(filters.to?{lte:validDate(filters.to,"to") as Date}:{})}}:{})},include:batchInclude(includeEmployeeDetails),orderBy:{createdAt:"desc"}}); }
export async function getBatch(businessId:string,id:string, includeEmployeeDetails = false) { return prisma.productionBatch.findFirst({where:{businessId,id},include:batchInclude(includeEmployeeDetails)}); }
export async function updateBatch(
  businessId: string,
  id: string,
  input: { employeeId?: string | null; notes?: string | null; startDate?: string | null; plannedQuantity?: number },
  includeEmployeeDetails = false,
) {
  return withSerializableRetry(async (tx) => {
    const initial = await tx.productionBatch.findFirst({ where: { businessId, id }, select: { orderId: true } });
    if (!initial) return null;
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${initial.orderId} AND "businessId" = ${businessId} FOR UPDATE`;
    const batch = await tx.productionBatch.findFirst({ where: { businessId, id }, include: { orderItem: true, sizeAllocations: true } });
    if (!batch) return null;
    if (batch.status === "COMPLETED" || batch.status === "CANCELLED") throw new Error("Completed or cancelled batches cannot be edited");
    if (input.plannedQuantity !== undefined) {
      if (!Number.isInteger(input.plannedQuantity) || input.plannedQuantity <= 0) throw new Error("Planned quantity must be a positive whole number");
      if (batch.sizeAllocations?.length && input.plannedQuantity !== batch.plannedQuantity) throw new Error("Planned quantity cannot change after standard size allocations are recorded");
      const siblings = await tx.productionBatch.aggregate({ where: { businessId, orderId: batch.orderId, orderItemId: batch.orderItemId, id: { not: id }, status: { not: "CANCELLED" } }, _sum: { plannedQuantity: true } });
      if ((siblings._sum.plannedQuantity ?? 0) + input.plannedQuantity > (batch.orderItem?.quantity ?? input.plannedQuantity)) throw new Error("Planned quantity exceeds remaining ordered quantity");
    }
    if (input.employeeId && !await tx.employee.findFirst({ where: { id: input.employeeId, businessId, isActive: true }, select: { id: true } })) throw new Error("Employee not found for this business");
    const startDate = input.startDate === undefined ? undefined : input.startDate === null ? null : validDate(input.startDate, "Start date");
    return tx.productionBatch.update({ where: { id }, data: { ...(input.employeeId !== undefined ? { employeeId: input.employeeId } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}), ...(input.plannedQuantity !== undefined ? { plannedQuantity: input.plannedQuantity } : {}), ...(startDate !== undefined ? { startDate } : {}) }, include: batchInclude(includeEmployeeDetails) });
  });
}

export type MaterialSuggestionBasis = "STANDARD_SIZE_BOM" | "GENERAL_BOM" | "LEGACY_GENERAL_BOM" | "UNAVAILABLE";
export type MaterialSuggestionStatus = "SUFFICIENT" | "INSUFFICIENT_STOCK" | "INVENTORY_DISCREPANCY";

export interface MaterialSuggestion {
  materialId: string;
  materialName: string;
  unit: { name: string; code: string };
  requiredQuantity: string;
  /** Gross quantity issued from inventory to this batch. */
  previouslyIssuedQuantity: string;
  consumedQuantity: string;
  returnedQuantity: string;
  wastedQuantity: string;
  unreconciledQuantity: string;
  reconciliationStatus: "RECONCILED" | "INCOMPLETE" | "INCONSISTENT";
  remainingSuggestedIssueQuantity: string;
  currentStockMovementBalance: string;
  availableFifoLayerQuantity: string;
  shortageQuantity: string;
  inventoryDiscrepancy: boolean;
  status: MaterialSuggestionStatus;
}

export interface BatchMaterialSuggestions {
  batchId: string;
  batchNo: string;
  plannedQuantity: number;
  calculationBasis: MaterialSuggestionBasis;
  complete: boolean;
  warnings: Array<{ code: string; productName?: string; sizeLabel?: string; materialName?: string }>;
  materials: MaterialSuggestion[];
}

function decimalString(value: Prisma.Decimal): string {
  return value.toFixed(3);
}

export async function getMaterialSuggestions(businessId: string, batchId: string): Promise<BatchMaterialSuggestions | null> {
  return prisma.$transaction(async (tx) => {
    const batch = await tx.productionBatch.findFirst({
      where: { id: batchId, businessId },
      select: {
        id: true,
        batchNo: true,
        plannedQuantity: true,
        orderItem: { select: { id: true, productId: true, sizingMethod: true, product: { select: { name: true } } } },
      },
    });
    if (!batch) return null;

    const item = batch.orderItem;
    const standard = item?.sizingMethod === "STANDARD";
    const basis: MaterialSuggestionBasis = standard
      ? "STANDARD_SIZE_BOM"
      : item?.sizingMethod === "CUSTOM" ? "GENERAL_BOM" : item ? "LEGACY_GENERAL_BOM" : "UNAVAILABLE";
    const warnings: BatchMaterialSuggestions["warnings"] = [];
    const requirementRows: Array<{ materialId: string; quantityPerUnit: Prisma.Decimal; material: { id: string; name: string; unit: { name: string; code: string } } }> = [];
    const allocations = item && standard
      ? await tx.productionBatchSizeAllocation.findMany({
          where: { businessId, productionBatchId: batch.id, orderItemId: item.id, productId: item.productId },
          include: { orderItemSize: { select: { productSizeId: true, sizeLabelSnapshot: true } } },
          orderBy: { productSizeId: "asc" },
        })
      : [];

    if (!item) {
      warnings.push({ code: "ORDER_ITEM_UNAVAILABLE" });
    } else if (standard) {
      if (allocations.length === 0) warnings.push({ code: "STANDARD_SIZE_ALLOCATIONS_MISSING", productName: item.product.name });
      if (allocations.length) {
        const requirements = await tx.productSizeMaterialRequirement.findMany({
          where: { businessId, productSizeId: { in: allocations.map((allocation) => allocation.productSizeId) } },
          include: { material: { select: { id: true, name: true, unit: { select: { name: true, code: true } } } } },
          orderBy: [{ productSizeId: "asc" }, { materialId: "asc" }],
        });
        const bySize = new Map<string, typeof requirements>();
        for (const requirement of requirements) {
          const rows = bySize.get(requirement.productSizeId) ?? [];
          rows.push(requirement);
          bySize.set(requirement.productSizeId, rows);
        }
        for (const allocation of allocations) {
          const sizeRequirements = bySize.get(allocation.productSizeId) ?? [];
          if (sizeRequirements.length === 0) {
            warnings.push({ code: "SIZE_BOM_MISSING", productName: item.product.name, sizeLabel: allocation.sizeLabelSnapshot });
            continue;
          }
          for (const requirement of sizeRequirements) requirementRows.push({ materialId: requirement.materialId, quantityPerUnit: requirement.quantityPerUnit.mul(allocation.quantity), material: requirement.material });
        }
      }
    } else if (item) {
      const requirements = await tx.productMaterialRequirement.findMany({
        where: { businessId, productId: item.productId },
        include: { material: { select: { id: true, name: true, unit: { select: { name: true, code: true } } } } },
        orderBy: { materialId: "asc" },
      });
      if (requirements.length === 0) warnings.push({ code: "GENERAL_BOM_MISSING", productName: item.product.name });
      for (const requirement of requirements) requirementRows.push({ materialId: requirement.materialId, quantityPerUnit: requirement.quantityPerUnit.mul(batch.plannedQuantity), material: requirement.material });
    }

    const usageRows = await tx.productionMaterialUsage.findMany({
      where: { businessId, productionBatchId: batch.id },
      select: { materialId: true, issuedQuantity: true, consumedQuantity: true, returnedQuantity: true, wastedQuantity: true },
    });
    const usageByMaterial = new Map<string, {
      issued: Prisma.Decimal;
      consumed: Prisma.Decimal;
      returned: Prisma.Decimal;
      wasted: Prisma.Decimal;
      unreconciled: Prisma.Decimal;
      incomplete: boolean;
      inconsistent: boolean;
    }>();
    for (const usage of usageRows) {
      const current = usageByMaterial.get(usage.materialId) ?? {
        issued: new D(0), consumed: new D(0), returned: new D(0), wasted: new D(0),
        unreconciled: new D(0), incomplete: false, inconsistent: false,
      };
      const unreconciled = usage.issuedQuantity
        .sub(usage.consumedQuantity)
        .sub(usage.returnedQuantity)
        .sub(usage.wastedQuantity);
      current.issued = current.issued.add(usage.issuedQuantity);
      current.consumed = current.consumed.add(usage.consumedQuantity);
      current.returned = current.returned.add(usage.returnedQuantity);
      current.wasted = current.wasted.add(usage.wastedQuantity);
      current.unreconciled = current.unreconciled.add(unreconciled);
      if ([usage.issuedQuantity, usage.consumedQuantity, usage.returnedQuantity, usage.wastedQuantity].some((value) => value.isNegative()) || unreconciled.isNegative()) {
        current.inconsistent = true;
      } else if (unreconciled.greaterThan(0)) {
        current.incomplete = true;
      }
      usageByMaterial.set(usage.materialId, current);
    }
    const requiredByMaterial = new Map<string, { required: Prisma.Decimal; material: (typeof requirementRows)[number]["material"] }>();
    for (const row of requirementRows) {
      const existing = requiredByMaterial.get(row.materialId);
      if (existing) existing.required = existing.required.add(row.quantityPerUnit);
      else requiredByMaterial.set(row.materialId, { required: row.quantityPerUnit, material: row.material });
    }
    const materialIds = [...new Set([...requiredByMaterial.keys(), ...usageByMaterial.keys()])].sort();
    if (materialIds.length === 0) {
      return { batchId: batch.id, batchNo: batch.batchNo, plannedQuantity: batch.plannedQuantity, calculationBasis: basis, complete: warnings.length === 0, warnings, materials: [] };
    }
    const [movements, fifoLayers, materials] = await Promise.all([
      tx.stockMovement.findMany({ where: { businessId, materialId: { in: materialIds } }, select: { materialId: true, quantity: true } }),
      tx.materialCostLayer.findMany({ where: { businessId, materialId: { in: materialIds }, status: "OPEN", remainingQty: { gt: 0 } }, select: { materialId: true, remainingQty: true } }),
      tx.material.findMany({ where: { businessId, id: { in: materialIds } }, select: { id: true, name: true, unit: { select: { name: true, code: true } } } }),
    ]);
    const movementById = new Map<string, Prisma.Decimal>();
    for (const movement of movements) movementById.set(movement.materialId, (movementById.get(movement.materialId) ?? new D(0)).add(movement.quantity));
    const fifoById = new Map<string, Prisma.Decimal>();
    for (const layer of fifoLayers) fifoById.set(layer.materialId, (fifoById.get(layer.materialId) ?? new D(0)).add(layer.remainingQty));
    const materialById = new Map(materials.map((material) => [material.id, material]));
    const result: MaterialSuggestion[] = [];
    for (const materialId of materialIds) {
      const material = materialById.get(materialId) ?? requiredByMaterial.get(materialId)?.material;
      if (!material) continue;
      const required = requiredByMaterial.get(materialId)?.required ?? new D(0);
      const usage = usageByMaterial.get(materialId) ?? {
        issued: new D(0), consumed: new D(0), returned: new D(0), wasted: new D(0),
        unreconciled: new D(0), incomplete: false, inconsistent: false,
      };
      // Consumed material fulfills the production requirement. Unreconciled
      // issue is still held by the batch and must not be issued twice. Returned
      // material is back in inventory; wasted material does not fulfill the
      // required production quantity and must be replaced when needed.
      const remaining = Prisma.Decimal.max(new D(0), required.sub(usage.consumed).sub(usage.unreconciled));
      const reconciliationStatus = usage.inconsistent
        ? "INCONSISTENT"
        : usage.incomplete ? "INCOMPLETE" : "RECONCILED";
      if (usage.inconsistent) warnings.push({ code: "INCONSISTENT_MATERIAL_RECONCILIATION", materialName: material.name });
      else if (usage.incomplete) warnings.push({ code: "INCOMPLETE_MATERIAL_RECONCILIATION", materialName: material.name });
      const movementBalance = movementById.get(materialId) ?? new D(0);
      const fifoBalance = fifoById.get(materialId) ?? new D(0);
      const discrepancy = movementBalance.isNegative() || !movementBalance.equals(fifoBalance);
      const available = Prisma.Decimal.min(Prisma.Decimal.max(movementBalance, new D(0)), fifoBalance);
      const shortage = Prisma.Decimal.max(new D(0), remaining.sub(available));
      result.push({
        materialId,
        materialName: material.name,
        unit: material.unit,
        requiredQuantity: decimalString(required),
        previouslyIssuedQuantity: decimalString(usage.issued),
        consumedQuantity: decimalString(usage.consumed),
        returnedQuantity: decimalString(usage.returned),
        wastedQuantity: decimalString(usage.wasted),
        unreconciledQuantity: decimalString(usage.unreconciled),
        reconciliationStatus,
        remainingSuggestedIssueQuantity: decimalString(remaining),
        currentStockMovementBalance: decimalString(movementBalance),
        availableFifoLayerQuantity: decimalString(fifoBalance),
        shortageQuantity: decimalString(shortage),
        inventoryDiscrepancy: discrepancy,
        status: discrepancy ? "INVENTORY_DISCREPANCY" : shortage.greaterThan(0) ? "INSUFFICIENT_STOCK" : "SUFFICIENT",
      });
    }
    return { batchId: batch.id, batchNo: batch.batchNo, plannedQuantity: batch.plannedQuantity, calculationBasis: basis, complete: warnings.length === 0, warnings, materials: result };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
const transitions:Record<string,string[]>={PLANNED:["IN_PROGRESS","CANCELLED"],IN_PROGRESS:["COMPLETED","CANCELLED"],COMPLETED:[],CANCELLED:[]};
export async function updateBatchStatus(businessId:string,id:string,status:string,completedQuantity?:number,includeEmployeeDetails = false) { if(!Object.hasOwn(transitions,status)) throw new Error("Invalid production status"); return withSerializableRetry(async tx=>{ const initial=await tx.productionBatch.findFirst({where:{id,businessId},select:{orderId:true}}); if(!initial) return null; await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${initial.orderId} AND "businessId" = ${businessId} FOR UPDATE`; const b=await tx.productionBatch.findFirst({where:{id,businessId},include:{materialUsages:true}}); if(!b) return null; if(!transitions[b.status]?.includes(status)) throw new Error(`Cannot change production status from ${b.status} to ${status}`); const completed=completedQuantity??b.completedQuantity; if(!Number.isInteger(completed)||completed<0||completed>b.plannedQuantity) throw new Error("Completed quantity cannot exceed planned quantity"); if(status==="COMPLETED"&&completed<b.plannedQuantity) throw new Error(`Completed quantity must equal planned quantity before completing this batch (${completed} of ${b.plannedQuantity})`); if(status==="CANCELLED"){ const order=await tx.customerOrder.findFirst({where:{id:b.orderId,businessId},select:{status:true}}); if(order?.status==="IN_PRODUCTION"){const active=await tx.productionBatch.count({where:{businessId,orderId:b.orderId,status:{not:"CANCELLED"}}}); if(active<=1) throw new Error("An IN_PRODUCTION order must retain at least one active production batch");}} if(status==="COMPLETED"&&b.materialUsages.some(u=>!u.issuedQuantity.equals(u.consumedQuantity.add(u.returnedQuantity).add(u.wastedQuantity)))) throw new Error("Material usage must be reconciled before completing production"); return tx.productionBatch.update({where:{id},data:{status:status as never,completedQuantity:completed,...(status==="IN_PROGRESS"&&!b.startDate?{startDate:new Date()}:{}),...(status==="COMPLETED"?{completedAt:new Date()}:{} )},include:batchInclude(includeEmployeeDetails)}); }); }
async function availableQty(tx:Tx,businessId:string,materialId:string) { const result=await tx.stockMovement.aggregate({where:{businessId,materialId},_sum:{quantity:true}}); return result._sum.quantity??new D(0); }
export async function issueMaterial(businessId:string,batchId:string,input:{materialId:string;quantity:string;employeeId?:string;notes?:string}) { const quantity=decimal(input.quantity,"Quantity",3,false); return prisma.$transaction(async tx=>{ await tx.$queryRaw`SELECT "id" FROM "Material" WHERE "id" = ${input.materialId} FOR UPDATE`; const batch=await tx.productionBatch.findFirst({where:{id:batchId,businessId,status:{in:["PLANNED","IN_PROGRESS"]}}}); if(!batch) throw new Error("Production batch not found or not active"); const mat=await tx.material.findFirst({where:{id:input.materialId,businessId,isActive:true},select:{id:true}}); if(!mat) throw new Error("Material not found for this business"); if(input.employeeId&&!await tx.employee.findFirst({where:{id:input.employeeId,businessId,isActive:true},select:{id:true}})) throw new Error("Employee not found for this business"); if((await availableQty(tx,businessId,input.materialId)).lessThan(quantity)) throw new Error("Insufficient available stock"); const layers=await tx.materialCostLayer.findMany({where:{businessId,materialId:input.materialId,status:"OPEN",remainingQty:{gt:0}},orderBy:{createdAt:"asc"}}); let left=quantity; const allocations:{materialCostLayerId:string;allocatedQuantity:Prisma.Decimal;unitCostSnapshot:Prisma.Decimal}[]=[]; let cost=new D(0); for(const layer of layers){if(left.isZero())break; const take=Prisma.Decimal.min(left,layer.remainingQty); allocations.push({materialCostLayerId:layer.id,allocatedQuantity:take,unitCostSnapshot:layer.unitCost}); cost=cost.add(take.mul(layer.unitCost)); left=left.sub(take); await tx.materialCostLayer.update({where:{id:layer.id},data:{remainingQty:{decrement:take},...(layer.remainingQty.equals(take)?{status:"DEPLETED"}:{})}});} if(!left.isZero()) throw new Error("Insufficient cost-layer stock"); const unitCost=cost.div(quantity).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP); const usage=await tx.productionMaterialUsage.create({data:{businessId,productionBatchId:batchId,materialId:input.materialId,issuedQuantity:quantity,consumedQuantity:new D(0),unitCostSnapshot:unitCost,totalCost:new D(0),...(input.employeeId?{employeeId:input.employeeId}:{}),...(input.notes?{notes:input.notes}:{}),costAllocations:{create:allocations.map(a=>({allocatedQuantity:a.allocatedQuantity,unitCostSnapshot:a.unitCostSnapshot,business:{connect:{id:businessId}},materialCostLayer:{connect:{id:a.materialCostLayerId}}}))}}}); await tx.stockMovement.create({data:{businessId,materialId:input.materialId,movementType:"PRODUCTION_ISSUE",quantity:quantity.negated(),referenceId:usage.id,referenceType:"PRODUCTION_USAGE"}}); return usage; },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}); }
export async function getUsage(businessId:string,batchId:string) { return prisma.productionMaterialUsage.findMany({where:{businessId,productionBatchId:batchId},include:{material:{include:{unit:true}},costAllocations:{include:{materialCostLayer:true}}},orderBy:{recordedAt:"asc"}}); }
export async function reconcileUsage(businessId:string,batchId:string,usageId:string,input:{consumedQuantity:string;wastedQuantity:string;returnedQuantity:string;notes?:string}) { return prisma.$transaction(async tx=>{ await tx.$queryRaw`SELECT "id" FROM "ProductionBatch" WHERE "id" = ${batchId} FOR UPDATE`; await tx.$queryRaw`SELECT "id" FROM "ProductionMaterialUsage" WHERE "id" = ${usageId} AND "businessId" = ${businessId} AND "productionBatchId" = ${batchId} FOR UPDATE`; const usage=await tx.productionMaterialUsage.findFirst({where:{id:usageId,businessId,productionBatchId:batchId},include:{costAllocations:{orderBy:{createdAt:"asc"}}}}); if(!usage) throw new Error("Material usage not found"); for(const allocation of usage.costAllocations){await tx.$queryRaw`SELECT "id" FROM "MaterialCostAllocation" WHERE "id" = ${allocation.id} FOR UPDATE`;} const consumed=decimal(input.consumedQuantity,"Consumed quantity",3), wasted=decimal(input.wastedQuantity,"Wasted quantity",3), returned=decimal(input.returnedQuantity,"Returned quantity",3); if(!consumed.add(wasted).add(returned).equals(usage.issuedQuantity)) throw new Error("Issued quantity must equal consumed, returned, and wasted quantities"); const previous=usage.returnedQuantity; if(returned.lessThan(previous)) throw new Error("Returned quantity cannot be reduced"); const extra=returned.sub(previous); let toRestore=extra; for(const a of usage.costAllocations){if(toRestore.isZero())break; const capacity=a.allocatedQuantity.sub(a.returnedQuantity); const take=Prisma.Decimal.min(toRestore,capacity); if(take.greaterThan(0)){await tx.materialCostAllocation.update({where:{id:a.id},data:{returnedQuantity:{increment:take}}}); await tx.materialCostLayer.update({where:{id:a.materialCostLayerId},data:{remainingQty:{increment:take},status:"OPEN"}}); toRestore=toRestore.sub(take);}} if(!toRestore.isZero()) throw new Error("Return quantity exceeds issued quantity"); if(extra.greaterThan(0)) await tx.stockMovement.create({data:{businessId,materialId:usage.materialId,movementType:"PRODUCTION_RETURN",quantity:extra,referenceId:usage.id,referenceType:"PRODUCTION_USAGE"}}); const allocations=await tx.materialCostAllocation.findMany({where:{productionMaterialUsageId:usageId}}); let toCost=consumed.add(wasted); let cost=new D(0); for(const a of allocations){const allocationNet=a.allocatedQuantity.sub(a.returnedQuantity); const allocatedConsumed=Prisma.Decimal.min(toCost,allocationNet); cost=cost.add(allocatedConsumed.mul(a.unitCostSnapshot)); toCost=toCost.sub(allocatedConsumed); if(toCost.isZero())break;} if(!toCost.isZero()) throw new Error("Usage reconciliation exceeds allocated material quantity"); const recalculated=cost.toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP); const updated=await tx.productionMaterialUsage.update({where:{id:usageId},data:{consumedQuantity:consumed,wastedQuantity:wasted,returnedQuantity:returned,totalCost:recalculated,...(input.notes!==undefined?{notes:input.notes}:{})}}); await recalculateSheet(tx,businessId,batchId); return updated; }); }
async function recalculateSheet(tx:Tx,businessId:string,batchId:string) { const usages=await tx.productionMaterialUsage.findMany({where:{businessId,productionBatchId:batchId}}); const material=usages.reduce((n,u)=>n.add(u.totalCost),new D(0)).toDecimalPlaces(2); const old=await tx.productionCostSheet.findUnique({where:{productionBatchId:batchId}}); if(old){ const total=material.add(old.laborCost).add(old.otherDirectCost).toDecimalPlaces(2); const unit=old.costedQuantity?total.div(old.costedQuantity).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP):new D(0); await tx.productionCostSheet.update({where:{productionBatchId:batchId},data:{materialCost:material,totalDirectCost:total,breakEvenUnitPrice:unit,suggestedUnitPrice:unit.mul(new D(1).add(old.markupPercent.div(100))).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP)}}); } }
export async function getCostSheet(businessId:string,batchId:string) { return prisma.productionCostSheet.findFirst({where:{businessId,productionBatchId:batchId}}); }
export async function calculateCost(businessId:string,batchId:string) { return prisma.$transaction(async tx=>{const batch=await tx.productionBatch.findFirst({where:{id:batchId,businessId}});if(!batch)return null;const old=await tx.productionCostSheet.findUnique({where:{productionBatchId:batchId}});if(!old)throw new Error("A cost sheet must be saved before calculation");const usages=await tx.productionMaterialUsage.findMany({where:{businessId,productionBatchId:batchId}});const material=usages.reduce((n,u)=>n.add(u.totalCost),new D(0)).toDecimalPlaces(2);const total=material.add(old.laborCost).add(old.otherDirectCost).toDecimalPlaces(2);const unit=total.div(old.costedQuantity).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP);return tx.productionCostSheet.update({where:{productionBatchId:batchId},data:{materialCost:material,totalDirectCost:total,breakEvenUnitPrice:unit,suggestedUnitPrice:unit.mul(new D(1).add(old.markupPercent.div(100))).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP),calculatedAt:new Date()}});},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}); }
export async function saveCostSheet(businessId:string,batchId:string,input:{laborCost:string;otherDirectCost:string;costedQuantity:number;markupPercent:string;notes?:string}) { const labor=decimal(input.laborCost,"Labor cost",2),other=decimal(input.otherDirectCost,"Other direct cost",2),markup=decimal(input.markupPercent,"Markup percentage",2); if(!Number.isInteger(input.costedQuantity)||input.costedQuantity<=0) throw new Error("Costed quantity must be a positive whole number"); return prisma.$transaction(async tx=>{const batch=await tx.productionBatch.findFirst({where:{id:batchId,businessId}});if(!batch) return null; const usages=await tx.productionMaterialUsage.findMany({where:{businessId,productionBatchId:batchId}}); const material=usages.reduce((n,u)=>n.add(u.totalCost),new D(0)).toDecimalPlaces(2); const total=material.add(labor).add(other).toDecimalPlaces(2); const breakeven=total.div(input.costedQuantity).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP); const suggested=breakeven.mul(new D(1).add(markup.div(100))).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP); return tx.productionCostSheet.upsert({where:{productionBatchId:batchId},create:{businessId,productionBatchId:batchId,materialCost:material,laborCost:labor,otherDirectCost:other,totalDirectCost:total,costedQuantity:input.costedQuantity,breakEvenUnitPrice:breakeven,markupPercent:markup,suggestedUnitPrice:suggested,...(input.notes!==undefined?{notes:input.notes}:{})},update:{materialCost:material,laborCost:labor,otherDirectCost:other,totalDirectCost:total,costedQuantity:input.costedQuantity,breakEvenUnitPrice:breakeven,markupPercent:markup,suggestedUnitPrice:suggested,...(input.notes!==undefined?{notes:input.notes}:{})}});},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}); }
