import { createHash } from "node:crypto";
import { Prisma } from "../../../generated/prisma/client.js";
import type { InventoryOperationType } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";

const D = Prisma.Decimal;
type Tx = Prisma.TransactionClient;
const MAX_TRANSACTION_ATTEMPTS = 3;

export class InventoryIdempotencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InventoryIdempotencyError";
  }
}

function decimal(value: string, label: string, scale: number, positive = true) {
  let parsed: Prisma.Decimal;
  try {
    parsed = new D(value);
  } catch {
    throw new Error(`${label} must be a valid decimal`);
  }
  if (!parsed.isFinite() || (positive ? !parsed.greaterThan(0) : parsed.isNegative()) || parsed.decimalPlaces() > scale) {
    throw new Error(`${label} is outside the supported range`);
  }
  return parsed;
}

function normalizeText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("Optional text fields must be strings");
  const normalized = value.trim();
  return normalized || null;
}

function normalizeUnitId(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !value.trim()) throw new Error("Unit not found for this business");
  return value.trim();
}

function operationKey(value: unknown): string {
  const key = normalizeText(value);
  if (!key) throw new Error("Operation key is required");
  return key;
}

function normalizeReason(value: unknown): string {
  const reason = normalizeText(value);
  if (!reason) throw new Error("Reason is required");
  return reason;
}

function canonicalQuantity(value: string): string {
  return decimal(value, "Quantity", 3).toFixed(3);
}

function requestHash(businessId: string, operationType: InventoryOperationType, fields: Record<string, string | null>) {
  // Hash the validated submitted unit and quantity, not a live conversion result.
  // A later conversion-table edit must not change the identity of a retry.
  return createHash("sha256")
    .update(JSON.stringify({ version: 1, businessId, operationType, ...fields }), "utf8")
    .digest("hex");
}

function isKnownError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

function replayResult<T extends { requestHash: string | null }>(operation: T, expectedHash: string): T {
  if (!operation.requestHash) {
    throw new InventoryIdempotencyError(
      "This operation key belongs to a historical operation that cannot be safely verified. Use a new key only for a genuinely new operation.",
    );
  }
  if (operation.requestHash !== expectedHash) {
    throw new InventoryIdempotencyError("This operation key was already used for different inventory data.");
  }
  return operation;
}

async function findExisting(tx: Tx, businessId: string, key: string) {
  return tx.inventoryOperation.findUnique({
    where: { businessId_operationKey: { businessId, operationKey: key } },
    include: { movement: true, costLayer: true, allocations: true },
  });
}

async function recoverAfterConflict(businessId: string, key: string, hash: string) {
  const existing = await prisma.inventoryOperation.findUnique({
    where: { businessId_operationKey: { businessId, operationKey: key } },
    include: { movement: true, costLayer: true, allocations: true },
  });
  return existing ? replayResult(existing, hash) : null;
}

async function runIdempotent<T>(
  businessId: string,
  key: string,
  hash: string,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const old = await findExisting(tx, businessId, key);
        if (old) return replayResult(old, hash) as T;
        return work(tx);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (isKnownError(error, "P2034")) {
        if (attempt < MAX_TRANSACTION_ATTEMPTS - 1) continue;
        const recovered = await recoverAfterConflict(businessId, key, hash);
        if (recovered) return recovered as T;
        throw new InventoryIdempotencyError(
          "The inventory operation could not be confirmed. Retry the unchanged request with the same operation key.",
        );
      }
      if (isKnownError(error, "P2002")) {
        const recovered = await recoverAfterConflict(businessId, key, hash);
        if (recovered) return recovered as T;
      }
      throw error;
    }
  }
  throw new InventoryIdempotencyError(
    "The inventory operation could not be confirmed. Retry the unchanged request with the same operation key.",
  );
}

async function lockMaterial(tx: Tx, businessId: string, materialId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Material" WHERE "id"=${materialId} AND "businessId"=${businessId} FOR UPDATE`;
  const material = await tx.material.findFirst({
    where: { id: materialId, businessId, isActive: true },
    include: { unit: { select: { id: true, businessId: true } } },
  });
  if (!material) throw new Error("Material not found for this business");
  if (!material.unit || material.unit.id !== material.unitId || material.unit.businessId !== businessId) {
    throw new Error("Material base unit not found for this business");
  }
  const [movementAggregate, layerAggregate] = await Promise.all([
    tx.stockMovement.aggregate({ where: { businessId, materialId }, _sum: { quantity: true } }),
    tx.materialCostLayer.aggregate({ where: { businessId, materialId, status: "OPEN" }, _sum: { remainingQty: true } }),
  ]);
  const balance = movementAggregate._sum.quantity ?? new D(0);
  const layers = layerAggregate._sum.remainingQty ?? new D(0);
  if (!balance.equals(layers)) {
    throw new Error(`Inventory discrepancy for material ${materialId}: movement ${balance} differs from FIFO ${layers}`);
  }
  if (balance.isNegative()) throw new Error("Inventory balance is negative");
  return { material, balance };
}

async function baseQuantity(tx: Tx, businessId: string, materialId: string, value: string, unitId?: string) {
  const quantity = decimal(value, "Quantity", 3);
  const { material } = await lockMaterial(tx, businessId, materialId);
  if (unitId === undefined) return quantity;
  if (typeof unitId !== "string" || !unitId.trim()) throw new Error("Unit not found for this business");
  if (unitId === material.unitId) return quantity;

  const requestedUnit = await tx.unitOfMeasure.findFirst({ where: { id: unitId, businessId }, select: { id: true } });
  if (!requestedUnit) throw new Error("Unit not found for this business");
  const conversion = await tx.unitConversion.findFirst({
    where: {
      businessId,
      OR: [
        { fromUnitId: unitId, toUnitId: material.unitId, fromUnit: { businessId }, toUnit: { businessId } },
        { fromUnitId: material.unitId, toUnitId: unitId, fromUnit: { businessId }, toUnit: { businessId } },
      ],
    },
  });
  if (!conversion) throw new Error("No explicit conversion exists between the selected unit and material base unit");
  const converted = conversion.fromUnitId === unitId
    ? quantity.mul(conversion.factor)
    : quantity.div(conversion.factor);
  const rounded = converted.toDecimalPlaces(3, D.ROUND_HALF_UP);
  if (!rounded.greaterThan(0)) throw new Error("Converted quantity is below supported precision");
  return rounded;
}

interface InboundInput {
  businessId: string;
  membershipId: string;
  materialId: string;
  quantity: Prisma.Decimal;
  unitCost: Prisma.Decimal;
  reason: string;
  reference: string | null;
  operationKey: string;
  requestHash: string;
  type: "MANUAL_RECEIPT" | "ADJUSTMENT_IN";
  supplierId: string | null;
}

async function inbound(tx: Tx, input: InboundInput) {
  const operation = await tx.inventoryOperation.create({
    data: {
      businessId: input.businessId,
      materialId: input.materialId,
      performedByMembershipId: input.membershipId,
      operationType: input.type,
      quantity: input.quantity,
      unitCost: input.unitCost,
      supplierId: input.supplierId,
      reason: input.reason,
      reference: input.reference,
      operationKey: input.operationKey,
      requestHash: input.requestHash,
    },
  });
  await tx.stockMovement.create({
    data: {
      businessId: input.businessId,
      materialId: input.materialId,
      movementType: input.type === "MANUAL_RECEIPT" ? "MANUAL_RECEIPT" : "ADJUSTMENT_IN",
      quantity: input.quantity,
      inventoryOperationId: operation.id,
      unitCostSnapshot: input.unitCost,
      reason: input.reason,
      referenceType: "INVENTORY_OPERATION",
      referenceId: operation.id,
    },
  });
  await tx.materialCostLayer.create({
    data: {
      businessId: input.businessId,
      materialId: input.materialId,
      sourceOperationId: operation.id,
      sourceType: input.type,
      originalQty: input.quantity,
      remainingQty: input.quantity,
      unitCost: input.unitCost,
      status: "OPEN",
      receivedAt: new Date(),
    },
  });
  return operation;
}

type InboundRequest = {
  materialId: string;
  quantity: string;
  unitId?: string;
  unitCost: string;
  reason: string;
  reference?: string;
  supplierId?: string;
  operationKey: string;
};

function normalizeInbound(businessId: string, request: InboundRequest, type: "MANUAL_RECEIPT" | "ADJUSTMENT_IN") {
  const key = operationKey(request.operationKey);
  const quantity = canonicalQuantity(request.quantity);
  const unitCost = decimal(request.unitCost, "Unit cost", 2, false).toFixed(2);
  const reason = normalizeReason(request.reason);
  const reference = normalizeText(request.reference);
  const supplierId = type === "MANUAL_RECEIPT" ? normalizeText(request.supplierId) : null;
  const unitId = normalizeUnitId(request.unitId);
  return {
    key,
    quantity,
    unitCost,
    reason,
    reference,
    supplierId,
    unitId,
    hash: requestHash(businessId, type, {
      materialId: request.materialId,
      quantity,
      unitId,
      unitCost,
      reason,
      reference,
      supplierId,
    }),
  };
}

export async function receive(businessId: string, membershipId: string, request: InboundRequest) {
  const normalized = normalizeInbound(businessId, request, "MANUAL_RECEIPT");
  return runIdempotent(businessId, normalized.key, normalized.hash, async (tx) => {
    const quantity = await baseQuantity(tx, businessId, request.materialId, normalized.quantity, normalized.unitId ?? undefined);
    await lockMaterial(tx, businessId, request.materialId);
    if (normalized.supplierId && !await tx.supplier.findFirst({ where: { id: normalized.supplierId, businessId, isActive: true } })) {
      throw new Error("Supplier not found for this business");
    }
    return inbound(tx, {
      businessId, membershipId, materialId: request.materialId, quantity,
      unitCost: new D(normalized.unitCost), reason: normalized.reason,
      reference: normalized.reference, operationKey: normalized.key,
      requestHash: normalized.hash, type: "MANUAL_RECEIPT", supplierId: normalized.supplierId,
    });
  });
}

type OutboundType = "ISSUE" | "WASTE" | "ADJUSTMENT_OUT";
interface OutboundInput {
  materialId: string;
  quantity: string;
  unitId?: string;
  reason: string;
  reference?: string;
  operationKey: string;
}

function normalizeOutbound(businessId: string, request: OutboundInput, type: OutboundType) {
  const key = operationKey(request.operationKey);
  const quantity = canonicalQuantity(request.quantity);
  const reason = normalizeReason(request.reason);
  const reference = normalizeText(request.reference);
  const unitId = normalizeUnitId(request.unitId);
  return {
    key, quantity, reason, reference, unitId,
    hash: requestHash(businessId, type, {
      materialId: request.materialId, quantity, unitId, reason, reference,
      supplierId: null, unitCost: null,
    }),
  };
}

async function stockOut(tx: Tx, businessId: string, membershipId: string, request: OutboundInput, type: OutboundType, normalized: ReturnType<typeof normalizeOutbound>) {
  const quantity = await baseQuantity(tx, businessId, request.materialId, normalized.quantity, normalized.unitId ?? undefined);
  const { balance } = await lockMaterial(tx, businessId, request.materialId);
  if (balance.lessThan(quantity)) throw new Error("Insufficient available stock");
  const layers = await tx.materialCostLayer.findMany({
    where: { businessId, materialId: request.materialId, status: "OPEN", remainingQty: { gt: 0 } },
    orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  let left = quantity;
  let cost = new D(0);
  const allocations: Array<{ materialCostLayerId: string; allocatedQuantity: Prisma.Decimal; unitCostSnapshot: Prisma.Decimal }> = [];
  for (const layer of layers) {
    if (left.isZero()) break;
    const take = D.min(left, layer.remainingQty);
    const changed = await tx.materialCostLayer.updateMany({
      where: { id: layer.id, businessId, status: "OPEN", remainingQty: { gte: take } },
      data: { remainingQty: { decrement: take }, ...(layer.remainingQty.equals(take) ? { status: "DEPLETED" } : {}) },
    });
    if (changed.count !== 1) throw new Error("FIFO layer changed concurrently; retry operation");
    allocations.push({ materialCostLayerId: layer.id, allocatedQuantity: take, unitCostSnapshot: layer.unitCost });
    cost = cost.add(take.mul(layer.unitCost));
    left = left.sub(take);
  }
  if (!left.isZero()) throw new Error("Insufficient FIFO layer stock");
  const operation = await tx.inventoryOperation.create({
    data: {
      businessId,
      materialId: request.materialId,
      performedByMembershipId: membershipId,
      operationType: type as InventoryOperationType,
      quantity,
      reason: normalized.reason,
      reference: normalized.reference,
      operationKey: normalized.key,
      requestHash: normalized.hash,
    },
  });
  await tx.inventoryCostAllocation.createMany({
    data: allocations.map((allocation) => ({ businessId, inventoryOperationId: operation.id, ...allocation })),
  });
  const movementType = type === "ISSUE" ? "INVENTORY_ISSUE" : type === "WASTE" ? "INVENTORY_WASTE" : "ADJUSTMENT_OUT";
  await tx.stockMovement.create({
    data: {
      businessId,
      materialId: request.materialId,
      movementType,
      quantity: quantity.negated(),
      inventoryOperationId: operation.id,
      unitCostSnapshot: cost.div(quantity).toDecimalPlaces(2, D.ROUND_HALF_UP),
      reason: normalized.reason,
      referenceType: "INVENTORY_OPERATION",
      referenceId: operation.id,
    },
  });
  return operation;
}

export async function issue(businessId: string, membershipId: string, request: OutboundInput) {
  const normalized = normalizeOutbound(businessId, request, "ISSUE");
  return runIdempotent(businessId, normalized.key, normalized.hash, (tx) => stockOut(tx, businessId, membershipId, request, "ISSUE", normalized));
}

export async function waste(businessId: string, membershipId: string, request: OutboundInput) {
  const normalized = normalizeOutbound(businessId, request, "WASTE");
  return runIdempotent(businessId, normalized.key, normalized.hash, (tx) => stockOut(tx, businessId, membershipId, request, "WASTE", normalized));
}

export async function adjustOut(businessId: string, membershipId: string, request: OutboundInput) {
  const normalized = normalizeOutbound(businessId, request, "ADJUSTMENT_OUT");
  return runIdempotent(businessId, normalized.key, normalized.hash, (tx) => stockOut(tx, businessId, membershipId, request, "ADJUSTMENT_OUT", normalized));
}

export async function adjustIn(businessId: string, membershipId: string, request: InboundRequest) {
  const normalized = normalizeInbound(businessId, request, "ADJUSTMENT_IN");
  return runIdempotent(businessId, normalized.key, normalized.hash, async (tx) => {
    const quantity = await baseQuantity(tx, businessId, request.materialId, normalized.quantity, normalized.unitId ?? undefined);
    await lockMaterial(tx, businessId, request.materialId);
    return inbound(tx, {
      businessId, membershipId, materialId: request.materialId, quantity,
      unitCost: new D(normalized.unitCost), reason: normalized.reason,
      reference: normalized.reference, operationKey: normalized.key,
      requestHash: normalized.hash, type: "ADJUSTMENT_IN", supplierId: null,
    });
  });
}

interface ReturnInput {
  issueOperationId: string;
  quantity: string;
  reason: string;
  reference?: string;
  operationKey: string;
}

export async function returnIssue(businessId: string, membershipId: string, request: ReturnInput) {
  const key = operationKey(request.operationKey);
  const quantity = canonicalQuantity(request.quantity);
  const reason = normalizeReason(request.reason);
  const reference = normalizeText(request.reference);
  const hash = requestHash(businessId, "RETURN", {
    issueOperationId: request.issueOperationId,
    quantity,
    reason,
    reference,
    supplierId: null,
    unitCost: null,
    unitId: null,
  });

  return runIdempotent(businessId, key, hash, async (tx) => {
    const returnQuantity = new D(quantity);
    await tx.$queryRaw`SELECT "id" FROM "InventoryOperation" WHERE "id"=${request.issueOperationId} AND "businessId"=${businessId} FOR UPDATE`;
    const issueOperation = await tx.inventoryOperation.findFirst({
      where: { id: request.issueOperationId, businessId, operationType: "ISSUE" },
    });
    if (!issueOperation) throw new Error("Original inventory issue not found");
    await tx.$queryRaw`SELECT "id" FROM "InventoryCostAllocation" WHERE "inventoryOperationId"=${issueOperation.id} ORDER BY "id" FOR UPDATE`;
    await lockMaterial(tx, businessId, issueOperation.materialId);
    const allocations = await tx.inventoryCostAllocation.findMany({
      where: { businessId, inventoryOperationId: issueOperation.id },
      orderBy: { createdAt: "asc" },
    });
    const returned = await tx.inventoryOperation.aggregate({
      where: { businessId, operationType: "RETURN", reversesOperationId: issueOperation.id },
      _sum: { quantity: true },
    });
    if ((returned._sum.quantity ?? new D(0)).add(returnQuantity).greaterThan(issueOperation.quantity)) {
      throw new Error("Return quantity exceeds unreturned issued quantity");
    }
    let left = returnQuantity;
    for (const allocation of allocations) {
      if (left.isZero()) break;
      const take = D.min(left, allocation.allocatedQuantity.sub(allocation.returnedQuantity));
      if (!take.greaterThan(0)) continue;
      const changed = await tx.inventoryCostAllocation.updateMany({
        where: { id: allocation.id, returnedQuantity: { lte: allocation.allocatedQuantity.sub(take) } },
        data: { returnedQuantity: { increment: take } },
      });
      if (changed.count !== 1) throw new Error("Return allocation changed concurrently; retry operation");
      await tx.materialCostLayer.update({
        where: { id: allocation.materialCostLayerId, businessId },
        data: { remainingQty: { increment: take }, status: "OPEN" },
      });
      left = left.sub(take);
    }
    if (!left.isZero()) throw new Error("Return exceeds original FIFO allocations");
    const operation = await tx.inventoryOperation.create({
      data: {
        businessId,
        materialId: issueOperation.materialId,
        performedByMembershipId: membershipId,
        operationType: "RETURN",
        quantity: returnQuantity,
        reason,
        reference,
        operationKey: key,
        requestHash: hash,
        reversesOperationId: issueOperation.id,
      },
    });
    const value = allocations.reduce((sum, allocation) => sum.add(allocation.allocatedQuantity.mul(allocation.unitCostSnapshot)), new D(0));
    await tx.stockMovement.create({
      data: {
        businessId,
        materialId: issueOperation.materialId,
        movementType: "INVENTORY_RETURN",
        quantity: returnQuantity,
        inventoryOperationId: operation.id,
        unitCostSnapshot: value.div(issueOperation.quantity).toDecimalPlaces(2, D.ROUND_HALF_UP),
        reason,
        referenceType: "INVENTORY_OPERATION",
        referenceId: operation.id,
      },
    });
    return operation;
  });
}

export async function createConversion(businessId: string, input: { fromUnitId: string; toUnitId: string; factor: string }) {
  if (input.fromUnitId === input.toUnitId) throw new Error("Conversion units must be different");
  const factor = decimal(input.factor, "Conversion factor", 9);
  return prisma.$transaction(async (tx) => {
    const units = await tx.unitOfMeasure.findMany({ where: { businessId, id: { in: [input.fromUnitId, input.toUnitId] } }, select: { id: true } });
    if (units.length !== 2) throw new Error("Both units must belong to this business");
    return tx.unitConversion.create({ data: { businessId, ...input, factor } });
  });
}

export async function listConversions(businessId: string) {
  return prisma.unitConversion.findMany({ where: { businessId }, include: { fromUnit: true, toUnit: true }, orderBy: { createdAt: "desc" } });
}

export async function listOperations(businessId: string, materialId?: string) {
  return prisma.inventoryOperation.findMany({
    where: { businessId, ...(materialId ? { materialId } : {}) },
    include: { material: { include: { unit: true } }, movement: true, allocations: { include: { materialCostLayer: true } }, performedBy: { select: { id: true, role: true } } },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
}

export async function balances(businessId: string) {
  const materials = await prisma.material.findMany({ where: { businessId, isActive: true }, include: { unit: true }, orderBy: { name: "asc" } });
  return Promise.all(materials.map(async (material) => {
    const [movementAggregate, layers] = await Promise.all([
      prisma.stockMovement.aggregate({ where: { businessId, materialId: material.id }, _sum: { quantity: true } }),
      prisma.materialCostLayer.findMany({ where: { businessId, materialId: material.id, status: "OPEN" }, select: { remainingQty: true, unitCost: true } }),
    ]);
    const movement = movementAggregate._sum.quantity ?? new D(0);
    const layerQuantity = layers.reduce((sum, layer) => sum.add(layer.remainingQty), new D(0));
    const inventoryValue = layers.reduce((sum, layer) => sum.add(layer.remainingQty.mul(layer.unitCost)), new D(0));
    return { material, stockBalance: movement, fifoQuantity: layerQuantity, inventoryValue, isConsistent: movement.equals(layerQuantity) };
  }));
}
