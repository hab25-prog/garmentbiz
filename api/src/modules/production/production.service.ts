import { createHash } from "node:crypto";
import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { nextBusinessCode } from "../business-codes/business-codes.service.js";

const D = Prisma.Decimal;
type Tx = Prisma.TransactionClient;
const MAX_IDEMPOTENT_ATTEMPTS = 3;

export class ProductionConflictError extends Error {
  constructor(message: string) { super(message); this.name = "ProductionConflictError"; }
}

export class ProductionValidationError extends Error {
  constructor(message: string) { super(message); this.name = "ProductionValidationError"; }
}

export class ProductionIdempotencyConflictError extends ProductionConflictError {
  constructor(message = "This idempotency key was already used for a different production request") {
    super(message);
    this.name = "ProductionIdempotencyConflictError";
  }
}

export class InventoryDiscrepancyError extends ProductionConflictError {
  constructor(message: string) { super(message); this.name = "InventoryDiscrepancyError"; }
}

function normalizedNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("Notes must be text");
  const result = value.trim();
  return result || null;
}

function normalizedIdempotencyKey(value: unknown): string {
  if (typeof value !== "string") throw new Error("Idempotency key is required");
  const key = value.trim();
  if (!key || key.length > 128 || /[\r\n\0]/.test(key)) throw new Error("Idempotency key must contain 1 to 128 valid characters");
  return key;
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function knownPrismaError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

async function runSerializableRetry<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < MAX_IDEMPOTENT_ATTEMPTS; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (knownPrismaError(error, "P2034") && attempt < MAX_IDEMPOTENT_ATTEMPTS - 1) continue;
      throw error;
    }
  }
  throw new ProductionConflictError("Production request could not be completed safely. Retry the unchanged request.");
}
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
function decimal(value: unknown, name: string, scale: number, allowZero = true) { let v: Prisma.Decimal; try { v = new D(String(value)); } catch { throw new ProductionValidationError(`${name} must be a valid number`); } if (!v.isFinite() || v.isNegative() || (!allowZero && v.isZero()) || v.decimalPlaces() > scale) throw new ProductionValidationError(`${name} must be ${allowZero ? "non-negative" : "positive"} with at most ${scale} decimal places`); return v; }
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
export async function updateBatchStatus(
  businessId: string,
  id: string,
  status?: string,
  completedQuantity?: number,
  includeEmployeeDetails = false,
) {
  if (status !== undefined && !Object.hasOwn(transitions, status)) throw new Error("Invalid production status");
  if (status === undefined && completedQuantity === undefined) throw new Error("Status or completed quantity is required");

  return withSerializableRetry(async (tx) => {
    const initial = await tx.productionBatch.findFirst({ where: { id, businessId }, select: { orderId: true } });
    if (!initial) return null;
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${initial.orderId} AND "businessId" = ${businessId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ProductionBatch" WHERE "id" = ${id} AND "businessId" = ${businessId} FOR UPDATE`;
    const batch = await tx.productionBatch.findFirst({ where: { id, businessId }, include: { materialUsages: true } });
    if (!batch) return null;

    if (status === undefined) {
      if (batch.status !== "IN_PROGRESS") throw new Error("Completed quantity can only be updated while a batch is IN_PROGRESS");
    } else if (!transitions[batch.status]?.includes(status)) {
      throw new Error(`Cannot change production status from ${batch.status} to ${status}`);
    }

    const nextStatus = status ?? batch.status;
    const completed = completedQuantity ?? batch.completedQuantity;
    if (!Number.isInteger(completed) || completed < 0 || completed > batch.plannedQuantity) {
      throw new Error("Completed quantity cannot exceed planned quantity");
    }
    if (nextStatus === "COMPLETED" && completed !== batch.plannedQuantity) {
      throw new Error(`Completed quantity must equal planned quantity before completing this batch (${completed} of ${batch.plannedQuantity})`);
    }
    if (nextStatus === "CANCELLED") {
      const order = await tx.customerOrder.findFirst({ where: { id: batch.orderId, businessId }, select: { status: true } });
      if (order?.status === "IN_PRODUCTION") {
        const active = await tx.productionBatch.count({ where: { businessId, orderId: batch.orderId, status: { not: "CANCELLED" } } });
        if (active <= 1) throw new Error("An IN_PRODUCTION order must retain at least one active production batch");
      }
    }
    if (nextStatus === "COMPLETED" && batch.materialUsages.some((usage) =>
      !usage.issuedQuantity.equals(usage.consumedQuantity.add(usage.returnedQuantity).add(usage.wastedQuantity)))) {
      throw new Error("Material usage must be reconciled before completing production");
    }

    return tx.productionBatch.update({
      where: { id },
      data: {
        ...(status !== undefined ? { status: nextStatus as never } : {}),
        completedQuantity: completed,
        ...(status === "IN_PROGRESS" && !batch.startDate ? { startDate: new Date() } : {}),
        ...(status === "COMPLETED" ? { completedAt: new Date() } : {}),
      },
      include: batchInclude(includeEmployeeDetails),
    });
  });
}
type IssueInput = { materialId: string; quantity: string; idempotencyKey: string; employeeId?: string; notes?: string };
const issueInclude = { material: { include: { unit: true } }, costAllocations: { include: { materialCostLayer: true } } } as const;

function issueFingerprint(businessId: string, batchId: string, membershipId: string, input: IssueInput, quantity: Prisma.Decimal, notes: string | null): string {
  return fingerprint({ version: 1, businessId, batchId, membershipId, materialId: input.materialId, quantity: quantity.toFixed(3), employeeId: input.employeeId ?? null, notes });
}

function assertReplayHash(stored: string | null, expected: string): void {
  if (!stored || stored !== expected) throw new ProductionIdempotencyConflictError();
}

async function recoverIssue(businessId: string, key: string, hash: string) {
  const issue = await prisma.productionMaterialUsage.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey: key } }, include: issueInclude });
  if (!issue) return null;
  assertReplayHash(issue.requestHash, hash);
  return { ...issue, _idempotentReplay: true };
}

export async function issueMaterial(businessId: string, batchId: string, issuingMembershipId: string, input: IssueInput) {
  const quantity = decimal(input.quantity, "Quantity", 3, false);
  const idempotencyKey = normalizedIdempotencyKey(input.idempotencyKey);
  const notes = normalizedNote(input.notes);
  const employeeId = input.employeeId?.trim() || undefined;
  if (input.employeeId && !employeeId) throw new Error("Employee not found for this business");
  const normalizedInput: IssueInput = { materialId: input.materialId, quantity: input.quantity, idempotencyKey, ...(employeeId ? { employeeId } : {}), ...(notes ? { notes } : {}) };
  const hash = issueFingerprint(businessId, batchId, issuingMembershipId, normalizedInput, quantity, notes);
  try {
    return await runSerializableRetry(async tx => {
      const previous = await tx.productionMaterialUsage.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey } }, include: issueInclude });
      if (previous) { assertReplayHash(previous.requestHash, hash); return { ...previous, _idempotentReplay: true }; }

      await tx.$queryRaw`SELECT "id" FROM "ProductionBatch" WHERE "id" = ${batchId} AND "businessId" = ${businessId} FOR UPDATE`;
      const batch = await tx.productionBatch.findFirst({ where: { id: batchId, businessId, status: { in: ["PLANNED", "IN_PROGRESS"] } }, select: { id: true } });
      if (!batch) throw new Error("Production batch not found or not active");
      await tx.$queryRaw`SELECT "id" FROM "Material" WHERE "id" = ${input.materialId} AND "businessId" = ${businessId} FOR UPDATE`;
      const material = await tx.material.findFirst({ where: { id: input.materialId, businessId, isActive: true }, include: { unit: { select: { id: true, name: true, code: true, businessId: true } } } });
      if (!material || material.unit.businessId !== businessId) throw new Error("Material not found for this business");
      if (employeeId && !await tx.employee.findFirst({ where: { id: employeeId, businessId, isActive: true }, select: { id: true } })) throw new Error("Employee not found for this business");

      const [movementAggregate, layerAggregate] = await Promise.all([
        tx.stockMovement.aggregate({ where: { businessId, materialId: input.materialId }, _sum: { quantity: true } }),
        tx.materialCostLayer.aggregate({ where: { businessId, materialId: input.materialId, status: "OPEN", remainingQty: { gt: 0 } }, _sum: { remainingQty: true } }),
      ]);
      const movementBalance = movementAggregate._sum.quantity ?? new D(0);
      const fifoBalance = layerAggregate._sum.remainingQty ?? new D(0);
      if (!movementBalance.equals(fifoBalance)) throw new InventoryDiscrepancyError(`Inventory discrepancy for material ${material.id}: movement balance differs from available FIFO stock`);
      if (movementBalance.isNegative() || movementBalance.lessThan(quantity)) throw new Error("Insufficient available stock");

      const layers = await tx.materialCostLayer.findMany({ where: { businessId, materialId: material.id, status: "OPEN", remainingQty: { gt: 0 } }, orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
      let remaining = quantity;
      let issuedValue = new D(0);
      const allocations: Array<{ layerId: string; quantity: Prisma.Decimal; unitCost: Prisma.Decimal }> = [];
      for (const layer of layers) {
        if (remaining.isZero()) break;
        const take = D.min(remaining, layer.remainingQty);
        const changed = await tx.materialCostLayer.updateMany({ where: { id: layer.id, businessId, status: "OPEN", remainingQty: { gte: take } }, data: { remainingQty: { decrement: take }, ...(layer.remainingQty.equals(take) ? { status: "DEPLETED" } : {}) } });
        if (changed.count !== 1) throw new ProductionConflictError("FIFO layer changed concurrently; retry the unchanged request");
        allocations.push({ layerId: layer.id, quantity: take, unitCost: layer.unitCost });
        issuedValue = issuedValue.add(take.mul(layer.unitCost));
        remaining = remaining.sub(take);
      }
      if (!remaining.isZero()) throw new Error("Insufficient cost-layer stock");

      const issueReference = await nextBusinessCode(tx, businessId, "PRODUCTION_MATERIAL_ISSUE", "ISS");
      const unitCostSnapshot = issuedValue.div(quantity).toDecimalPlaces(2, D.ROUND_HALF_UP);
      const issue = await tx.productionMaterialUsage.create({
        data: {
          businessId, productionBatchId: batchId, materialId: material.id, issuedQuantity: quantity,
          consumedQuantity: new D(0), returnedQuantity: new D(0), wastedQuantity: new D(0),
          unitCostSnapshot, totalCost: new D(0), issueReference, idempotencyKey, requestHash: hash,
          issuedByMembershipId: issuingMembershipId, issuedAt: new Date(), unitNameSnapshot: material.unit.name,
          unitCodeSnapshot: material.unit.code, issuedValue: issuedValue.toDecimalPlaces(2, D.ROUND_HALF_UP),
          ...(employeeId ? { employeeId } : {}), ...(notes ? { notes } : {}),
          costAllocations: { create: allocations.map(a => ({ allocatedQuantity: a.quantity, unitCostSnapshot: a.unitCost, business: { connect: { id: businessId } }, materialCostLayer: { connect: { id: a.layerId } } })) },
        }, include: issueInclude,
      });
      await tx.stockMovement.create({ data: { businessId, materialId: material.id, movementType: "PRODUCTION_ISSUE", quantity: quantity.negated(), referenceId: issue.id, referenceType: "PRODUCTION_USAGE", unitCostSnapshot } });
      return issue;
    });
  } catch (error) {
    if (knownPrismaError(error, "P2002") || knownPrismaError(error, "P2034")) {
      const recovered = await recoverIssue(businessId, idempotencyKey, hash);
      if (recovered) return recovered;
    }
    throw error;
  }
}

type ReconciliationInput = { consumedQuantity: string; returnedQuantity: string; wastedQuantity: string; idempotencyKey: string; notes?: string };
type ReconciliationDeltas = { consumed: Prisma.Decimal; returned: Prisma.Decimal; wasted: Prisma.Decimal };
type LockedUsage = Prisma.ProductionMaterialUsageGetPayload<{ include: { costAllocations: { orderBy: { createdAt: "asc"; id: "asc" } } } }>;

async function lockUsageForReconciliation(tx: Tx, businessId: string, batchId: string, usageId: string): Promise<LockedUsage> {
  await tx.$queryRaw`SELECT "id" FROM "ProductionBatch" WHERE "id" = ${batchId} AND "businessId" = ${businessId} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ProductionMaterialUsage" WHERE "id" = ${usageId} AND "businessId" = ${businessId} AND "productionBatchId" = ${batchId} FOR UPDATE`;
  const issue = await tx.productionMaterialUsage.findFirst({ where: { id: usageId, businessId, productionBatchId: batchId }, include: { costAllocations: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
  if (!issue) throw new Error("Material usage not found");
  for (const allocation of issue.costAllocations) await tx.$queryRaw`SELECT "id" FROM "MaterialCostAllocation" WHERE "id" = ${allocation.id} FOR UPDATE`;
  return issue;
}

function distribute(amount: Prisma.Decimal, allocations: LockedUsage["costAllocations"], remaining: Map<string, Prisma.Decimal>, field: "consumed" | "returned" | "wasted", eventRows: Map<string, { consumed: Prisma.Decimal; returned: Prisma.Decimal; wasted: Prisma.Decimal }>) {
  let left = amount;
  for (const allocation of allocations) {
    if (left.isZero()) break;
    const available = remaining.get(allocation.id) ?? new D(0);
    const take = D.min(left, available);
    if (!take.greaterThan(0)) continue;
    remaining.set(allocation.id, available.sub(take));
    const row = eventRows.get(allocation.id) ?? { consumed: new D(0), returned: new D(0), wasted: new D(0) };
    row[field] = row[field].add(take);
    eventRows.set(allocation.id, row);
    left = left.sub(take);
  }
  if (!left.isZero()) throw new Error("Reconciliation quantity exceeds the remaining FIFO allocation quantity");
}

async function applyReconciliationEvent(tx: Tx, args: {
  businessId: string; batchId: string; usageId: string; actorMembershipId: string;
  idempotencyKey: string; requestHash: string; notes: string | null; deltas: ReconciliationDeltas;
}, lockedIssue?: LockedUsage) {
  const issue = lockedIssue ?? await lockUsageForReconciliation(tx, args.businessId, args.batchId, args.usageId);
  const prior = await tx.productionMaterialReconciliationEvent.findMany({ where: { businessId: args.businessId, productionMaterialUsageId: args.usageId }, include: { costAllocations: true } });
  const eventTotals = { consumed: new D(0), returned: new D(0), wasted: new D(0) };
  let priorEventRecognizedValue = new D(0);
  const eventByAllocation = new Map<string, { consumed: Prisma.Decimal; returned: Prisma.Decimal; wasted: Prisma.Decimal }>();
  for (const event of prior) {
    const allocationTotals = { consumed: new D(0), returned: new D(0), wasted: new D(0) };
    for (const row of event.costAllocations) {
      allocationTotals.consumed = allocationTotals.consumed.add(row.consumedQuantity);
      allocationTotals.returned = allocationTotals.returned.add(row.returnedQuantity);
      allocationTotals.wasted = allocationTotals.wasted.add(row.wastedQuantity);
      const current = eventByAllocation.get(row.materialCostAllocationId) ?? { consumed: new D(0), returned: new D(0), wasted: new D(0) };
      current.consumed = current.consumed.add(row.consumedQuantity);
      current.returned = current.returned.add(row.returnedQuantity);
      current.wasted = current.wasted.add(row.wastedQuantity);
      eventByAllocation.set(row.materialCostAllocationId, current);
      const allocation = issue.costAllocations.find(candidate => candidate.id === row.materialCostAllocationId);
      if (!allocation) throw new ProductionConflictError("Reconciliation event references an allocation outside its issue");
      if (!row.unitCostSnapshot.equals(allocation.unitCostSnapshot)) throw new ProductionConflictError("Reconciliation event cost snapshot differs from the original FIFO allocation");
      priorEventRecognizedValue = priorEventRecognizedValue
        .add(row.consumedQuantity.mul(row.unitCostSnapshot))
        .add(row.wastedQuantity.mul(row.unitCostSnapshot));
    }
    if (!allocationTotals.consumed.equals(event.consumedQuantity) || !allocationTotals.returned.equals(event.returnedQuantity) || !allocationTotals.wasted.equals(event.wastedQuantity)) throw new ProductionConflictError("Existing reconciliation allocation history is inconsistent");
    eventTotals.consumed = eventTotals.consumed.add(event.consumedQuantity);
    eventTotals.returned = eventTotals.returned.add(event.returnedQuantity);
    eventTotals.wasted = eventTotals.wasted.add(event.wastedQuantity);
  }

  const legacyConsumed = issue.consumedQuantity.sub(eventTotals.consumed);
  const legacyReturned = issue.returnedQuantity.sub(eventTotals.returned);
  const legacyWasted = issue.wastedQuantity.sub(eventTotals.wasted);
  if ([legacyConsumed, legacyReturned, legacyWasted].some(value => value.isNegative())) throw new ProductionConflictError("Existing reconciliation totals are inconsistent");

  const remaining = new Map<string, Prisma.Decimal>();
  let legacyReturnedByAllocations = new D(0);
  for (const allocation of issue.costAllocations) {
    const recorded = eventByAllocation.get(allocation.id) ?? { consumed: new D(0), returned: new D(0), wasted: new D(0) };
    const legacyReturn = allocation.returnedQuantity.sub(recorded.returned);
    if (legacyReturn.isNegative()) throw new ProductionConflictError("Existing FIFO return allocation history is inconsistent");
    legacyReturnedByAllocations = legacyReturnedByAllocations.add(legacyReturn);
    remaining.set(allocation.id, allocation.allocatedQuantity.sub(legacyReturn));
  }
  if (!legacyReturnedByAllocations.equals(legacyReturned)) throw new ProductionConflictError("Existing FIFO return totals do not match the issue history");
  const legacyRows = new Map<string, { consumed: Prisma.Decimal; returned: Prisma.Decimal; wasted: Prisma.Decimal }>();
  distribute(legacyConsumed, issue.costAllocations, remaining, "consumed", legacyRows);
  distribute(legacyWasted, issue.costAllocations, remaining, "wasted", legacyRows);
  for (const allocation of issue.costAllocations) {
    const priorEvent = eventByAllocation.get(allocation.id) ?? { consumed: new D(0), returned: new D(0), wasted: new D(0) };
    const used = priorEvent.consumed.add(priorEvent.returned).add(priorEvent.wasted);
    const capacity = remaining.get(allocation.id) ?? new D(0);
    if (used.greaterThan(capacity)) throw new ProductionConflictError("Existing reconciliation exceeds a FIFO allocation");
    remaining.set(allocation.id, capacity.sub(used));
  }

  const cumulative = issue.consumedQuantity.add(args.deltas.consumed)
    .add(issue.returnedQuantity).add(args.deltas.returned)
    .add(issue.wastedQuantity).add(args.deltas.wasted);
  if (cumulative.greaterThan(issue.issuedQuantity)) throw new Error("Cumulative reconciliation cannot exceed the issued quantity");
  if (cumulative.isNegative()) throw new Error("Reconciliation quantities must be non-negative");

  const eventRows = new Map<string, { consumed: Prisma.Decimal; returned: Prisma.Decimal; wasted: Prisma.Decimal }>();
  distribute(args.deltas.consumed, issue.costAllocations, remaining, "consumed", eventRows);
  distribute(args.deltas.returned, issue.costAllocations, remaining, "returned", eventRows);
  distribute(args.deltas.wasted, issue.costAllocations, remaining, "wasted", eventRows);

  const event = await tx.productionMaterialReconciliationEvent.create({ data: {
    businessId: args.businessId, productionMaterialUsageId: args.usageId, actorMembershipId: args.actorMembershipId,
    idempotencyKey: args.idempotencyKey, requestHash: args.requestHash,
    consumedQuantity: args.deltas.consumed, returnedQuantity: args.deltas.returned,
    wastedQuantity: args.deltas.wasted, notes: args.notes,
  } });
  const allocatedRows = issue.costAllocations.flatMap(allocation => {
    const quantities = eventRows.get(allocation.id);
    if (!quantities) return [];
    return [{ businessId: args.businessId, productionMaterialUsageId: args.usageId, reconciliationEventId: event.id,
      materialCostAllocationId: allocation.id, consumedQuantity: quantities.consumed, returnedQuantity: quantities.returned,
      wastedQuantity: quantities.wasted, unitCostSnapshot: allocation.unitCostSnapshot }];
  });
  if (allocatedRows.length) await tx.productionMaterialReconciliationAllocation.createMany({ data: allocatedRows });

  let returnedValue = new D(0);
  for (const allocation of issue.costAllocations) {
    const quantity = eventRows.get(allocation.id)?.returned ?? new D(0);
    if (quantity.isZero()) continue;
    await tx.$queryRaw`SELECT "id" FROM "MaterialCostLayer" WHERE "id" = ${allocation.materialCostLayerId} AND "businessId" = ${args.businessId} FOR UPDATE`;
    await tx.materialCostAllocation.update({ where: { id: allocation.id }, data: { returnedQuantity: { increment: quantity } } });
    const changedLayer = await tx.materialCostLayer.updateMany({ where: { id: allocation.materialCostLayerId, businessId: args.businessId }, data: { remainingQty: { increment: quantity }, status: "OPEN" } });
    if (changedLayer.count !== 1) throw new ProductionConflictError("Original FIFO layer for returned material is unavailable");
    returnedValue = returnedValue.add(quantity.mul(allocation.unitCostSnapshot));
  }
  if (args.deltas.returned.greaterThan(0)) await tx.stockMovement.create({ data: {
    businessId: args.businessId, materialId: issue.materialId, movementType: "PRODUCTION_RETURN",
    quantity: args.deltas.returned, referenceId: event.id, referenceType: "PRODUCTION_RECONCILIATION_EVENT",
  } });

  const costFor = (field: "consumed" | "wasted") => [...eventRows.entries()].reduce((sum, [allocationId, quantities]) => {
    const allocation = issue.costAllocations.find(row => row.id === allocationId)!;
    return sum.add(quantities[field].mul(allocation.unitCostSnapshot));
  }, new D(0));
  const recognizedDelta = costFor("consumed").add(costFor("wasted"));
  const legacyRecognizedValue = issue.totalCost.sub(priorEventRecognizedValue.toDecimalPlaces(2, D.ROUND_HALF_UP));
  if (legacyRecognizedValue.isNegative()) throw new ProductionConflictError("Existing production material cost is inconsistent with reconciliation history");
  const totalCost = legacyRecognizedValue.add(priorEventRecognizedValue).add(recognizedDelta).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const updatedIssue = await tx.productionMaterialUsage.update({ where: { id: issue.id }, data: {
    consumedQuantity: { increment: args.deltas.consumed }, returnedQuantity: { increment: args.deltas.returned },
    wastedQuantity: { increment: args.deltas.wasted }, totalCost,
  } });
  await recalculateSheet(tx, args.businessId, args.batchId);
  const savedEvent = await tx.productionMaterialReconciliationEvent.findUnique({ where: { id: event.id }, include: { costAllocations: true } });
  return { issue: updatedIssue, event: savedEvent, replayed: false, returnedValue: returnedValue.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2) };
}

export async function recordReconciliationEvent(businessId: string, batchId: string, usageId: string, actorMembershipId: string, input: ReconciliationInput) {
  const idempotencyKey = normalizedIdempotencyKey(input.idempotencyKey);
  const consumed = decimal(input.consumedQuantity, "Consumed quantity", 3);
  const returned = decimal(input.returnedQuantity, "Returned quantity", 3);
  const wasted = decimal(input.wastedQuantity, "Wasted quantity", 3);
  if (consumed.add(returned).add(wasted).isZero()) throw new Error("At least one reconciliation quantity must be positive");
  const notes = normalizedNote(input.notes);
  const hash = fingerprint({ version: 1, businessId, batchId, usageId, actorMembershipId, consumed: consumed.toFixed(3), returned: returned.toFixed(3), wasted: wasted.toFixed(3), notes });
  try {
    return await runSerializableRetry(async tx => {
      const issue = await lockUsageForReconciliation(tx, businessId, batchId, usageId);
      const existing = await tx.productionMaterialReconciliationEvent.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey } }, include: { costAllocations: true } });
      if (existing) {
        assertReplayHash(existing.requestHash, hash);
        return { issue, event: existing, replayed: true, returnedValue: "0.00" };
      }
      return applyReconciliationEvent(tx, { businessId, batchId, usageId, actorMembershipId, idempotencyKey, requestHash: hash, notes, deltas: { consumed, returned, wasted } }, issue);
    });
  } catch (error) {
    if (knownPrismaError(error, "P2002") || knownPrismaError(error, "P2034")) {
      const existing = await prisma.productionMaterialReconciliationEvent.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey } }, include: { costAllocations: true } });
      if (existing) { assertReplayHash(existing.requestHash, hash); return { issue: await prisma.productionMaterialUsage.findFirst({ where: { id: usageId, businessId, productionBatchId: batchId } }), event: existing, replayed: true, returnedValue: "0.00" }; }
    }
    throw error;
  }
}

/** Compatibility adapter for the existing PATCH contract, whose quantities are cumulative totals. */
export async function reconcileUsage(businessId: string, batchId: string, usageId: string, actorMembershipId: string, input: { consumedQuantity: string; wastedQuantity: string; returnedQuantity: string; notes?: string }) {
  const consumedTarget = decimal(input.consumedQuantity, "Consumed quantity", 3);
  const returnedTarget = decimal(input.returnedQuantity, "Returned quantity", 3);
  const wastedTarget = decimal(input.wastedQuantity, "Wasted quantity", 3);
  const notes = normalizedNote(input.notes);
  const requestHash = fingerprint({ version: 1, compatibility: "cumulative-target", businessId, batchId, usageId, actorMembershipId, consumed: consumedTarget.toFixed(3), returned: returnedTarget.toFixed(3), wasted: wastedTarget.toFixed(3), notes });
  const idempotencyKey = `legacy-${requestHash}`;
  return runSerializableRetry(async tx => {
    const issue = await lockUsageForReconciliation(tx, businessId, batchId, usageId);
    const existing = await tx.productionMaterialReconciliationEvent.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey } }, include: { costAllocations: true } });
    if (existing) { assertReplayHash(existing.requestHash, requestHash); return { issue, event: existing, replayed: true, returnedValue: "0.00" }; }
    if (consumedTarget.lessThan(issue.consumedQuantity) || returnedTarget.lessThan(issue.returnedQuantity) || wastedTarget.lessThan(issue.wastedQuantity)) throw new Error("Cumulative reconciliation totals cannot be reduced");
    if (consumedTarget.add(returnedTarget).add(wastedTarget).greaterThan(issue.issuedQuantity)) throw new Error("Cumulative reconciliation cannot exceed the issued quantity");
    const deltas = { consumed: consumedTarget.sub(issue.consumedQuantity), returned: returnedTarget.sub(issue.returnedQuantity), wasted: wastedTarget.sub(issue.wastedQuantity) };
    if (deltas.consumed.add(deltas.returned).add(deltas.wasted).isZero()) return { issue, event: null, replayed: true, returnedValue: "0.00" };
    return applyReconciliationEvent(tx, { businessId, batchId, usageId, actorMembershipId, idempotencyKey, requestHash, notes, deltas }, issue);
  });
}

export async function getUsage(businessId:string,batchId:string) {
  const rows = await prisma.productionMaterialUsage.findMany({ where: { businessId, productionBatchId: batchId }, include: {
    material: { include: { unit: true } }, employee: { select: { id: true, fullName: true, employeeCode: true, jobTitle: true, isActive: true } },
    issuedBy: { select: { user: { select: { fullName: true } } } },
    costAllocations: { include: { materialCostLayer: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    reconciliationEvents: { include: { actor: { select: { user: { select: { fullName: true } } } }, costAllocations: { orderBy: { id: "asc" } } }, orderBy: [{ recordedAt: "asc" }, { id: "asc" }] },
  }, orderBy: [{ recordedAt: "asc" }, { id: "asc" }] });
  return rows.map(issue => {
    const componentValues = { consumed: new D(0), returned: new D(0), wasted: new D(0) };
    for (const event of issue.reconciliationEvents) for (const row of event.costAllocations) {
      componentValues.consumed = componentValues.consumed.add(row.consumedQuantity.mul(row.unitCostSnapshot));
      componentValues.returned = componentValues.returned.add(row.returnedQuantity.mul(row.unitCostSnapshot));
      componentValues.wasted = componentValues.wasted.add(row.wastedQuantity.mul(row.unitCostSnapshot));
    }
    const returnedValue = issue.costAllocations.reduce((sum, allocation) => sum.add(allocation.returnedQuantity.mul(allocation.unitCostSnapshot)), new D(0));
    const unreconciled = issue.issuedQuantity.sub(issue.consumedQuantity).sub(issue.returnedQuantity).sub(issue.wastedQuantity);
    const heldValue = issue.issuedValue && !unreconciled.isNegative()
      ? issue.issuedValue.sub(componentValues.consumed).sub(returnedValue).sub(componentValues.wasted).toDecimalPlaces(2, D.ROUND_HALF_UP)
      : null;
    return {
      ...issue,
      issuedAt: issue.issuedAt ?? issue.recordedAt,
      isLegacyIssue: issue.issueReference === null,
      issuedByName: issue.issuedBy?.user.fullName ?? null,
      costBreakdownStatus: issue.issueReference === null ? "LEGACY_AGGREGATE" : "EVENT_RECONCILED",
      consumedValue: issue.issueReference === null ? null : componentValues.consumed.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2),
      returnedValue: issue.issueReference === null ? null : returnedValue.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2),
      wastedValue: issue.issueReference === null ? null : componentValues.wasted.toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2),
      heldValue: issue.issueReference === null ? null : heldValue?.toFixed(2) ?? null,
      reconciliationEvents: issue.reconciliationEvents.map(event => ({
        id: event.id, consumedQuantity: event.consumedQuantity.toFixed(3), returnedQuantity: event.returnedQuantity.toFixed(3),
        wastedQuantity: event.wastedQuantity.toFixed(3), notes: event.notes, recordedAt: event.recordedAt,
        actorName: event.actor.user.fullName,
        consumedValue: event.costAllocations.reduce((sum, row) => sum.add(row.consumedQuantity.mul(row.unitCostSnapshot)), new D(0)).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2),
        returnedValue: event.costAllocations.reduce((sum, row) => sum.add(row.returnedQuantity.mul(row.unitCostSnapshot)), new D(0)).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2),
        wastedValue: event.costAllocations.reduce((sum, row) => sum.add(row.wastedQuantity.mul(row.unitCostSnapshot)), new D(0)).toDecimalPlaces(2, D.ROUND_HALF_UP).toFixed(2),
        costAllocations: event.costAllocations.map(row => ({ id: row.id, materialCostAllocationId: row.materialCostAllocationId,
          consumedQuantity: row.consumedQuantity.toFixed(3), returnedQuantity: row.returnedQuantity.toFixed(3),
          wastedQuantity: row.wastedQuantity.toFixed(3), unitCostSnapshot: row.unitCostSnapshot.toFixed(2) })),
      })),
    };
  });
}
async function recalculateSheet(tx:Tx,businessId:string,batchId:string) { const usages=await tx.productionMaterialUsage.findMany({where:{businessId,productionBatchId:batchId}}); const material=usages.reduce((n,u)=>n.add(u.totalCost),new D(0)).toDecimalPlaces(2); const old=await tx.productionCostSheet.findUnique({where:{productionBatchId:batchId}}); if(old){ const total=material.add(old.laborCost).add(old.otherDirectCost).toDecimalPlaces(2); const unit=old.costedQuantity?total.div(old.costedQuantity).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP):new D(0); await tx.productionCostSheet.update({where:{productionBatchId:batchId},data:{materialCost:material,totalDirectCost:total,breakEvenUnitPrice:unit,suggestedUnitPrice:unit.mul(new D(1).add(old.markupPercent.div(100))).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP)}}); } }
function costSheetResponse<T extends { breakEvenUnitPrice: Prisma.Decimal | string | number; markupPercent: Prisma.Decimal | string | number }>(sheet: T) {
  const markupAmount = new D(String(sheet.breakEvenUnitPrice))
    .mul(new D(String(sheet.markupPercent)))
    .div(100)
    .toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP);
  return { ...sheet, markupAmount: markupAmount.toFixed(3) };
}
export async function getCostSheet(businessId:string,batchId:string) {
  const sheet = await prisma.productionCostSheet.findFirst({where:{businessId,productionBatchId:batchId}});
  return sheet ? costSheetResponse(sheet) : null;
}
export async function calculateCost(businessId:string,batchId:string) { return prisma.$transaction(async tx=>{const batch=await tx.productionBatch.findFirst({where:{id:batchId,businessId}});if(!batch)return null;const old=await tx.productionCostSheet.findUnique({where:{productionBatchId:batchId}});if(!old)throw new Error("A cost sheet must be saved before calculation");const usages=await tx.productionMaterialUsage.findMany({where:{businessId,productionBatchId:batchId}});const material=usages.reduce((n,u)=>n.add(u.totalCost),new D(0)).toDecimalPlaces(2);const total=material.add(old.laborCost).add(old.otherDirectCost).toDecimalPlaces(2);const unit=total.div(old.costedQuantity).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP);const sheet=await tx.productionCostSheet.update({where:{productionBatchId:batchId},data:{materialCost:material,totalDirectCost:total,breakEvenUnitPrice:unit,suggestedUnitPrice:unit.mul(new D(1).add(old.markupPercent.div(100))).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP),calculatedAt:new Date()}});return costSheetResponse(sheet);},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}); }
export async function saveCostSheet(businessId:string,batchId:string,input:{laborCost:string;otherDirectCost:string;costedQuantity:number;markupPercent:string;notes?:string}) { const labor=decimal(input.laborCost,"Labor cost",2),other=decimal(input.otherDirectCost,"Other direct cost",2),markup=decimal(input.markupPercent,"Markup percentage",2); if(!Number.isInteger(input.costedQuantity)||input.costedQuantity<=0) throw new Error("Costed quantity must be a positive whole number"); return prisma.$transaction(async tx=>{const batch=await tx.productionBatch.findFirst({where:{id:batchId,businessId}});if(!batch) return null; const usages=await tx.productionMaterialUsage.findMany({where:{businessId,productionBatchId:batchId}}); const material=usages.reduce((n,u)=>n.add(u.totalCost),new D(0)).toDecimalPlaces(2); const total=material.add(labor).add(other).toDecimalPlaces(2); const breakeven=total.div(input.costedQuantity).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP); const suggested=breakeven.mul(new D(1).add(markup.div(100))).toDecimalPlaces(2,Prisma.Decimal.ROUND_HALF_UP); const sheet=await tx.productionCostSheet.upsert({where:{productionBatchId:batchId},create:{businessId,productionBatchId:batchId,materialCost:material,laborCost:labor,otherDirectCost:other,totalDirectCost:total,costedQuantity:input.costedQuantity,breakEvenUnitPrice:breakeven,markupPercent:markup,suggestedUnitPrice:suggested,...(input.notes!==undefined?{notes:input.notes}:{})},update:{materialCost:material,laborCost:labor,otherDirectCost:other,totalDirectCost:total,costedQuantity:input.costedQuantity,breakEvenUnitPrice:breakeven,markupPercent:markup,suggestedUnitPrice:suggested,...(input.notes!==undefined?{notes:input.notes}:{})}});return costSheetResponse(sheet);},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}); }
