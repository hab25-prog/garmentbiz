import type {
  CreateOrderItemInput,
  GarmentMeasurementUnit,
  OrderMeasurementField,
} from "../types/orders.types";

export interface OrderDraftGarment {
  id: string;
  measurementUnit: GarmentMeasurementUnit;
  measurements: Record<OrderMeasurementField, string>;
}

export interface OrderDraftLine {
  id: string;
  productId: string;
  sizingMethod: "STANDARD" | "CUSTOM";
  sizeQuantities: Record<string, string>;
  garments: OrderDraftGarment[];
  unitPrice: string;
  description: string;
}

export interface OrderQuantityPreview {
  quantity: number | null;
  error: string | null;
}

export const ORDER_MEASUREMENT_FIELDS: Array<{ key: OrderMeasurementField; label: string }> = [
  { key: "chest", label: "Chest" },
  { key: "waist", label: "Waist" },
  { key: "hip", label: "Hip" },
  { key: "shoulder", label: "Shoulder" },
  { key: "sleeveLength", label: "Sleeve length" },
  { key: "garmentLength", label: "Garment length" },
  { key: "neck", label: "Neck" },
  { key: "inseam", label: "Inseam" },
  { key: "thigh", label: "Thigh" },
  { key: "wrist", label: "Wrist" },
];

let nextDraftId = 0;

function draftId(prefix: string): string {
  nextDraftId += 1;
  return `${prefix}-${Date.now()}-${nextDraftId}`;
}

export function createEmptyGarment(): OrderDraftGarment {
  return {
    id: draftId("garment"),
    measurementUnit: "CENTIMETER",
    measurements: {
      chest: "", waist: "", hip: "", shoulder: "", sleeveLength: "",
      garmentLength: "", neck: "", inseam: "", thigh: "", wrist: "",
    },
  };
}

export function createEmptyOrderLine(): OrderDraftLine {
  return {
    id: draftId("line"),
    productId: "",
    sizingMethod: "STANDARD",
    sizeQuantities: {},
    garments: [createEmptyGarment()],
    unitPrice: "",
    description: "",
  };
}

export function resetOrderLineForProduct(line: OrderDraftLine, product: ProductPriceDefaults): OrderDraftLine {
  return {
    ...line,
    productId: product.id,
    sizeQuantities: {},
    garments: [createEmptyGarment()],
    unitPrice: product.basePrice ?? "",
    description: "",
  };
}

interface ProductPriceDefaults {
  id: string;
  basePrice: string | null;
}

export function canOverrideUnitPrice(role: string | null | undefined): boolean {
  return role !== "MANAGER";
}

export function applyOrderPriceRole(
  lines: OrderDraftLine[],
  products: ProductPriceDefaults[],
  role: string | null | undefined,
): OrderDraftLine[] {
  if (canOverrideUnitPrice(role)) return lines;
  const productById = new Map(products.map((product) => [product.id, product]));
  return lines.map((line) => {
    const product = productById.get(line.productId);
    return product ? { ...line, unitPrice: product.basePrice ?? "" } : line;
  });
}

export function isValidMeasurement(value: string, unit: GarmentMeasurementUnit): boolean {
  const normalized = value.trim();
  if (!normalized) return true;
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return false;
  const [whole = "0", fraction = ""] = normalized.split(".");
  const hundredths = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  if (hundredths <= 0n) return false;
  return hundredths <= (unit === "METER" ? 300n : 30_000n);
}

export function getOrderLineQuantity(line: OrderDraftLine): number {
  return getOrderLineQuantityPreview(line).quantity ?? 0;
}

export function getOrderLineQuantityPreview(line: OrderDraftLine): OrderQuantityPreview {
  if (line.sizingMethod === "CUSTOM") {
    if (line.garments.length === 0) {
      return { quantity: null, error: "Add at least one garment to each custom-sized product line." };
    }
    for (let index = 0; index < line.garments.length; index += 1) {
      const garment = line.garments[index]!;
      let measurementCount = 0;
      for (const { key } of ORDER_MEASUREMENT_FIELDS) {
        const value = garment.measurements[key].trim();
        if (!value) continue;
        if (!isValidMeasurement(value, garment.measurementUnit)) {
          return { quantity: null, error: "Measurements must be positive, use up to two decimal places, and not exceed 3 meters or 300 centimeters." };
        }
        measurementCount += 1;
      }
      if (measurementCount === 0) {
        return { quantity: null, error: `Garment ${index + 1} needs at least one measurement.` };
      }
    }
    return { quantity: line.garments.length, error: null };
  }

  let total = 0;
  let hasSelection = false;
  for (const value of Object.values(line.sizeQuantities)) {
    if (!value.trim()) continue;
    hasSelection = true;
    if (!/^[1-9]\d*$/.test(value.trim())) {
      return { quantity: null, error: "Enter a positive whole-number quantity for every selected size." };
    }
    const quantity = Number(value);
    if (!Number.isSafeInteger(quantity) || quantity > 2_147_483_647 || total + quantity > 2_147_483_647) {
      return { quantity: null, error: "The product line quantity exceeds the supported limit." };
    }
    total += quantity;
  }
  return hasSelection
    ? { quantity: total, error: null }
    : { quantity: null, error: "Select at least one active size and enter its quantity." };
}

export function getOrderQuantityPreview(lines: OrderDraftLine[]): number | null {
  if (lines.length === 0 || lines.some((line) => !line.productId || getOrderLineQuantityPreview(line).quantity === null)) return null;
  return lines.reduce((total, line) => total + (getOrderLineQuantityPreview(line).quantity ?? 0), 0);
}

export type OrderItemsBuildResult =
  | { ok: true; items: CreateOrderItemInput[]; totalQuantity: number }
  | { ok: false; error: string };

export function buildOrderItems(
  lines: OrderDraftLine[],
  activeSizeIdsByLine: Map<string, Set<string>>,
): OrderItemsBuildResult {
  if (lines.length === 0) return { ok: false, error: "Add at least one product line." };
  const productIds = lines.map((line) => line.productId.trim());
  if (productIds.some((id) => !id)) return { ok: false, error: "Choose a product for every product line." };
  if (new Set(productIds).size !== productIds.length) return { ok: false, error: "A product can only appear once in an order." };

  const items: CreateOrderItemInput[] = [];
  let totalQuantity = 0;
  for (const line of lines) {
    const common = {
      productId: line.productId.trim(),
      ...(line.unitPrice.trim() ? { unitPrice: line.unitPrice.trim() } : {}),
      ...(line.description.trim() ? { description: line.description.trim() } : {}),
    };
    if (line.sizingMethod === "STANDARD") {
      const sizes: Array<{ productSizeId: string; quantity: number }> = [];
      let lineQuantity = 0;
      for (const [productSizeId, value] of Object.entries(line.sizeQuantities)) {
        if (!value.trim()) continue;
        if (!activeSizeIdsByLine.get(line.id)?.has(productSizeId)) {
          return { ok: false, error: "A selected size is no longer active. Refresh its sizes and review the product line." };
        }
        if (!/^[1-9]\d*$/.test(value.trim())) {
          return { ok: false, error: "Enter a positive whole-number quantity for every selected size." };
        }
        const quantity = Number(value);
        if (!Number.isSafeInteger(quantity) || quantity > 2_147_483_647) {
          return { ok: false, error: "A size quantity exceeds the supported limit." };
        }
        lineQuantity += quantity;
        if (lineQuantity > 2_147_483_647) return { ok: false, error: "The product line quantity exceeds the supported limit." };
        sizes.push({ productSizeId, quantity });
      }
      if (sizes.length === 0) return { ok: false, error: "Select at least one active size and enter its quantity." };
      items.push({ ...common, sizingMethod: "STANDARD", sizes });
      totalQuantity += lineQuantity;
    } else {
      if (line.garments.length === 0) return { ok: false, error: "Add at least one garment to each custom-sized product line." };
      const garments: Array<{ measurementUnit: GarmentMeasurementUnit; measurements: Partial<Record<OrderMeasurementField, string>> }> = [];
      for (let index = 0; index < line.garments.length; index += 1) {
        const garment = line.garments[index]!;
        const measurements: Partial<Record<OrderMeasurementField, string>> = {};
        for (const { key } of ORDER_MEASUREMENT_FIELDS) {
          const value = garment.measurements[key].trim();
          if (!value) continue;
          if (!isValidMeasurement(value, garment.measurementUnit)) {
            return {
              ok: false,
              error: "Measurements must be positive, use up to two decimal places, and not exceed 3 meters or 300 centimeters.",
            };
          }
          measurements[key] = value;
        }
        if (Object.keys(measurements).length === 0) {
          return { ok: false, error: `Garment ${index + 1} needs at least one measurement.` };
        }
        garments.push({ measurementUnit: garment.measurementUnit, measurements });
      }
      items.push({ ...common, sizingMethod: "CUSTOM", garments });
      totalQuantity += garments.length;
    }
  }
  return { ok: true, items, totalQuantity };
}

function trimDecimal(value: string): string {
  const [whole = "0", fraction = ""] = value.split(".");
  const normalizedWhole = whole.replace(/^0+(?=\d)/, "");
  const normalizedFraction = fraction.replace(/0+$/, "");
  return normalizedFraction ? `${normalizedWhole}.${normalizedFraction}` : normalizedWhole;
}

/** API measurement values are centimeters; format without floating-point conversion. */
export function formatStoredMeasurement(valueCm: string | null, unit: GarmentMeasurementUnit): string | null {
  if (valueCm === null || !/^\d+(?:\.\d+)?$/.test(valueCm)) return null;
  if (unit === "CENTIMETER") return trimDecimal(valueCm);
  const [whole = "0", fraction = ""] = valueCm.split(".");
  const centimetersHundredths = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  const metersTenThousandths = centimetersHundredths;
  const rendered = `${metersTenThousandths / 10_000n}.${(metersTenThousandths % 10_000n).toString().padStart(4, "0")}`;
  return trimDecimal(rendered);
}
