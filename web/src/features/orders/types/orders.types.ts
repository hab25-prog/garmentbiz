export type OrderStatus = "PENDING" | "CONFIRMED" | "IN_PRODUCTION" | "COMPLETED" | "DELIVERED" | "CANCELLED";
export type OrderSizingMethod = "STANDARD" | "CUSTOM";
export type GarmentMeasurementUnit = "METER" | "CENTIMETER";
export type OrderMeasurementField = "chest" | "waist" | "hip" | "shoulder" | "sleeveLength" | "garmentLength" | "neck" | "inseam" | "thigh" | "wrist";
export interface OrderItemSize {
  id: string;
  businessId: string;
  orderItemId: string;
  productId: string;
  productSizeId: string;
  sizeLabelSnapshot: string;
  quantity: number;
  createdAt: string;
}
export interface OrderItemMeasurement {
  id: string;
  businessId: string;
  orderItemId: string;
  garmentNumber: number;
  measurementUnit: GarmentMeasurementUnit;
  chestCm: string | null;
  waistCm: string | null;
  hipCm: string | null;
  shoulderCm: string | null;
  sleeveLengthCm: string | null;
  garmentLengthCm: string | null;
  neckCm: string | null;
  inseamCm: string | null;
  thighCm: string | null;
  wristCm: string | null;
  createdAt: string;
}
export interface OrderItem {
  id: string;
  productId: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  description: string | null;
  sizingMethod: OrderSizingMethod | null;
  sizeQuantities?: OrderItemSize[];
  measurements?: OrderItemMeasurement[];
  product: { id: string; name: string; sku: string | null };
}
export type ProductionBatchStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
export interface OrderProductionBatch {
  id: string;
  batchNo: string;
  orderItemId: string | null;
  status: ProductionBatchStatus;
  plannedQuantity: number;
  completedQuantity: number;
  startDate: string | null;
  completedAt: string | null;
  orderItem: { id: string; product: { id: string; name: string; sku: string | null } } | null;
}
export interface OrderActualMaterialCost {
  totalReconciledMaterialCost: string;
  batchCosts: Array<{ batchId: string; batchNo: string; orderItemId: string | null; status: ProductionBatchStatus; materialCost: string; usageCount: number; reconciledUsageCount: number; unreconciledUsageCount: number }>;
  productCosts: Array<{ orderItemId: string; productName: string; materialCost: string }>;
  activeBatchCount: number;
  completedBatchCount: number;
  unreconciledUsageCount: number;
  isFinal: boolean;
  isProvisional: boolean;
}
export interface EstimatedActualCostItem { orderItemId: string; productName: string; completedQuantity: number; estimatedMaterialCost: string | null; actualMaterialCost: string | null; variance: string | null; variancePercent: string | null; estimatedCostPerUnit: string | null; actualCostPerUnit: string | null; unreconciledUsageCount: number; unavailableReason: string | null }
export interface EstimatedVsActualMaterialCost { status: "UNAVAILABLE" | "NO_COMPLETED_PRODUCTION" | "PROVISIONAL" | "COMPLETE"; unavailableReason: string | null; estimateId: string | null; estimatedMaterialCost: string | null; actualMaterialCost: string | null; variance: string | null; variancePercent: string | null; completedQuantity: number; items: EstimatedActualCostItem[] }
export interface Order { id: string; orderNo: string; orderDate: string; dueDate: string | null; notes: string | null; totalAmount: string; status: OrderStatus; customer: { id: string; name: string; phone: string | null; email: string | null }; items: OrderItem[]; batches?: OrderProductionBatch[]; productionActualMaterialCost?: OrderActualMaterialCost; estimatedVsActualMaterialCost?: EstimatedVsActualMaterialCost }
export type CreateOrderItemInput = {
  productId: string;
  sizingMethod: "STANDARD";
  sizes: Array<{ productSizeId: string; quantity: number }>;
  unitPrice?: string;
  description?: string;
} | {
  productId: string;
  sizingMethod: "CUSTOM";
  garments: Array<{
    measurementUnit: GarmentMeasurementUnit;
    measurements: Partial<Record<OrderMeasurementField, string>>;
  }>;
  unitPrice?: string;
  description?: string;
};
import type { CalendarDateInput } from "../../../app/calendar/calendar-date";
export interface CreateOrderInput { customerId: string; orderDate: CalendarDateInput; dueDate?: CalendarDateInput; notes?: string; items: CreateOrderItemInput[] }

export type MaterialEstimateStatus = "COMPLETE" | "INCOMPLETE";
export type MaterialEstimateLineStatus = "COMPLETE" | "INSUFFICIENT_STOCK" | "NO_COST_LAYERS" | "INVENTORY_DISCREPANCY";
export type OrderMaterialEstimateBasis = "STANDARD_SIZE_BOM" | "GENERAL_BOM" | "LEGACY_GENERAL_BOM";
export interface OrderMaterialEstimateSummary {
  id: string;
  orderId: string;
  status: MaterialEstimateStatus;
  revision: number;
  totalMaterialCost: string | null;
  estimatedAt: string;
  _count: { items: number; materials: number };
}
export interface OrderMaterialEstimateFifoLayer {
  id: string;
  materialEstimateId: string;
  materialCostLayerId: string;
  layerReceivedAtSnapshot: string;
  layerAvailableQuantity: string;
  allocatedQuantity: string;
  unitCostSnapshot: string;
  estimatedCost: string;
}
export interface OrderMaterialEstimateMaterialSnapshot {
  id: string;
  businessId: string;
  estimateId: string;
  materialId: string;
  materialNameSnapshot: string;
  baseUnitId: string;
  baseUnitNameSnapshot: string;
  baseUnitCodeSnapshot: string;
  requiredQuantity: string;
  availableQuantity: string;
  fifoAvailableQuantity: string;
  shortageQuantity: string;
  status: MaterialEstimateLineStatus;
  estimatedCost: string | null;
  fifoLayers: OrderMaterialEstimateFifoLayer[];
}
export interface OrderMaterialEstimateRequirementFields {
  id: string;
  businessId: string;
  estimateId: string;
  estimateItemId: string;
  materialEstimateId: string;
  quantityPerProduct: string | null;
  requiredQuantity: string;
}
export interface OrderMaterialEstimateComponentSnapshot {
  id: string;
  businessId: string;
  estimateId: string;
  estimateItemId: string;
  productId: string;
  materialEstimateId: string;
  productSizeId: string | null;
  sizingMethod: OrderSizingMethod | null;
  basis: OrderMaterialEstimateBasis;
  sizeLabelSnapshot: string | null;
  garmentQuantity: number;
  quantityPerGarment: string;
  requiredQuantity: string;
  createdAt: string;
}
export interface OrderMaterialEstimateMissingSizeBomSnapshot {
  id: string;
  businessId: string;
  estimateId: string;
  estimateItemId: string;
  productId: string;
  productSizeId: string;
  sizeLabelSnapshot: string;
  createdAt: string;
}
export interface OrderMaterialEstimateItemFields {
  id: string;
  businessId: string;
  orderId: string;
  estimateId: string;
  orderItemId: string;
  productId: string;
  productNameSnapshot: string;
  orderedQuantity: number;
  hasBom: boolean;
  sizingMethodSnapshot: OrderSizingMethod | null;
}
export interface OrderMaterialEstimateItemSnapshot extends OrderMaterialEstimateItemFields {
  calculationComponents: OrderMaterialEstimateComponentSnapshot[];
  missingSizeBoms: OrderMaterialEstimateMissingSizeBomSnapshot[];
  requirements: Array<OrderMaterialEstimateRequirementFields & { materialEstimate: OrderMaterialEstimateMaterialSnapshot }>;
}
export interface OrderMaterialEstimate {
  id: string;
  businessId: string;
  orderId: string;
  status: MaterialEstimateStatus;
  revision: number;
  totalMaterialCost: string | null;
  estimatedAt: string;
  items: OrderMaterialEstimateItemSnapshot[];
  materials: Array<OrderMaterialEstimateMaterialSnapshot & {
    requirements: Array<OrderMaterialEstimateRequirementFields & {
      estimateItem: OrderMaterialEstimateItemFields;
    }>;
  }>;
}

export interface OrderPricingCalculation {
  id: string;
  orderId: string;
  materialEstimateId: string;
  markupPercent: string;
  materialCost: string;
  markupAmount: string;
  minimumOrderPrice: string;
  averageUnitPrice: string;
  totalOrderedQuantity: string;
  calculatedAt: string;
  materialEstimate: { id: string; status: MaterialEstimateStatus; estimatedAt: string; totalMaterialCost: string | null };
}

export interface OrderPricingResponse {
  latestEstimate: { id: string; status: MaterialEstimateStatus; totalMaterialCost: string | null; estimatedAt: string } | null;
  currentPricing: OrderPricingCalculation | null;
  history: OrderPricingCalculation[];
}
