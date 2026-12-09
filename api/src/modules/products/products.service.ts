import { Prisma } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { nextBusinessCode } from "../business-codes/business-codes.service.js";

const MAX_BOM_QUANTITY = new Prisma.Decimal("99999999999.999");

export function parseBomQuantity(value: unknown): Prisma.Decimal {
  if (typeof value !== "string" || !/^\d+(\.\d{1,3})?$/.test(value.trim())) {
    throw new Error("Required quantity must be a positive decimal with up to three decimal places");
  }
  const quantity = new Prisma.Decimal(value.trim());
  if (!quantity.greaterThan(0) || quantity.greaterThan(MAX_BOM_QUANTITY)) {
    throw new Error("Required quantity must be greater than zero and within supported precision");
  }
  return quantity;
}

export async function getProductMaterialRequirements(businessId: string, productId: string) {
  const product = await prisma.product.findFirst({
    where: { id: productId, businessId },
    select: { id: true },
  });
  if (!product) return null;
  return prisma.productMaterialRequirement.findMany({
    where: { businessId, productId },
    include: { material: { include: { unit: true } } },
    orderBy: { createdAt: "asc" },
  });
}

export async function createProductMaterialRequirement(
  businessId: string,
  productId: string,
  materialId: string,
  quantityPerUnit: Prisma.Decimal,
) {
  return prisma.$transaction(async (tx) => {
    const [product, material] = await Promise.all([
      tx.product.findFirst({ where: { id: productId, businessId }, select: { id: true } }),
      tx.material.findFirst({ where: { id: materialId, businessId, isActive: true }, select: { id: true } }),
    ]);
    if (!product) throw new Error("Product not found for this business");
    if (!material) throw new Error("Active material not found for this business");
    return tx.productMaterialRequirement.create({
      data: { businessId, productId, materialId, quantityPerUnit },
      include: { material: { include: { unit: true } } },
    });
  });
}

export async function updateProductMaterialRequirement(
  businessId: string,
  productId: string,
  requirementId: string,
  quantityPerUnit: Prisma.Decimal,
) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
    if (!product) return null;
    const requirement = await tx.productMaterialRequirement.findFirst({
      where: { id: requirementId, businessId, productId },
      select: { id: true },
    });
    if (!requirement) return null;
    return tx.productMaterialRequirement.update({
      where: { id: requirement.id },
      data: { quantityPerUnit },
      include: { material: { include: { unit: true } } },
    });
  });
}

export async function removeProductMaterialRequirement(
  businessId: string,
  productId: string,
  requirementId: string,
) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
    if (!product) return false;
    const deleted = await tx.productMaterialRequirement.deleteMany({
      where: { id: requirementId, businessId, productId },
    });
    return deleted.count === 1;
  });
}

export interface CreateProductInput {
  businessId: string;
  name: string;
  description?: string;
  category?: string;
  basePrice?: Prisma.Decimal;
}

export async function createProduct(input: CreateProductInput) {
  try {
    return await prisma.$transaction(async (tx) => {
      const business = await tx.business.findUnique({ where: { id: input.businessId }, select: { id: true } });
      if (!business) throw new Error("Business not found");
      const sku = await nextBusinessCode(tx, input.businessId, "PRODUCT", "PRD");
      return tx.product.create({
        data: {
          businessId: input.businessId,
          name: input.name,
          sku,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.basePrice !== undefined ? { basePrice: input.basePrice } : {}),
        },
      });
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new Error("Product code already exists for this business");
    }
    throw error;
  }
}

export async function getProducts(businessId: string) {
  return prisma.product.findMany({
    where: { businessId },
    include: { _count: { select: { materialRequirements: true } } },
    orderBy: { name: "asc" },
  });
}

const MAX_SIZE_LABEL_LENGTH = 80;

export function normalizeProductSizeLabel(value: unknown): { label: string; normalizedLabel: string } {
  if (typeof value !== "string") throw new Error("Size label is required");
  const label = value.trim();
  if (!label) throw new Error("Size label is required");
  if (label.length > MAX_SIZE_LABEL_LENGTH) throw new Error("Size label cannot exceed 80 characters");
  return { label, normalizedLabel: label.toLowerCase() };
}

export async function listProductSizes(businessId: string, productId: string) {
  const product = await prisma.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
  if (!product) return null;
  return prisma.productSize.findMany({
    where: { businessId, productId },
    include: { _count: { select: { orderItemSizes: true } } },
    orderBy: [{ sortOrder: "asc" }, { normalizedLabel: "asc" }],
  });
}

export async function listProductSizeTemplates() {
  return prisma.productSizeTemplate.findMany({
    include: { entries: { orderBy: [{ sortOrder: "asc" }, { normalizedLabel: "asc" }] } },
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
}

export interface ApplyProductSizeTemplateResult {
  created: Awaited<ReturnType<typeof createProductSize>>[];
  skipped: Array<{
    templateEntryId: string;
    label: string;
    existingSizeId: string;
    reason: "already_configured" | "inactive_size";
  }>;
}

export async function applyProductSizeTemplate(
  businessId: string,
  productId: string,
  templateId: string,
  entryIds: string[],
): Promise<ApplyProductSizeTemplateResult> {
  if (!Array.isArray(entryIds) || entryIds.length === 0 || entryIds.length > 100) {
    throw new Error("Select between 1 and 100 template sizes");
  }
  if (new Set(entryIds).size !== entryIds.length) {
    throw new Error("Duplicate template entry IDs are not allowed");
  }

  return prisma.$transaction(async (tx) => {
    const lockedProducts = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Product"
      WHERE "id" = ${productId} AND "businessId" = ${businessId}
      FOR UPDATE
    `;
    if (lockedProducts.length === 0) throw new Error("Product not found for this business");

    const template = await tx.productSizeTemplate.findUnique({
      where: { id: templateId },
      select: { id: true },
    });
    if (!template) throw new Error("Size template not found");

    const entries = await tx.productSizeTemplateEntry.findMany({
      where: { templateId, id: { in: entryIds } },
      select: { id: true, label: true, normalizedLabel: true, sortOrder: true },
      orderBy: [{ sortOrder: "asc" }, { normalizedLabel: "asc" }],
    });
    if (entries.length !== entryIds.length) {
      throw new Error("One or more selected entries do not belong to this size template");
    }

    const existingSizes = await tx.productSize.findMany({
      where: { businessId, productId },
      select: { id: true, normalizedLabel: true, isActive: true },
    });
    const existingByLabel = new Map(existingSizes.map((size) => [size.normalizedLabel, size]));
    const created: ApplyProductSizeTemplateResult["created"] = [];
    const skipped: ApplyProductSizeTemplateResult["skipped"] = [];

    for (const entry of entries) {
      const existing = existingByLabel.get(entry.normalizedLabel);
      if (existing) {
        skipped.push({
          templateEntryId: entry.id,
          label: entry.label,
          existingSizeId: existing.id,
          reason: existing.isActive ? "already_configured" : "inactive_size",
        });
        continue;
      }

      const size = await tx.productSize.create({
        data: {
          businessId,
          productId,
          label: entry.label,
          normalizedLabel: entry.normalizedLabel,
          sortOrder: entry.sortOrder,
        },
      });
      created.push(size);
      existingByLabel.set(entry.normalizedLabel, { id: size.id, normalizedLabel: entry.normalizedLabel, isActive: true });
    }

    return { created, skipped };
  });
}

export async function createProductSize(
  businessId: string,
  productId: string,
  input: { label: string; sortOrder?: number },
) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
    if (!product) throw new Error("Product not found for this business");
    const { label, normalizedLabel } = normalizeProductSizeLabel(input.label);
    return tx.productSize.create({
      data: { businessId, productId, label, normalizedLabel, ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}) },
    });
  });
}

export async function updateProductSize(
  businessId: string,
  productId: string,
  sizeId: string,
  input: { label?: string; sortOrder?: number; isActive?: boolean },
) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
    if (!product) return null;
    await tx.$queryRaw`SELECT "id" FROM "ProductSize" WHERE "id" = ${sizeId} AND "businessId" = ${businessId} AND "productId" = ${productId} FOR UPDATE`;
    const size = await tx.productSize.findFirst({ where: { id: sizeId, businessId, productId } });
    if (!size) return null;

    const data: { label?: string; normalizedLabel?: string; sortOrder?: number; isActive?: boolean } = {};
    if (input.label !== undefined) {
      const normalized = normalizeProductSizeLabel(input.label);
      if (normalized.label !== size.label) {
        const used = await tx.orderItemSize.findFirst({ where: { businessId, productId, productSizeId: sizeId }, select: { id: true } });
        if (used) throw new Error("A size used by an order cannot be renamed");
        data.label = normalized.label;
        data.normalizedLabel = normalized.normalizedLabel;
      }
    }
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;
    if (input.isActive !== undefined) data.isActive = input.isActive;
    if (Object.keys(data).length === 0) return size;
    return tx.productSize.update({ where: { id: sizeId }, data });
  });
}

export async function deleteProductSize(businessId: string, productId: string, sizeId: string) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
    if (!product) return false;
    await tx.$queryRaw`SELECT "id" FROM "ProductSize" WHERE "id" = ${sizeId} AND "businessId" = ${businessId} AND "productId" = ${productId} FOR UPDATE`;
    const size = await tx.productSize.findFirst({ where: { id: sizeId, businessId, productId }, select: { id: true } });
    if (!size) return false;
    const used = await tx.orderItemSize.findFirst({ where: { businessId, productId, productSizeId: sizeId }, select: { id: true } });
    if (used) throw new Error("A size used by an order cannot be deleted; deactivate it instead");
    await tx.productSizeMaterialRequirement.deleteMany({ where: { businessId, productSizeId: sizeId } });
    await tx.productSize.delete({ where: { id: sizeId } });
    return true;
  });
}

export interface CreateSizeRequirementInput {
  materialId: string;
  quantityPerUnit: Prisma.Decimal;
}

const sizeRequirementInclude = { material: { include: { unit: true } } } as const;

async function requireProductSize(tx: Prisma.TransactionClient, businessId: string, productId: string, sizeId: string) {
  const product = await tx.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
  if (!product) throw new Error("Product not found for this business");
  const size = await tx.productSize.findFirst({ where: { id: sizeId, productId, businessId }, select: { id: true } });
  if (!size) throw new Error("Product size not found for this business");
}

export async function listProductSizeMaterialRequirements(businessId: string, productId: string, sizeId: string) {
  const product = await prisma.product.findFirst({ where: { id: productId, businessId }, select: { id: true } });
  if (!product) return null;
  const size = await prisma.productSize.findFirst({ where: { id: sizeId, productId, businessId }, select: { id: true } });
  if (!size) return null;
  return prisma.productSizeMaterialRequirement.findMany({
    where: { businessId, productSizeId: sizeId },
    include: sizeRequirementInclude,
    orderBy: { createdAt: "asc" },
  });
}

export async function addProductSizeMaterialRequirements(
  businessId: string,
  productId: string,
  sizeId: string,
  requirements: CreateSizeRequirementInput[],
) {
  return prisma.$transaction(async (tx) => {
    await requireProductSize(tx, businessId, productId, sizeId);
    const materialIds = requirements.map((row) => row.materialId);
    if (new Set(materialIds).size !== materialIds.length) throw new Error("A material can only appear once in a size requirement request");
    const materials = materialIds.length ? await tx.material.findMany({
      where: { businessId, id: { in: materialIds }, isActive: true }, select: { id: true },
    }) : [];
    if (materials.length !== materialIds.length) throw new Error("Active material not found for this business");
    const created = [];
    for (const row of requirements) {
      created.push(await tx.productSizeMaterialRequirement.create({
        data: { businessId, productSizeId: sizeId, materialId: row.materialId, quantityPerUnit: row.quantityPerUnit },
        include: sizeRequirementInclude,
      }));
    }
    return created;
  });
}

export async function updateProductSizeMaterialRequirement(
  businessId: string, productId: string, sizeId: string, requirementId: string, quantityPerUnit: Prisma.Decimal,
) {
  return prisma.$transaction(async (tx) => {
    await requireProductSize(tx, businessId, productId, sizeId);
    const requirement = await tx.productSizeMaterialRequirement.findFirst({
      where: { id: requirementId, businessId, productSizeId: sizeId }, select: { id: true },
    });
    if (!requirement) return null;
    return tx.productSizeMaterialRequirement.update({ where: { id: requirement.id }, data: { quantityPerUnit }, include: sizeRequirementInclude });
  });
}

export async function removeProductSizeMaterialRequirement(
  businessId: string, productId: string, sizeId: string, requirementId: string,
) {
  return prisma.$transaction(async (tx) => {
    await requireProductSize(tx, businessId, productId, sizeId);
    const removed = await tx.productSizeMaterialRequirement.deleteMany({
      where: { id: requirementId, businessId, productSizeId: sizeId },
    });
    return removed.count === 1;
  });
}
