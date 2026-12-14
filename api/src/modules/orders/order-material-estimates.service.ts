import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";

const D = Prisma.Decimal;
type Tx = Prisma.TransactionClient;

const estimateInclude: Prisma.OrderMaterialEstimateInclude = {
  items: {
    include: {
      calculationComponents: { orderBy: [{ basis: "asc" }, { sizeLabelSnapshot: "asc" }] },
      missingSizeBoms: { orderBy: { sizeLabelSnapshot: "asc" } },
      requirements: {
        include: {
          materialEstimate: {
            include: { fifoLayers: { orderBy: { layerReceivedAtSnapshot: "asc" } } },
          },
        },
      },
    },
    orderBy: { id: "asc" },
  },
  materials: {
    include: {
      requirements: { include: { estimateItem: true } },
      fifoLayers: { orderBy: [{ layerReceivedAtSnapshot: "asc" }, { id: "asc" }] },
    },
    orderBy: { materialNameSnapshot: "asc" },
  },
};

export async function getOrderMaterialEstimates(businessId: string, orderId: string) {
  const order = await prisma.customerOrder.findFirst({
    where: { id: orderId, businessId },
    select: { id: true },
  });
  if (!order) return null;
  return prisma.orderMaterialEstimate.findMany({
    where: { businessId, orderId },
    select: {
      id: true,
      orderId: true,
      status: true,
      revision: true,
      totalMaterialCost: true,
      estimatedAt: true,
      _count: { select: { items: true, materials: true } },
    },
    orderBy: { revision: "desc" },
  });
}

export async function getOrderMaterialEstimate(
  businessId: string,
  orderId: string,
  estimateId: string,
) {
  return prisma.orderMaterialEstimate.findFirst({
    where: { id: estimateId, businessId, orderId },
    include: estimateInclude,
  });
}

interface RequirementSource {
  id: string;
  productId: string;
  materialId: string;
  quantityPerUnit: Prisma.Decimal;
}

interface UsageInput {
  materialId: string;
  estimateItemOrderItemId: string;
  estimateItemId: string;
  quantityPerProduct: Prisma.Decimal | null;
  requiredQuantity: Prisma.Decimal;
}

interface ComponentInput {
  estimateItemOrderItemId: string;
  productId: string;
  materialId: string;
  productSizeId: string | null;
  sizingMethod: "STANDARD" | "CUSTOM" | null;
  basis: "STANDARD_SIZE_BOM" | "GENERAL_BOM" | "LEGACY_GENERAL_BOM";
  sizeLabelSnapshot: string | null;
  garmentQuantity: number;
  quantityPerGarment: Prisma.Decimal;
  requiredQuantity: Prisma.Decimal;
}

interface MissingSizeBomInput {
  estimateItemOrderItemId: string;
  productId: string;
  orderItemSizeId: string;
  productSizeId: string;
  sizeLabelSnapshot: string;
}

interface EstimateItemInput {
  businessId: string;
  orderItemId: string;
  productId: string;
  productNameSnapshot: string;
  orderedQuantity: number;
  hasBom: boolean;
  sizingMethodSnapshot: "STANDARD" | "CUSTOM" | null;
}

function addUsage(
  byMaterial: Map<string, UsageInput[]>,
  usage: UsageInput,
) {
  const usages = byMaterial.get(usage.materialId) ?? [];
  const existing = usages.find((entry) => entry.estimateItemOrderItemId === usage.estimateItemOrderItemId);
  if (existing) {
    existing.requiredQuantity = existing.requiredQuantity.add(usage.requiredQuantity);
    if (existing.quantityPerProduct === null || usage.quantityPerProduct === null) {
      existing.quantityPerProduct = null;
    } else if (!existing.quantityPerProduct.equals(usage.quantityPerProduct)) {
      existing.quantityPerProduct = null;
    }
    return;
  }
  usages.push(usage);
  byMaterial.set(usage.materialId, usages);
}

function retryable(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
}

function maxZero(value: Prisma.Decimal): Prisma.Decimal {
  return value.greaterThan(0) ? value : new D(0);
}

export async function createOrderMaterialEstimate(businessId: string, orderId: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        // Serialize re-estimates for one order without preventing other businesses from estimating.
        await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} AND "businessId" = ${businessId} FOR UPDATE`;
        const order = await tx.customerOrder.findFirst({
          where: { id: orderId, businessId },
          include: { items: { include: { product: true, sizeQuantities: { orderBy: { id: "asc" } } } } },
        });
        if (!order) return null;

        // The order row is locked above, so revisions for this order are allocated serially.
        const latestRevision = await tx.orderMaterialEstimate.findFirst({
          where: { businessId, orderId },
          orderBy: { revision: "desc" },
          select: { revision: true },
        });
        const revision = (latestRevision?.revision ?? 0) + 1;

        const productIds = [...new Set(order.items.map((item) => item.productId))];
        if (order.items.some((item) => item.product.businessId !== businessId)) {
          throw new Error("Order contains product data outside this business");
        }

        const generalProductIds = [...new Set(order.items
          .filter((item) => item.sizingMethod !== "STANDARD")
          .map((item) => item.productId))];
        const selectedSizes = order.items.flatMap((item) => item.sizingMethod === "STANDARD"
          ? item.sizeQuantities.map((size) => ({ ...size, orderItemId: item.id, productId: item.productId }))
          : []);
        const selectedSizeIds = [...new Set(selectedSizes.map((size) => size.productSizeId))].sort();
        const selectedSizeRows = selectedSizeIds.length
          ? await tx.productSize.findMany({
              where: { businessId, id: { in: selectedSizeIds } },
              select: { id: true, productId: true },
            })
          : [];
        const selectedSizeById = new Map(selectedSizeRows.map((size) => [size.id, size]));
        for (const selectedSize of selectedSizes) {
          const size = selectedSizeById.get(selectedSize.productSizeId);
          if (!size || size.productId !== selectedSize.productId) {
            throw new Error("Order contains a product size outside this business or product");
          }
        }

        const [initialGeneralBom, initialSizeBom] = await Promise.all([
          generalProductIds.length
            ? tx.productMaterialRequirement.findMany({
                where: { businessId, productId: { in: generalProductIds }, product: { businessId } },
                select: { id: true, productId: true, materialId: true, quantityPerUnit: true },
              })
            : Promise.resolve([] as RequirementSource[]),
          selectedSizeIds.length
            ? tx.productSizeMaterialRequirement.findMany({
                where: { businessId, productSizeId: { in: selectedSizeIds } },
                select: { id: true, businessId: true, productSizeId: true, materialId: true, quantityPerUnit: true },
                orderBy: [{ productSizeId: "asc" }, { materialId: "asc" }],
              })
            : Promise.resolve([] as Array<{ id: string; businessId: string; productSizeId: string; materialId: string; quantityPerUnit: Prisma.Decimal }>),
        ]);
        const materialIds = [...new Set([
          ...initialGeneralBom.map((row) => row.materialId),
          ...initialSizeBom.map((row) => row.materialId),
        ])].sort();

        // Inventory mutations lock these same material rows. Holding the locks gives the estimate
        // a stable movement/layer snapshot while it calculates, without changing either record.
        for (const materialId of materialIds) {
          await tx.$queryRaw`SELECT "id" FROM "Material" WHERE "id" = ${materialId} AND "businessId" = ${businessId} FOR UPDATE`;
        }

        const [bom, sizeBom, materials] = await Promise.all([
          generalProductIds.length
            ? tx.productMaterialRequirement.findMany({
                where: { businessId, productId: { in: generalProductIds }, product: { businessId } },
                select: { id: true, productId: true, materialId: true, quantityPerUnit: true },
                orderBy: [{ productId: "asc" }, { materialId: "asc" }],
              })
            : Promise.resolve([] as RequirementSource[]),
          selectedSizeIds.length
            ? tx.productSizeMaterialRequirement.findMany({
                where: { businessId, productSizeId: { in: selectedSizeIds } },
                select: { id: true, businessId: true, productSizeId: true, materialId: true, quantityPerUnit: true },
                orderBy: [{ productSizeId: "asc" }, { materialId: "asc" }],
              })
            : Promise.resolve([] as Array<{ id: string; businessId: string; productSizeId: string; materialId: string; quantityPerUnit: Prisma.Decimal }>),
          materialIds.length
            ? tx.material.findMany({
                where: { businessId, id: { in: materialIds } },
                include: { unit: true },
              })
            : Promise.resolve([]),
        ]);
        if ([...bom, ...sizeBom].some((row) => !materialIds.includes(row.materialId))) {
          throw new Error("Product material requirements changed during estimation; please retry");
        }
        const materialById = new Map(materials.map((material) => [material.id, material]));
        if ([...bom, ...sizeBom].some((row) => !materialById.has(row.materialId))) {
          throw new Error("Product material configuration is invalid for this business");
        }
        if (materials.some((material) => material.unit.businessId !== businessId)) {
          throw new Error("Material base unit configuration is invalid for this business");
        }

        const bomByProduct = new Map<string, RequirementSource[]>();
        for (const requirement of bom) {
          const requirements = bomByProduct.get(requirement.productId) ?? [];
          requirements.push(requirement);
          bomByProduct.set(requirement.productId, requirements);
        }

        const sizeBomBySize = new Map<string, RequirementSource[]>();
        for (const requirement of sizeBom) {
          const size = selectedSizeById.get(requirement.productSizeId);
          if (!size || requirement.businessId !== businessId) {
            throw new Error("Product size material configuration is invalid for this business");
          }
          const requirements = sizeBomBySize.get(requirement.productSizeId) ?? [];
          requirements.push({ ...requirement, productId: size.productId });
          sizeBomBySize.set(requirement.productSizeId, requirements);
        }

        const missingSizeBoms: MissingSizeBomInput[] = [];
        const itemData: EstimateItemInput[] = order.items.map((item) => ({
          businessId,
          orderItemId: item.id,
          productId: item.productId,
          productNameSnapshot: item.product.name,
          orderedQuantity: item.quantity,
          hasBom: true,
          sizingMethodSnapshot: item.sizingMethod ?? null,
        }));

        const requiredByMaterial = new Map<string, UsageInput[]>();
        const calculationComponents: ComponentInput[] = [];
        for (let itemIndex = 0; itemIndex < order.items.length; itemIndex += 1) {
          const item = order.items[itemIndex]!;
          const estimateItem = itemData[itemIndex]!;
          if (item.sizingMethod === "STANDARD") {
            if (item.sizeQuantities.length === 0) estimateItem.hasBom = false;
            for (const selectedSize of item.sizeQuantities) {
              const requirements = sizeBomBySize.get(selectedSize.productSizeId) ?? [];
              if (requirements.length === 0) {
                estimateItem.hasBom = false;
                missingSizeBoms.push({
                  estimateItemOrderItemId: item.id,
                  productId: item.productId,
                  orderItemSizeId: selectedSize.id,
                  productSizeId: selectedSize.productSizeId,
                  sizeLabelSnapshot: selectedSize.sizeLabelSnapshot,
                });
                continue;
              }
              for (const requirement of requirements) {
                if (requirement.productId !== item.productId) {
                  throw new Error("Product size material configuration does not match this order item");
                }
                const requiredQuantity = requirement.quantityPerUnit.mul(selectedSize.quantity);
                calculationComponents.push({
                  estimateItemOrderItemId: item.id,
                  productId: item.productId,
                  materialId: requirement.materialId,
                  productSizeId: selectedSize.productSizeId,
                  sizingMethod: "STANDARD",
                  basis: "STANDARD_SIZE_BOM",
                  sizeLabelSnapshot: selectedSize.sizeLabelSnapshot,
                  garmentQuantity: selectedSize.quantity,
                  quantityPerGarment: requirement.quantityPerUnit,
                  requiredQuantity,
                });
                addUsage(requiredByMaterial, {
                  materialId: requirement.materialId,
                  estimateItemOrderItemId: item.id,
                  estimateItemId: item.id,
                  quantityPerProduct: null,
                  requiredQuantity,
                });
              }
            }
          } else {
            const basis = item.sizingMethod === "CUSTOM" ? "GENERAL_BOM" : "LEGACY_GENERAL_BOM";
            const requirements = bomByProduct.get(item.productId) ?? [];
            if (requirements.length === 0) estimateItem.hasBom = false;
            for (const requirement of requirements) {
              const requiredQuantity = requirement.quantityPerUnit.mul(item.quantity);
              calculationComponents.push({
                estimateItemOrderItemId: item.id,
                productId: item.productId,
                materialId: requirement.materialId,
                productSizeId: null,
                sizingMethod: item.sizingMethod,
                basis,
                sizeLabelSnapshot: null,
                garmentQuantity: item.quantity,
                quantityPerGarment: requirement.quantityPerUnit,
                requiredQuantity,
              });
              addUsage(requiredByMaterial, {
                materialId: requirement.materialId,
                estimateItemOrderItemId: item.id,
                estimateItemId: item.id,
                quantityPerProduct: requirement.quantityPerUnit,
                requiredQuantity,
              });
            }
          }
        }

        const materialData: Array<{
          materialId: string;
          materialNameSnapshot: string;
          baseUnitId: string;
          baseUnitNameSnapshot: string;
          baseUnitCodeSnapshot: string;
          requiredQuantity: Prisma.Decimal;
          availableQuantity: Prisma.Decimal;
          fifoAvailableQuantity: Prisma.Decimal;
          shortageQuantity: Prisma.Decimal;
          status: "COMPLETE" | "INSUFFICIENT_STOCK" | "NO_COST_LAYERS" | "INVENTORY_DISCREPANCY";
          estimatedCost: Prisma.Decimal | null;
          requirements: UsageInput[];
          fifoLayers: Array<{
            materialCostLayerId: string;
            layerReceivedAtSnapshot: Date;
            layerAvailableQuantity: Prisma.Decimal;
            allocatedQuantity: Prisma.Decimal;
            unitCostSnapshot: Prisma.Decimal;
            estimatedCost: Prisma.Decimal;
          }>;
        }> = [];

        for (const [materialId, usages] of requiredByMaterial) {
          const material = materialById.get(materialId);
          if (!material) throw new Error("Product material configuration is invalid for this business");

          const [movementAggregate, layers] = await Promise.all([
            tx.stockMovement.aggregate({ where: { businessId, materialId }, _sum: { quantity: true } }),
            tx.materialCostLayer.findMany({
              where: { businessId, materialId, status: "OPEN", remainingQty: { gt: 0 } },
              orderBy: [{ receivedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
              select: { id: true, remainingQty: true, unitCost: true, receivedAt: true },
            }),
          ]);
          const movementBalance = movementAggregate._sum.quantity ?? new D(0);
          const fifoBalance = layers.reduce((sum, layer) => sum.add(layer.remainingQty), new D(0));
          const requiredQuantity = usages.reduce((sum, usage) => sum.add(usage.requiredQuantity), new D(0));
          const physicalAvailable = maxZero(movementBalance);
          const shortageQuantity = Prisma.Decimal.max(
            new D(0),
            requiredQuantity.sub(Prisma.Decimal.min(physicalAvailable, fifoBalance)),
          );
          const inventoryDiscrepancy = movementBalance.isNegative() || !movementBalance.equals(fifoBalance);
          let status: typeof materialData[number]["status"];
          if (inventoryDiscrepancy) status = "INVENTORY_DISCREPANCY";
          else if (layers.length === 0) status = "NO_COST_LAYERS";
          else if (movementBalance.lessThan(requiredQuantity) || fifoBalance.lessThan(requiredQuantity)) status = "INSUFFICIENT_STOCK";
          else status = "COMPLETE";

          let remaining = requiredQuantity;
          let coveredCost = new D(0);
          const fifoLayers = [];
          for (const layer of layers) {
            if (!remaining.greaterThan(0)) break;
            const allocated = Prisma.Decimal.min(remaining, layer.remainingQty);
            if (!allocated.greaterThan(0)) continue;
            const extended = allocated.mul(layer.unitCost).toDecimalPlaces(2, D.ROUND_HALF_UP);
            fifoLayers.push({
              materialCostLayerId: layer.id,
              layerReceivedAtSnapshot: layer.receivedAt,
              layerAvailableQuantity: layer.remainingQty,
              allocatedQuantity: allocated,
              unitCostSnapshot: layer.unitCost,
              estimatedCost: extended,
            });
            coveredCost = coveredCost.add(extended);
            remaining = remaining.sub(allocated);
          }

          materialData.push({
            materialId,
            materialNameSnapshot: material.name,
            baseUnitId: material.unitId,
            baseUnitNameSnapshot: material.unit.name,
            baseUnitCodeSnapshot: material.unit.code,
            requiredQuantity,
            availableQuantity: movementBalance,
            fifoAvailableQuantity: fifoBalance,
            shortageQuantity,
            status,
            estimatedCost: status === "COMPLETE" ? coveredCost.toDecimalPlaces(2, D.ROUND_HALF_UP) : null,
            requirements: usages,
            fifoLayers,
          });
        }

        const complete = itemData.every((item) => item.hasBom) &&
          materialData.every((material) => material.status === "COMPLETE");
        const totalMaterialCost = complete
          ? materialData.reduce((sum, material) => sum.add(material.estimatedCost ?? new D(0)), new D(0)).toDecimalPlaces(2, D.ROUND_HALF_UP)
          : null;

        const estimate = await tx.orderMaterialEstimate.create({
          data: {
            businessId,
            orderId,
            status: complete ? "COMPLETE" : "INCOMPLETE",
            totalMaterialCost,
            revision,
          },
        });

        const estimateItemIds = new Map<string, string>();
        for (let index = 0; index < order.items.length; index++) {
          const orderItem = order.items[index]!;
          const item = itemData[index]!;
          const created = await tx.orderMaterialEstimateItem.create({
            data: { estimateId: estimate.id, orderId, ...item },
            select: { id: true },
          });
          estimateItemIds.set(orderItem.id, created.id);
        }

        if (missingSizeBoms.length) {
          await tx.orderMaterialEstimateMissingSizeBom.createMany({
            data: missingSizeBoms.map((missing) => {
              const estimateItemId = estimateItemIds.get(missing.estimateItemOrderItemId);
              if (!estimateItemId) throw new Error("Order item changed during estimation; please retry");
              return {
                businessId,
                estimateId: estimate.id,
                estimateItemId,
                productId: missing.productId,
                orderItemSizeId: missing.orderItemSizeId,
                productSizeId: missing.productSizeId,
                sizeLabelSnapshot: missing.sizeLabelSnapshot,
              };
            }),
          });
        }

        const componentsByMaterial = new Map<string, ComponentInput[]>();
        for (const component of calculationComponents) {
          const components = componentsByMaterial.get(component.materialId) ?? [];
          components.push(component);
          componentsByMaterial.set(component.materialId, components);
        }

        for (const material of materialData) {
          const created = await tx.orderMaterialEstimateMaterial.create({
            data: {
              estimateId: estimate.id,
              businessId,
              materialId: material.materialId,
              materialNameSnapshot: material.materialNameSnapshot,
              baseUnitId: material.baseUnitId,
              baseUnitNameSnapshot: material.baseUnitNameSnapshot,
              baseUnitCodeSnapshot: material.baseUnitCodeSnapshot,
              requiredQuantity: material.requiredQuantity,
              availableQuantity: material.availableQuantity,
              fifoAvailableQuantity: material.fifoAvailableQuantity,
              shortageQuantity: material.shortageQuantity,
              status: material.status,
              estimatedCost: material.estimatedCost,
            },
            select: { id: true },
          });
          if (material.requirements.length) {
            await tx.orderMaterialEstimateRequirement.createMany({
              data: material.requirements.map((requirement) => {
                const estimateItemId = estimateItemIds.get(requirement.estimateItemId);
                if (!estimateItemId) throw new Error("Order item changed during estimation; please retry");
                return {
                  businessId,
                  estimateId: estimate.id,
                  estimateItemId,
                  materialEstimateId: created.id,
                  quantityPerProduct: requirement.quantityPerProduct,
                  requiredQuantity: requirement.requiredQuantity,
                };
              }),
            });
          }
          const components = componentsByMaterial.get(material.materialId) ?? [];
          if (components.length) {
            await tx.orderMaterialEstimateComponent.createMany({
              data: components.map((component) => {
                const estimateItemId = estimateItemIds.get(component.estimateItemOrderItemId);
                if (!estimateItemId) throw new Error("Order item changed during estimation; please retry");
                return {
                  businessId,
                  estimateId: estimate.id,
                  estimateItemId,
                  productId: component.productId,
                  materialEstimateId: created.id,
                  productSizeId: component.productSizeId,
                  sizingMethod: component.sizingMethod,
                  basis: component.basis,
                  sizeLabelSnapshot: component.sizeLabelSnapshot,
                  garmentQuantity: component.garmentQuantity,
                  quantityPerGarment: component.quantityPerGarment,
                  requiredQuantity: component.requiredQuantity,
                };
              }),
            });
          }
          if (material.fifoLayers.length) {
            await tx.orderMaterialEstimateLayer.createMany({
              data: material.fifoLayers.map((layer) => ({ materialEstimateId: created.id, ...layer })),
            });
          }
        }

        return tx.orderMaterialEstimate.findFirst({
          where: { id: estimate.id, businessId, orderId },
          include: estimateInclude,
        });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10000, timeout: 30000 });
    } catch (error) {
      if (attempt < 2 && retryable(error)) continue;
      throw error;
    }
  }
  throw new Error("Could not generate an order material estimate. Please try again.");
}
