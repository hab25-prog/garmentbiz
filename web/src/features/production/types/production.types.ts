export type ProductionStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
export interface ProductionBatch {
 id:string; businessId:string; orderId:string; orderItemId:string|null; employeeId:string|null; batchNo:string; status:ProductionStatus; plannedQuantity:number; completedQuantity:number; startDate:string|null; completedAt:string|null; notes:string|null; createdAt:string;
 order:{id:string;orderNo:string;status:string;customer:{name:string};items?:OrderItem[]};
 orderItem:{id:string;quantity:number;product:{id:string;name:string;sku:string|null}}|null;
 employee:{id:string;fullName:string}|null; materialUsages?:MaterialUsage[]; sizeAllocations?:ProductionBatchSizeAllocation[]; costSheet?:(Omit<ProductionCostSheet,"markupAmount"> & {markupAmount?:string})|null;
}
export interface OrderItemSize {id:string;productSizeId:string;sizeLabelSnapshot:string;quantity:number}
export interface OrderItem {id:string;productId:string;quantity:number;sizingMethod:"STANDARD"|"CUSTOM"|null;sizeQuantities?:OrderItemSize[];product:{id:string;name:string;sku:string|null}}
export interface ProductionBatchSizeAllocation {id:string;businessId:string;orderId:string;productionBatchId:string;orderItemId:string;productId:string;orderItemSizeId:string;productSizeId:string;sizeLabelSnapshot:string;quantity:number;createdAt:string}
export interface ProductionMaterial {id:string;name:string;availableStock:string;unit:{name:string;code:string}}
export interface MaterialUsage {id:string;materialId:string;issuedQuantity:string;consumedQuantity:string;returnedQuantity:string;wastedQuantity:string;unitCostSnapshot:string|null;totalCost:string|null;issueReference?:string|null;issuedAt?:string|null;issuedValue?:string|null;issuedByName?:string|null;isLegacyIssue?:boolean;heldValue?:string|null;consumedValue?:string|null;returnedValue?:string|null;wastedValue?:string|null;costBreakdownStatus?:"LEGACY_AGGREGATE"|"EVENT_RECONCILED";notes:string|null;material:{id:string;name:string;unit:{name:string;code:string}};costAllocations?:Array<{id:string;allocatedQuantity:string;returnedQuantity:string;unitCostSnapshot?:string|null;materialCostLayer?:{receivedAt:string;originalQty?:string;remainingQty?:string;status:string}}> ;reconciliationEvents?:ProductionMaterialReconciliationEvent[]}
export interface ProductionMaterialReconciliationEvent {id:string;consumedQuantity:string;returnedQuantity:string;wastedQuantity:string;notes:string|null;recordedAt:string;actorName:string;consumedValue?:string|null;returnedValue?:string|null;wastedValue?:string|null;costAllocations?:Array<{id:string;materialCostAllocationId:string;consumedQuantity:string;returnedQuantity:string;wastedQuantity:string;unitCostSnapshot:string}>}
export interface ReconciliationEventResponse {issue:Omit<MaterialUsage,"material"> & {material?:MaterialUsage["material"]};event:ProductionMaterialReconciliationEvent|null;replayed:boolean;returnedValue:string}
export type MaterialReconciliationStatus="RECONCILED"|"INCOMPLETE"|"INCONSISTENT";
export interface ProductionMaterialSuggestion {
 materialId:string;materialName:string;unit:{name:string;code:string};requiredQuantity:string;previouslyIssuedQuantity:string;
 consumedQuantity:string;returnedQuantity:string;wastedQuantity:string;unreconciledQuantity:string;reconciliationStatus:MaterialReconciliationStatus;
 remainingSuggestedIssueQuantity:string;currentStockMovementBalance:string;availableFifoLayerQuantity:string;shortageQuantity:string;inventoryDiscrepancy:boolean;
 status:"SUFFICIENT"|"INSUFFICIENT_STOCK"|"INVENTORY_DISCREPANCY";
}
export interface MaterialSuggestionWarning {code:string;productName?:string;sizeLabel?:string;materialName?:string}
export interface ProductionMaterialSuggestions {
 batchId:string;batchNo:string;plannedQuantity:number;calculationBasis:"STANDARD_SIZE_BOM"|"GENERAL_BOM"|"LEGACY_GENERAL_BOM"|"UNAVAILABLE";
 complete:boolean;warnings:MaterialSuggestionWarning[];materials:ProductionMaterialSuggestion[];
}
export interface CostAllocation {id:string;allocatedQuantity:string;returnedQuantity:string;unitCostSnapshot:string}
export interface ProductionCostSheet {id:string;materialCost:string;laborCost:string;otherDirectCost:string;totalDirectCost:string;costedQuantity:number;breakEvenUnitPrice:string;markupPercent:string;markupAmount:string;suggestedUnitPrice:string;notes:string|null;calculatedAt:string}
export interface CreateBatchInput {orderId:string;orderItemId?:string;plannedQuantity:number;sizeAllocations?:Array<{orderItemSizeId:string;quantity:number}>;employeeId?:string;notes?:string}
export interface CostSheetInput {laborCost:string;otherDirectCost:string;costedQuantity:number;markupPercent:string;notes?:string}
