import type { OrderItemSize, ProductionBatch } from "../types/production.types";

export interface SizeAllocationAvailability extends OrderItemSize {
  allocatedQuantity: number;
  remainingQuantity: number;
}

type BatchAllocationSource = Pick<ProductionBatch, "orderItemId" | "status" | "sizeAllocations">;

export function getSizeAllocationAvailability(
  sizes: OrderItemSize[],
  batches: BatchAllocationSource[],
  orderItemId: string,
): SizeAllocationAvailability[] {
  const allocated = new Map<string, number>();
  for (const batch of batches) {
    if (batch.orderItemId !== orderItemId || batch.status === "CANCELLED") continue;
    for (const allocation of batch.sizeAllocations ?? []) {
      allocated.set(allocation.orderItemSizeId, (allocated.get(allocation.orderItemSizeId) ?? 0) + allocation.quantity);
    }
  }

  return sizes.map((size) => {
    const allocatedQuantity = allocated.get(size.id) ?? 0;
    return {
      ...size,
      allocatedQuantity,
      remainingQuantity: Math.max(0, size.quantity - allocatedQuantity),
    };
  });
}

export interface StandardBatchAllocationResult {
  ok: true;
  plannedQuantity: number;
  sizeAllocations: Array<{ orderItemSizeId: string; quantity: number }>;
}

export interface StandardBatchAllocationError {
  ok: false;
  error: string;
}

export function getDraftPlannedQuantity(drafts: Record<string, string>): number {
  let total = 0;
  for (const value of Object.values(drafts)) {
    const normalized = value.trim();
    if (!/^\d+$/.test(normalized)) continue;
    const quantity = Number(normalized);
    if (!Number.isSafeInteger(quantity) || quantity <= 0) continue;
    total += quantity;
    if (!Number.isSafeInteger(total)) return 0;
  }
  return total;
}

export function buildStandardBatchAllocation(
  availability: SizeAllocationAvailability[],
  drafts: Record<string, string>,
): StandardBatchAllocationResult | StandardBatchAllocationError {
  if (availability.length === 0) return { ok: false, error: "This order item has no saved size quantities." };

  const sizeAllocations: StandardBatchAllocationResult["sizeAllocations"] = [];
  let plannedQuantity = 0;
  for (const size of availability) {
    const value = drafts[size.id]?.trim() ?? "";
    if (!value) continue;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
      return { ok: false, error: `Enter a positive whole quantity for ${size.sizeLabelSnapshot}.` };
    }
    const quantity = Number(value);
    if (quantity > size.remainingQuantity) {
      return { ok: false, error: `Quantity for ${size.sizeLabelSnapshot} exceeds its remaining allocation of ${size.remainingQuantity}.` };
    }
    plannedQuantity += quantity;
    if (!Number.isSafeInteger(plannedQuantity)) return { ok: false, error: "The planned quantity is too large." };
    sizeAllocations.push({ orderItemSizeId: size.id, quantity });
  }

  if (sizeAllocations.length === 0) return { ok: false, error: "Allocate at least one garment size." };
  return { ok: true, plannedQuantity, sizeAllocations };
}

/** Validate decimal text without converting it to a floating-point number. */
export function isPositiveMaterialQuantity(value: string): boolean {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(normalized)) return false;
  return /[1-9]/.test(normalized.replace(".", ""));
}

function decimalThousandths(value: string): bigint | null {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  return BigInt(whole!) * 1000n + BigInt(fraction.padEnd(3, "0"));
}

export function remainingMaterialQuantity(issued: string, consumed: string, returned: string, wasted: string): string | null {
  const values = [issued, consumed, returned, wasted].map(decimalThousandths);
  if (values.some((value) => value === null)) return null;
  const [issuedValue, consumedValue, returnedValue, wastedValue] = values as [bigint, bigint, bigint, bigint];
  const remaining = issuedValue - consumedValue - returnedValue - wastedValue;
  if (remaining < 0n) return null;
  return `${remaining / 1000n}.${String(remaining % 1000n).padStart(3, "0")}`;
}

export function reconciliationAmountsMatch(issued: string, consumed: string, returned: string, wasted: string): boolean {
  const issuedValue = decimalThousandths(issued);
  const consumedValue = decimalThousandths(consumed);
  const returnedValue = decimalThousandths(returned);
  const wastedValue = decimalThousandths(wasted);
  return issuedValue !== null && consumedValue !== null && returnedValue !== null && wastedValue !== null &&
    consumedValue + returnedValue + wastedValue === issuedValue;
}

/** Validates incremental event quantities without converting decimal strings to floating point. */
export function reconciliationDeltasWithinAvailable(available: string, consumed: string, returned: string, wasted: string): boolean {
  const availableValue = decimalThousandths(available);
  const consumedValue = decimalThousandths(consumed);
  const returnedValue = decimalThousandths(returned);
  const wastedValue = decimalThousandths(wasted);
  return availableValue !== null && consumedValue !== null && returnedValue !== null && wastedValue !== null &&
    consumedValue + returnedValue + wastedValue > 0n &&
    consumedValue + returnedValue + wastedValue <= availableValue;
}

export function materialSuggestionWarning(
  warning: { code: string; productName?: string; sizeLabel?: string; materialName?: string },
): { key: string; values?: Record<string, string> } {
  switch (warning.code) {
    case "STANDARD_SIZE_ALLOCATIONS_MISSING":
      return { key: "This historical standard batch for {product} has no saved size allocations. Exact size-based material suggestions are unavailable; no general BOM fallback was used.", values: { product: warning.productName ?? "this product" } };
    case "SIZE_BOM_MISSING":
      return { key: "No size-specific material requirements are configured for {product}, size {size}. No general BOM fallback was used.", values: { product: warning.productName ?? "this product", size: warning.sizeLabel ?? "" } };
    case "GENERAL_BOM_MISSING":
      return { key: "No general material requirements are configured for {product}.", values: { product: warning.productName ?? "this product" } };
    case "ORDER_ITEM_UNAVAILABLE":
      return { key: "The order item is unavailable, so material suggestions cannot be calculated." };
    case "INCOMPLETE_MATERIAL_RECONCILIATION":
      return { key: "Material issue reconciliation is incomplete for {material}. Unreconciled quantity is still treated as held by this batch.", values: { material: warning.materialName ?? "this material" } };
    case "INCONSISTENT_MATERIAL_RECONCILIATION":
      return { key: "Material reconciliation totals are inconsistent for {material}. Review its issue history before issuing more.", values: { material: warning.materialName ?? "this material" } };
    default:
      return { key: "Some material suggestion details need review." };
  }
}
