import type { Request, Response } from "express";
import { roleHasPermission } from "../../authorization/permissions.js";
import { restrictNestedEmployeeDetails, redactFinancialFields } from "../../authorization/financial-fields.js";
import { Prisma } from "../../../generated/prisma/client.js";
import { assertRequestedBusiness } from "../../middleware/auth.middleware.js";
import {
  createOrder,
  getOrders,
  getOrderById,
  updateOrderStatus,
} from "./orders.service.js";
import {
  createOrderMaterialEstimate,
  getOrderMaterialEstimate,
  getOrderMaterialEstimates,
} from "./order-material-estimates.service.js";
import { createOrderPricingCalculation, getOrderPricing } from "./order-pricing.service.js";
import { normalizeCalendarDateInput } from "../../shared/ethiopian-calendar.js";

function normalizeOrderDate(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim(); // Existing clients may send an ISO timestamp.
  try { return `${normalizeCalendarDateInput(value)}T00:00:00.000Z`; }
  catch { return undefined; }
}

function orderEstimateBusiness(req: Request, res: Response) {
  return assertRequestedBusiness(req, res, req.body?.businessId ?? req.query.businessId);
}

function estimateError(res: Response, error: unknown) {
  const message = error instanceof Error ? error.message : "Failed to process order material estimate";
  if (message.includes("outside this business") || message.includes("invalid for this business")) {
    return res.status(409).json({ success: false, message: "Order material configuration is inconsistent. Review the product and material setup." });
  }
  if (message.includes("changed during estimation")) {
    return res.status(409).json({ success: false, message: "Order or material requirements changed during estimation. Please try again." });
  }
  console.error("Order material estimate error:", error);
  return res.status(500).json({ success: false, message: "Failed to process order material estimate" });
}

function validPathId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

const measurementFields = new Set([
  "chest", "waist", "hip", "shoulder", "sleeveLength", "garmentLength",
  "neck", "inseam", "thigh", "wrist",
]);

function validateOrderItemSizing(item: Record<string, unknown>): string | null {
  if (item.sizingMethod !== "STANDARD" && item.sizingMethod !== "CUSTOM") {
    return "Each order item must use STANDARD or CUSTOM sizing";
  }
  if (item.quantity !== undefined && (!Number.isSafeInteger(item.quantity) || (item.quantity as number) <= 0)) {
    return "Item quantity must be a positive whole number";
  }
  if (item.sizingMethod === "STANDARD") {
    if (!Array.isArray(item.sizes) || item.sizes.length === 0 || item.garments !== undefined) {
      return "STANDARD sizing requires sizes and cannot include custom garments";
    }
    for (const size of item.sizes) {
      if (!size || typeof size !== "object" || Array.isArray(size)) return "Each selected size must be an object";
      const selectedSize = size as Record<string, unknown>;
      if (typeof selectedSize.productSizeId !== "string" || !selectedSize.productSizeId.trim()) return "Every selected size must have a product size ID";
      if (!Number.isSafeInteger(selectedSize.quantity) || (selectedSize.quantity as number) <= 0) return "Size quantities must be positive whole numbers";
      if (Object.keys(selectedSize).some((key) => key !== "productSizeId" && key !== "quantity")) return "Unexpected selected size field";
    }
    return null;
  }

  if (!Array.isArray(item.garments) || item.garments.length === 0 || item.sizes !== undefined) {
    return "CUSTOM sizing requires garment measurements and cannot include standard sizes";
  }
  for (const garment of item.garments) {
    if (!garment || typeof garment !== "object" || Array.isArray(garment)) return "Each garment must be an object";
    const entry = garment as Record<string, unknown>;
    if (entry.measurementUnit !== "METER" && entry.measurementUnit !== "CENTIMETER") return "Each garment must select METER or CENTIMETER as its measurement unit";
    if (!entry.measurements || typeof entry.measurements !== "object" || Array.isArray(entry.measurements)) return "Each garment must include at least one measurement";
    const measurements = entry.measurements as Record<string, unknown>;
    if (Object.keys(measurements).some((key) => !measurementFields.has(key))) return "Unsupported garment measurement field";
    if (Object.keys(entry).some((key) => key !== "measurementUnit" && key !== "measurements")) return "Unexpected garment field";
    for (const value of Object.values(measurements)) {
      if (value !== null && typeof value !== "string") return "Measurements must be decimal strings";
    }
  }
  return null;
}

function safeOrderData(req: Request, data: unknown) {
  const safeFinancials = roleHasPermission(req.businessPrincipal?.role, "dashboard.financial.read")
    ? data
    : redactFinancialFields(data);
  return req.businessPrincipal?.role === "OWNER" || req.businessPrincipal?.role === "ADMIN"
    ? safeFinancials
    : restrictNestedEmployeeDetails(safeFinancials);
}

function pricingError(res: Response, error: unknown) {
  const message = error instanceof Error ? error.message : "Failed to process order pricing";
  if (message === "A material estimate is required before pricing can be calculated" ||
      message.startsWith("The latest material estimate is incomplete")) {
    return res.status(409).json({ success: false, message });
  }
  if (message.startsWith("Markup must") || message === "Order quantity must be greater than zero" || message.startsWith("Pricing result exceeds")) {
    return res.status(400).json({ success: false, message });
  }
  console.error("Order pricing error:", error);
  return res.status(500).json({ success: false, message: "Failed to process order pricing" });
}

export async function getOrderPricingController(req: Request, res: Response) {
  try {
    const businessId = assertRequestedBusiness(req, res, undefined);
    if (!businessId) return;
    if (!validPathId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    const pricing = await getOrderPricing(businessId, req.params.id);
    if (!pricing) return res.status(404).json({ success: false, message: "Order not found" });
    return res.status(200).json({ success: true, data: pricing });
  } catch (error) {
    return pricingError(res, error);
  }
}

export async function createOrderPricingController(req: Request, res: Response) {
  try {
    const businessId = assertRequestedBusiness(req, res, undefined);
    if (!businessId) return;
    if (!roleHasPermission(req.businessPrincipal?.role, "orders.pricing.manage")) {
      return res.status(403).json({ success: false, message: "Only the business owner can calculate or change order pricing" });
    }
    if (!validPathId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    if (req.body?.markupPercent !== undefined && typeof req.body.markupPercent !== "string") {
      return res.status(400).json({ success: false, message: "Markup must be supplied as a decimal percentage string" });
    }
    const calculation = await createOrderPricingCalculation(
      businessId,
      req.params.id,
      req.body?.markupPercent,
    );
    if (!calculation) return res.status(404).json({ success: false, message: "Order not found" });
    return res.status(201).json({ success: true, message: "Minimum selling price calculated", data: calculation });
  } catch (error) {
    return pricingError(res, error);
  }
}

export async function getOrderMaterialEstimatesController(req: Request, res: Response) {
  try {
    const businessId = orderEstimateBusiness(req, res);
    if (!businessId) return;
    if (!validPathId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    const estimates = await getOrderMaterialEstimates(businessId, req.params.id);
    if (!estimates) return res.status(404).json({ success: false, message: "Order not found" });
    return res.status(200).json({ success: true, data: estimates });
  } catch (error) {
    return estimateError(res, error);
  }
}

export async function getOrderMaterialEstimateController(req: Request, res: Response) {
  try {
    const businessId = orderEstimateBusiness(req, res);
    if (!businessId) return;
    if (!validPathId(req.params.id) || !validPathId(req.params.estimateId)) {
      return res.status(400).json({ success: false, message: "Invalid order estimate" });
    }
    const estimate = await getOrderMaterialEstimate(businessId, req.params.id, req.params.estimateId);
    if (!estimate) return res.status(404).json({ success: false, message: "Order estimate not found" });
    return res.status(200).json({ success: true, data: estimate });
  } catch (error) {
    return estimateError(res, error);
  }
}

export async function createOrderMaterialEstimateController(req: Request, res: Response) {
  try {
    const businessId = orderEstimateBusiness(req, res);
    if (!businessId) return;
    if (!validPathId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid order ID" });
    const estimate = await createOrderMaterialEstimate(businessId, req.params.id);
    if (!estimate) return res.status(404).json({ success: false, message: "Order not found" });
    return res.status(201).json({
      success: true,
      message: "Order material estimate saved",
      data: estimate,
    });
  } catch (error) {
    return estimateError(res, error);
  }
}

export async function createOrderController(req: Request, res: Response) {
  try {
    const { customerId, orderDate, dueDate, notes, items } = req.body ?? {};

    const businessId = assertRequestedBusiness(req, res, req.body?.businessId);

    if (!businessId) return;

    if (typeof customerId !== "string" || !customerId.trim()) {
      return res.status(400).json({
        success: false,
        message: "Customer is required",
      });
    }

    const normalizedOrderDate = orderDate === undefined ? undefined : normalizeOrderDate(orderDate);
    if (orderDate !== undefined && !normalizedOrderDate) {
      return res.status(400).json({
        success: false,
        message: "Order date must be a valid ISO timestamp, Gregorian YYYY-MM-DD, or tagged calendar date",
      });
    }

    const normalizedDueDate = dueDate === undefined ? undefined : normalizeOrderDate(dueDate);
    if (dueDate !== undefined && !normalizedDueDate) {
      return res.status(400).json({
        success: false,
        message: "Due date must be a valid ISO timestamp, Gregorian YYYY-MM-DD, or tagged calendar date",
      });
    }

    if (notes !== undefined && typeof notes !== "string") {
      return res.status(400).json({
        success: false,
        message: "Notes must be a string",
      });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: "An order must contain at least one item",
      });
    }

    for (const item of items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return res.status(400).json({
          success: false,
          message: "Each order item must be an object",
        });
      }

      if (typeof item.productId !== "string" || !item.productId.trim()) {
        return res.status(400).json({
          success: false,
          message: "Every order item must have a product",
        });
      }

      const sizingError = validateOrderItemSizing(item as Record<string, unknown>);
      if (sizingError) return res.status(400).json({ success: false, message: sizingError });

      if (
        item.unitPrice !== undefined &&
        typeof item.unitPrice !== "string" &&
        typeof item.unitPrice !== "number"
      ) {
        return res.status(400).json({
          success: false,
          message: "Unit price must be a number",
        });
      }

      if (
        item.description !== undefined &&
        typeof item.description !== "string"
      ) {
        return res.status(400).json({
          success: false,
          message: "Item description must be a string",
        });
      }
    }

    const order = await createOrder({
      businessId,
      customerId: customerId.trim(),
      ...(normalizedOrderDate !== undefined ? { orderDate: normalizedOrderDate } : {}),
      ...(normalizedDueDate !== undefined ? { dueDate: normalizedDueDate } : {}),
      ...(notes !== undefined ? { notes: notes.trim() } : {}),
      allowCustomUnitPrice: req.businessPrincipal?.role !== "MANAGER",
      items: items.map((item) => ({
        productId: item.productId.trim(),
        ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
        sizingMethod: item.sizingMethod,
        ...(Array.isArray(item.sizes) ? {
          sizes: item.sizes.map((size: { productSizeId: string; quantity: number }) => ({
            productSizeId: size.productSizeId.trim(), quantity: size.quantity,
          })),
        } : {}),
        ...(Array.isArray(item.garments) ? {
          garments: item.garments.map((garment: { measurementUnit: "METER" | "CENTIMETER"; measurements: Record<string, string | null> }) => ({
            measurementUnit: garment.measurementUnit,
            measurements: Object.fromEntries(Object.entries(garment.measurements).map(([key, value]) => [key, typeof value === "string" ? value.trim() : value])),
          })),
        } : {}),
        ...(item.unitPrice !== undefined ? { unitPrice: item.unitPrice } : {}),
        ...(item.description !== undefined
          ? { description: item.description.trim() }
          : {}),
      })),
    });

    return res.status(201).json({
      success: true,
      message: "Order created successfully",
      data: safeOrderData(req, order),
    });
  } catch (error) {
    console.error("Create order error:", error);

    if (error instanceof Error && error.message === "Managers cannot change order pricing") {
      return res.status(403).json({ success: false, message: error.message });
    }

    const clientErrors = [
      "An order must contain at least one item",
      "An order cannot contain more than 100 items",
      "Customer is required",
      "Invalid order date",
      "Invalid due date",
      "Due date cannot be before the order date",
      "Every order item must have a product",
      "A product can only appear once in an order",
      "Item quantities must be positive whole numbers",
      "Unit prices must be valid non-negative amounts with up to 2 decimal places",
      "Customer not found or inactive",
      "One or more products were not found or are inactive",
      "Product not found",
      "Each order item must use STANDARD or CUSTOM sizing",
      "Item quantity must be a positive whole number",
      "STANDARD sizing requires sizes and cannot include custom garments",
      "CUSTOM sizing requires garment measurements and cannot include standard sizes",
      "Each selected size must be an object",
      "Every selected size must have a product size ID",
      "Size quantities must be positive whole numbers",
      "Unexpected selected size field",
      "Each garment must be an object",
      "Each garment must select METER or CENTIMETER as its measurement unit",
      "Each garment must include at least one measurement",
      "Unsupported garment measurement field",
      "Unexpected garment field",
      "Measurements must be decimal strings",
      "A size cannot be selected more than once per order item",
      "Total item quantity exceeds the supported limit",
      "Item quantity must equal the sum of its size quantities",
      "Item quantity must equal the number of garment measurement records",
      "Measurements must be positive decimal strings with at most 2 decimal places",
      "Measurements must be valid decimal values",
      "Measurements must be greater than zero",
      "Measurements cannot exceed 3 meters or 300 centimeters",
      "One or more selected sizes are inactive or do not belong to this product and business",
    ];

    if (error instanceof Error && clientErrors.includes(error.message)) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    if (
      error instanceof Error &&
      error.message.startsWith("A unit price is required")
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to create order",
    });
  }
}

export async function getOrdersController(req: Request, res: Response) {
  try {
    const businessId = assertRequestedBusiness(req, res, req.query.businessId);

    if (!businessId) return;

    const orders = await getOrders(businessId);

    return res.status(200).json({
      success: true,
      data: safeOrderData(req, orders),
    });
  } catch (error) {
    console.error("Get orders error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve orders",
    });
  }
}

export async function getOrderByIdController(req: Request, res: Response) {
  try {
    const businessId = assertRequestedBusiness(req, res, undefined);
    if (!businessId) return;

    const orderId = req.params.id;
    if (typeof orderId !== "string") {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const order = await getOrderById(businessId, orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    return res.status(200).json({
      success: true,
      data: safeOrderData(req, order),
    });
  } catch (error) {
    console.error("Get order error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve order",
    });
  }
}

export async function updateOrderStatusController(req: Request, res: Response) {
  try {
    const businessId = assertRequestedBusiness(req, res, undefined);
    if (!businessId) return;

    const orderId = req.params.id;
    if (typeof orderId !== "string") {
      return res.status(400).json({
        success: false,
        message: "Invalid order ID",
      });
    }

    const { status } = req.body ?? {};

    if (typeof status !== "string" || !status.trim()) {
      return res.status(400).json({
        success: false,
        message: "A valid order status is required",
      });
    }

    const order = await updateOrderStatus(businessId, orderId, status.trim());

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Order status updated successfully",
      data: safeOrderData(req, order),
    });
  } catch (error) {
    console.error("Update order status error:", error);

    if (error instanceof Error && error.message === "Order not found") {
      return res.status(404).json({
        success: false,
        message: error.message,
      });
    }

    if (
      error instanceof Error &&
      (error.message === "Invalid order status" ||
        error.message.startsWith("Cannot change order status") ||
        error.message.startsWith("At least one active production batch") ||
        error.message.startsWith("An order cannot be completed") ||
        error.message.startsWith("Production batch ") ||
        error.message.includes("remaining to produce"))
    ) {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    if (
      error instanceof Error &&
      error.message.includes("changed concurrently")
    ) {
      return res.status(409).json({
        success: false,
        message: error.message,
      });
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return res.status(409).json({ success: false, message: "Order or production changed concurrently. Please reload and try again." });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to update order status",
    });
  }
}
