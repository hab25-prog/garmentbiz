import type { Request, Response } from "express";
import { Prisma } from "../../../generated/prisma/client.js";
import { assertRequestedBusiness } from "../../middleware/auth.middleware.js";
import { redactFinancialFields } from "../../authorization/financial-fields.js";
import { roleHasPermission } from "../../authorization/permissions.js";
import {
  createProduct,
  createProductMaterialRequirement,
  addProductSizeMaterialRequirements,
  createProductSize,
  applyProductSizeTemplate,
  deleteProductSize,
  listProductSizeTemplates,
  listProductSizes,
  listProductSizeMaterialRequirements,
  getProductMaterialRequirements,
  getProducts,
  parseBomQuantity,
  removeProductMaterialRequirement,
  updateProductMaterialRequirement,
  updateProductSize,
  updateProductSizeMaterialRequirement,
  removeProductSizeMaterialRequirement,
} from "./products.service.js";

function bomBusiness(req: Request, res: Response): string | undefined {
  return assertRequestedBusiness(req, res, req.body?.businessId ?? req.query.businessId);
}

function bomError(res: Response, error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return res.status(409).json({ success: false, message: "This material is already included in the product requirements" });
  }
  const message = error instanceof Error ? error.message : "Failed to save product material requirement";
  if (message === "Product not found for this business" || message === "Active material not found for this business") {
    return res.status(404).json({ success: false, message });
  }
  if (message.startsWith("Required quantity")) {
    return res.status(400).json({ success: false, message });
  }
  console.error("Product material requirements error:", error);
  return res.status(500).json({ success: false, message: "Failed to save product material requirement" });
}

function routeId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function authenticatedBusiness(req: Request, res: Response): string | undefined {
  const businessId = req.businessPrincipal?.businessId;
  if (!businessId) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return undefined;
  }
  return businessId;
}

function sizeError(res: Response, error: unknown, operation: "size" | "requirement") {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      return res.status(409).json({ success: false, message: operation === "size"
        ? "This size label already exists for the product"
        : "This material is already included in the size requirements" });
    }
    if (error.code === "P2003" || error.code === "P2014") {
      return res.status(409).json({ success: false, message: "This record is in use and cannot be removed" });
    }
  }
  const message = error instanceof Error ? error.message : "Failed to process product size";
  if (message.includes("not found for this business")) return res.status(404).json({ success: false, message });
  if (message.includes("cannot be renamed") || message.includes("cannot be deleted")) return res.status(409).json({ success: false, message });
  if (message.startsWith("Size label") || message.startsWith("Required quantity") || message.startsWith("A material can only") || message.startsWith("Each requirement")) {
    return res.status(400).json({ success: false, message });
  }
  if (message.startsWith("Required quantity must be greater")) return res.status(400).json({ success: false, message });
  if (message === "Active material not found for this business") return res.status(404).json({ success: false, message });
  console.error("Product size API error:", error);
  return res.status(500).json({ success: false, message: "Failed to process product size" });
}

function templateError(res: Response, error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return res.status(409).json({ success: false, message: "One or more selected sizes were added concurrently; refresh the product sizes and retry" });
  }
  const message = error instanceof Error ? error.message : "Failed to process size template";
  if (message === "Product not found for this business" || message === "Size template not found") {
    return res.status(404).json({ success: false, message });
  }
  if (message.includes("template size") || message.includes("template entry") || message.includes("belong to this size template")) {
    return res.status(400).json({ success: false, message });
  }
  console.error("Product size template API error:", error);
  return res.status(500).json({ success: false, message: "Failed to process size template" });
}

function validSortOrder(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 2_147_483_647;
}

export async function listProductSizesController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId)) return res.status(400).json({ success: false, message: "Invalid product ID" });
    const sizes = await listProductSizes(businessId, req.params.productId);
    if (!sizes) return res.status(404).json({ success: false, message: "Product not found" });
    return res.status(200).json({ success: true, data: sizes });
  } catch (error) { return sizeError(res, error, "size"); }
}

export async function listProductSizeTemplatesController(_req: Request, res: Response) {
  try {
    const templates = await listProductSizeTemplates();
    return res.status(200).json({ success: true, data: templates });
  } catch (error) {
    console.error("List product size templates error:", error);
    return res.status(500).json({ success: false, message: "Failed to retrieve size templates" });
  }
}

export async function applyProductSizeTemplateController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId)) {
      return res.status(400).json({ success: false, message: "A valid product and size template are required" });
    }
    const body = req.body ?? {};
    if (Object.keys(body).some((key) => key !== "templateId" && key !== "entryIds")) {
      return res.status(400).json({ success: false, message: "Unexpected size template application field" });
    }
    if (!routeId(body.templateId)) return res.status(400).json({ success: false, message: "A valid product and size template are required" });
    if (!Array.isArray(body.entryIds) || body.entryIds.length < 1 || body.entryIds.length > 100 || body.entryIds.some((id: unknown) => !routeId(id))) {
      return res.status(400).json({ success: false, message: "Select between 1 and 100 valid template entry IDs" });
    }
    const entryIds = body.entryIds.map((id: string) => id.trim());
    if (new Set(entryIds).size !== entryIds.length) {
      return res.status(400).json({ success: false, message: "Duplicate template entry IDs are not allowed" });
    }

    const result = await applyProductSizeTemplate(businessId, req.params.productId, body.templateId.trim(), entryIds);
    return res.status(201).json({ success: true, message: "Product sizes created from template", data: result });
  } catch (error) {
    return templateError(res, error);
  }
}

export async function createProductSizeController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId)) return res.status(400).json({ success: false, message: "Invalid product ID" });
    const { label, sortOrder } = req.body ?? {};
    if (typeof label !== "string") return res.status(400).json({ success: false, message: "Size label is required" });
    if (sortOrder !== undefined && !validSortOrder(sortOrder)) return res.status(400).json({ success: false, message: "Sort order must be a non-negative whole number" });
    const size = await createProductSize(businessId, req.params.productId, { label, ...(sortOrder !== undefined ? { sortOrder } : {}) });
    return res.status(201).json({ success: true, message: "Product size created", data: size });
  } catch (error) { return sizeError(res, error, "size"); }
}

export async function updateProductSizeController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.sizeId)) return res.status(400).json({ success: false, message: "Invalid product size" });
    const body = req.body ?? {};
    const allowed = new Set(["label", "sortOrder", "isActive"]);
    if (Object.keys(body).some((key) => !allowed.has(key))) return res.status(400).json({ success: false, message: "Unexpected product size field" });
    if (body.label !== undefined && typeof body.label !== "string") return res.status(400).json({ success: false, message: "Size label must be a string" });
    if (body.sortOrder !== undefined && !validSortOrder(body.sortOrder)) return res.status(400).json({ success: false, message: "Sort order must be a non-negative whole number" });
    if (body.isActive !== undefined && typeof body.isActive !== "boolean") return res.status(400).json({ success: false, message: "isActive must be a boolean" });
    if (body.label === undefined && body.sortOrder === undefined && body.isActive === undefined) return res.status(400).json({ success: false, message: "At least one size field must be supplied" });
    const size = await updateProductSize(businessId, req.params.productId, req.params.sizeId, body);
    if (!size) return res.status(404).json({ success: false, message: "Product size not found for this business" });
    return res.status(200).json({ success: true, message: "Product size updated", data: size });
  } catch (error) { return sizeError(res, error, "size"); }
}

export async function deleteProductSizeController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.sizeId)) return res.status(400).json({ success: false, message: "Invalid product size" });
    const deleted = await deleteProductSize(businessId, req.params.productId, req.params.sizeId);
    if (!deleted) return res.status(404).json({ success: false, message: "Product size not found for this business" });
    return res.status(200).json({ success: true, message: "Product size deleted", data: { deleted: true } });
  } catch (error) { return sizeError(res, error, "size"); }
}

export async function listProductSizeRequirementsController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.sizeId)) return res.status(400).json({ success: false, message: "Invalid product size" });
    const requirements = await listProductSizeMaterialRequirements(businessId, req.params.productId, req.params.sizeId);
    if (!requirements) return res.status(404).json({ success: false, message: "Product size not found for this business" });
    return res.status(200).json({ success: true, data: requirements });
  } catch (error) { return sizeError(res, error, "requirement"); }
}

export async function addProductSizeRequirementsController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.sizeId)) return res.status(400).json({ success: false, message: "Invalid product size" });
    const raw = req.body?.requirements;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) return res.status(400).json({ success: false, message: "requirements must contain between 1 and 100 entries" });
    const requirements = raw.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Each requirement must include a materialId and quantityPerUnit");
      const value = entry as Record<string, unknown>;
      if (!routeId(value.materialId)) throw new Error("Each requirement must include a valid materialId");
      return { materialId: value.materialId.trim(), quantityPerUnit: parseBomQuantity(value.quantityPerUnit) };
    });
    const created = await addProductSizeMaterialRequirements(businessId, req.params.productId, req.params.sizeId, requirements);
    return res.status(201).json({ success: true, message: "Size material requirements added", data: created });
  } catch (error) { return sizeError(res, error, "requirement"); }
}

export async function updateProductSizeRequirementController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.sizeId) || !routeId(req.params.requirementId)) return res.status(400).json({ success: false, message: "Invalid size material requirement" });
    const requirement = await updateProductSizeMaterialRequirement(businessId, req.params.productId, req.params.sizeId, req.params.requirementId, parseBomQuantity(req.body?.quantityPerUnit));
    if (!requirement) return res.status(404).json({ success: false, message: "Size material requirement not found for this business" });
    return res.status(200).json({ success: true, message: "Size material requirement updated", data: requirement });
  } catch (error) { return sizeError(res, error, "requirement"); }
}

export async function removeProductSizeRequirementController(req: Request, res: Response) {
  try {
    const businessId = authenticatedBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.sizeId) || !routeId(req.params.requirementId)) return res.status(400).json({ success: false, message: "Invalid size material requirement" });
    const removed = await removeProductSizeMaterialRequirement(businessId, req.params.productId, req.params.sizeId, req.params.requirementId);
    if (!removed) return res.status(404).json({ success: false, message: "Size material requirement not found for this business" });
    return res.status(200).json({ success: true, message: "Size material requirement removed", data: { removed: true } });
  } catch (error) { return sizeError(res, error, "requirement"); }
}

export async function getProductMaterialRequirementsController(req: Request, res: Response) {
  try {
    const businessId = bomBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId)) return res.status(400).json({ success: false, message: "Invalid product ID" });
    const requirements = await getProductMaterialRequirements(businessId, req.params.productId);
    if (!requirements) return res.status(404).json({ success: false, message: "Product not found" });
    return res.status(200).json({ success: true, data: requirements });
  } catch (error) {
    return bomError(res, error);
  }
}

export async function createProductMaterialRequirementController(req: Request, res: Response) {
  try {
    const businessId = bomBusiness(req, res);
    if (!businessId) return;
    const { materialId, quantityPerUnit } = req.body ?? {};
    if (!routeId(req.params.productId) || !routeId(materialId)) {
      return res.status(400).json({ success: false, message: "A valid product and material are required" });
    }
    const requirement = await createProductMaterialRequirement(
      businessId,
      req.params.productId,
      materialId,
      parseBomQuantity(quantityPerUnit),
    );
    return res.status(201).json({ success: true, message: "Material requirement added", data: requirement });
  } catch (error) {
    return bomError(res, error);
  }
}

export async function updateProductMaterialRequirementController(req: Request, res: Response) {
  try {
    const businessId = bomBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.requirementId)) {
      return res.status(400).json({ success: false, message: "Invalid product material requirement" });
    }
    const requirement = await updateProductMaterialRequirement(
      businessId,
      req.params.productId,
      req.params.requirementId,
      parseBomQuantity(req.body?.quantityPerUnit),
    );
    if (!requirement) return res.status(404).json({ success: false, message: "Product material requirement not found" });
    return res.status(200).json({ success: true, message: "Material requirement updated", data: requirement });
  } catch (error) {
    return bomError(res, error);
  }
}

export async function removeProductMaterialRequirementController(req: Request, res: Response) {
  try {
    const businessId = bomBusiness(req, res);
    if (!businessId) return;
    if (!routeId(req.params.productId) || !routeId(req.params.requirementId)) {
      return res.status(400).json({ success: false, message: "Invalid product material requirement" });
    }
    const removed = await removeProductMaterialRequirement(businessId, req.params.productId, req.params.requirementId);
    if (!removed) return res.status(404).json({ success: false, message: "Product material requirement not found" });
    return res.status(200).json({ success: true, message: "Material requirement removed", data: { removed: true } });
  } catch (error) {
    return bomError(res, error);
  }
}

const optionalStringFields = ["description", "category"] as const;
const MAX_BASE_PRICE = new Prisma.Decimal("9999999999.99");

export async function createProductController(req: Request, res: Response) {
  try {
    const { name, description, category, basePrice } = req.body ?? {};
    const businessId = assertRequestedBusiness(req, res, req.body?.businessId);
    if (!businessId) return;
    if (Object.hasOwn(req.body ?? {}, "sku")) {
      return res.status(400).json({ success: false, message: "Product code is generated automatically" });
    }

    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: "Product name is required",
      });
    }

    const optionalFields = { description, category };
    for (const field of optionalStringFields) {
      const value = optionalFields[field];
      if (value !== undefined && value !== null && typeof value !== "string") {
        return res.status(400).json({
          success: false,
          message: `${field} must be a string`,
        });
      }
    }

    let decimalBasePrice: Prisma.Decimal | undefined;
    if (basePrice !== undefined && basePrice !== null && basePrice !== "") {
      if (
        (typeof basePrice !== "string" && typeof basePrice !== "number") ||
        (typeof basePrice === "string" && !/^\d+(\.\d{1,2})?$/.test(basePrice.trim())) ||
        (typeof basePrice === "number" && !Number.isFinite(basePrice))
      ) {
        return res.status(400).json({
          success: false,
          message: "basePrice must be a non-negative decimal with at most two decimal places",
        });
      }

      try {
        decimalBasePrice = new Prisma.Decimal(basePrice);
      } catch {
        return res.status(400).json({
          success: false,
          message: "basePrice must be a valid decimal",
        });
      }

      if (
        !decimalBasePrice.isFinite() ||
        decimalBasePrice.isNegative() ||
        decimalBasePrice.greaterThan(MAX_BASE_PRICE)
      ) {
        return res.status(400).json({
          success: false,
          message: "basePrice must be between 0 and 9999999999.99",
        });
      }
    }

    const product = await createProduct({
      businessId,
      name: name.trim(),
      ...(typeof description === "string" && description.trim()
        ? { description: description.trim() }
        : {}),
      ...(typeof category === "string" && category.trim()
        ? { category: category.trim() }
        : {}),
      ...(decimalBasePrice !== undefined ? { basePrice: decimalBasePrice } : {}),
    });

    return res.status(201).json({
      success: true,
      message: "Product created successfully",
      data: roleHasPermission(req.businessPrincipal?.role, "dashboard.financial.read") ? product : redactFinancialFields(product),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Business not found") {
      return res.status(404).json({ success: false, message: error.message });
    }

    if (
      error instanceof Error &&
      error.message === "Product code already exists for this business"
    ) {
      return res.status(409).json({ success: false, message: error.message });
    }

    console.error("Create product error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to create product",
    });
  }
}

export async function getProductsController(req: Request, res: Response) {
  try {
    const businessId = assertRequestedBusiness(req, res, req.query.businessId);
    if (!businessId) return;

    const products = await getProducts(businessId);
    return res.status(200).json({ success: true, data: roleHasPermission(req.businessPrincipal?.role, "dashboard.financial.read") ? products : redactFinancialFields(products) });
  } catch (error) {
    console.error("Get products error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to retrieve products",
    });
  }
}
