import type { Request, Response } from "express";
import { Prisma } from "../../../generated/prisma/client.js";
import { assertRequestedBusiness } from "../../middleware/auth.middleware.js";
import { restrictNestedEmployeeDetails, redactFinancialFields } from "../../authorization/financial-fields.js";
import { roleHasPermission } from "../../authorization/permissions.js";
import * as service from "./production.service.js";
const bad = [
  "Planned quantity must be a positive whole number",
  "Order not found for this business",
  "Order must be confirmed before production",
  "A valid order item is required",
  "Planned quantity exceeds remaining ordered quantity",
  "An IN_PRODUCTION order must retain at least one active production batch",
  "Employee not found for this business",
  "Start date must be a valid date",
  "Invalid production status",
  "Completed quantity can only be updated while a batch is IN_PROGRESS",
  "Status or completed quantity is required",
  "Completed quantity cannot exceed planned quantity",
  "Completed quantity must equal planned quantity before completing this batch",
  "Material usage must be reconciled before completing production",
  "Production batch not found or not active",
  "Material not found for this business",
  "Quantity must be positive with at most 3 decimal places",
  "Insufficient available stock",
  "Insufficient cost-layer stock",
  "Material usage not found",
  "Consumed quantity must be non-negative with at most 3 decimal places",
  "Wasted quantity must be non-negative with at most 3 decimal places",
  "Returned quantity must be non-negative with at most 3 decimal places",
  "Issued quantity must equal consumed, returned, and wasted quantities",
  "Returned quantity cannot be reduced",
  "Return quantity exceeds issued quantity",
  "Cumulative reconciliation cannot exceed the issued quantity",
  "Cumulative reconciliation totals cannot be reduced",
  "At least one reconciliation quantity must be positive",
  "Reconciliation quantity exceeds the remaining FIFO allocation quantity",
  "Idempotency key is required",
  "Idempotency key must contain 1 to 128 valid characters",
  "Idempotency key was already used",
  "Notes must be text",
  "Labor cost must be non-negative with at most 2 decimal places",
  "Other direct cost must be non-negative with at most 2 decimal places",
  "Markup percentage must be non-negative with at most 2 decimal places",
  "Costed quantity must be a positive whole number",
  "Standard-sized batches require size allocations",
  "Size allocation quantities must be positive whole numbers",
  "Size allocation quantities must equal the planned quantity",
  "Duplicate size allocations are not allowed",
  "A selected size does not belong to this order item and business",
  "Inactive product sizes cannot be allocated to a new batch",
  "Size allocations are only allowed for standard-sized order items",
  "A valid order item size is required",
  "Planned quantity cannot change after standard size allocations are recorded",
];
function business(req: Request, res: Response) {
  return assertRequestedBusiness(
    req,
    res,
    req.body?.businessId ?? req.query.businessId,
  );
}
function includeEmployeeDetails(req: Request) {
  return req.businessPrincipal?.role === "OWNER" || req.businessPrincipal?.role === "ADMIN";
}

export function sanitizeProductionResponse(req: Request, data: unknown) {
  const safeFinancials = roleHasPermission(req.businessPrincipal?.role, "production.materialCosts.read")
    ? data
    : redactFinancialFields(data);
  return stripIdempotencySecrets(includeEmployeeDetails(req)
    ? safeFinancials
    : restrictNestedEmployeeDetails(safeFinancials));
}
function stripIdempotencySecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripIdempotencySecrets);
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== "requestHash" && key !== "idempotencyKey" && key !== "_idempotentReplay")
    .map(([key, entry]) => [key, stripIdempotencySecrets(entry)]));
}
function error(res: Response, e: unknown, fallback: string) {
  const message = e instanceof Error ? e.message : fallback;
  if (e instanceof service.ProductionConflictError) {
    return res.status(409).json({ success: false, message });
  }
  if (e instanceof service.ProductionValidationError) {
    return res.status(400).json({ success: false, message });
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034") {
    return res.status(409).json({ success: false, message: "Order or production changed concurrently. Please reload and try again." });
  }
  const validation = bad.some((entry) => message === entry || message.startsWith(entry)) || message.startsWith("Cannot change production status");
  return res
    .status(validation ? 400 : 500)
    .json({
      success: false,
      message:
        validation
          ? message
          : fallback,
    });
}
export async function list(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    res.json({
      success: true,
      data: sanitizeProductionResponse(req, await service.getBatches(b, {
        ...(typeof req.query.orderId === "string"
          ? { orderId: req.query.orderId }
          : {}),
        ...(typeof req.query.status === "string"
          ? { status: req.query.status }
          : {}),
        ...(typeof req.query.from === "string" ? { from: req.query.from } : {}),
        ...(typeof req.query.to === "string" ? { to: req.query.to } : {}),
      }, includeEmployeeDetails(req))),
    });
  } catch (e) {
    return error(res, e, "Failed to retrieve production batches");
  }
}
export async function create(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const x = req.body ?? {};
    if (typeof x.orderId !== "string" || !Number.isInteger(x.plannedQuantity))
      return res
        .status(400)
        .json({
          success: false,
          message: "orderId and positive plannedQuantity are required",
        });
    if (x.sizeAllocations !== undefined && !Array.isArray(x.sizeAllocations)) {
      return res.status(400).json({ success: false, message: "sizeAllocations must be an array" });
    }
    const sizeAllocations = x.sizeAllocations as unknown[] | undefined;
    if (sizeAllocations?.some((allocation) =>
      !allocation || typeof allocation !== "object" || Array.isArray(allocation) ||
      Object.keys(allocation).some((key) => key !== "orderItemSizeId" && key !== "quantity") ||
      typeof (allocation as Record<string, unknown>).orderItemSizeId !== "string" ||
      typeof (allocation as Record<string, unknown>).quantity !== "number",
    )) {
      return res.status(400).json({ success: false, message: "Each size allocation requires an orderItemSizeId and whole-number quantity" });
    }
    const data = await service.createBatch(b, {
      orderId: x.orderId,
      plannedQuantity: x.plannedQuantity,
      ...(sizeAllocations ? { sizeAllocations: sizeAllocations as service.BatchSizeAllocationInput[] } : {}),
      ...(typeof x.orderItemId === "string"
        ? { orderItemId: x.orderItemId }
        : {}),
      ...(typeof x.employeeId === "string" ? { employeeId: x.employeeId } : {}),
      ...(typeof x.startDate === "string" ? { startDate: x.startDate } : {}),
      ...(typeof x.notes === "string" ? { notes: x.notes } : {}),
    }, includeEmployeeDetails(req));
    return res.status(201).json({ success: true, data: sanitizeProductionResponse(req, data) });
  } catch (e) {
    return error(res, e, "Failed to create production batch");
  }
}

export async function materialSuggestions(req: Request, res: Response) {
  try {
    const businessId = business(req, res);
    if (!businessId) return;
    const data = await service.getMaterialSuggestions(businessId, typeof req.params.id === "string" ? req.params.id : "");
    if (!data) return res.status(404).json({ success: false, message: "Production batch not found" });
    return res.json({ success: true, data });
  } catch (e) {
    return error(res, e, "Failed to retrieve material suggestions");
  }
}
export async function detail(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const x = await service.getBatch(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
      includeEmployeeDetails(req),
    );
    if (!x)
      return res
        .status(404)
        .json({ success: false, message: "Production batch not found" });
    return res.json({ success: true, data: sanitizeProductionResponse(req, x) });
  } catch (e) {
    return error(res, e, "Failed to retrieve production batch");
  }
}
export async function update(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const x = req.body ?? {};
    const data = await service.updateBatch(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
      {
        ...(typeof x.employeeId === "string" || x.employeeId === null
          ? { employeeId: x.employeeId }
          : {}),
        ...(typeof x.notes === "string" || x.notes === null
          ? { notes: x.notes }
          : {}),
        ...(typeof x.startDate === "string" || x.startDate === null
          ? { startDate: x.startDate }
          : {}),
        ...(x.plannedQuantity !== undefined
          ? { plannedQuantity: x.plannedQuantity }
          : {}),
      },
      includeEmployeeDetails(req),
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Production batch not found" });
    return res.json({ success: true, data: sanitizeProductionResponse(req, data) });
  } catch (e) {
    return error(res, e, "Failed to update production batch");
  }
}
export async function status(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const x = req.body ?? {};
    if (x.status !== undefined && typeof x.status !== "string")
      return res
        .status(400)
        .json({
          success: false,
          message: "A valid production status is required",
        });
    if (x.status === undefined && x.completedQuantity === undefined)
      return res.status(400).json({ success: false, message: "Status or completed quantity is required" });
    const data = await service.updateBatchStatus(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
      x.status,
      x.completedQuantity,
      includeEmployeeDetails(req),
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Production batch not found" });
    return res.json({ success: true, data: sanitizeProductionResponse(req, data) });
  } catch (e) {
    return error(res, e, "Failed to update production status");
  }
}
export async function issue(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const x = req.body ?? {};
    if (typeof x.materialId !== "string" || typeof x.quantity !== "string")
      return res
        .status(400)
        .json({
          success: false,
          message: "materialId and decimal quantity are required",
        });
    const membershipId = req.businessPrincipal?.membershipId;
    if (!membershipId) return res.status(401).json({ success: false, message: "Authentication required" });
    const key = typeof x.idempotencyKey === "string" ? x.idempotencyKey : req.get("Idempotency-Key");
    if (typeof key !== "string") return res.status(400).json({ success: false, message: "Idempotency key is required" });
    const data = await service.issueMaterial(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
      membershipId,
      {
        materialId: x.materialId,
        quantity: x.quantity,
        idempotencyKey: key,
        ...(typeof x.employeeId === "string"
          ? { employeeId: x.employeeId }
          : {}),
        ...(typeof x.notes === "string" ? { notes: x.notes } : {}),
      },
    );
    return res.status((data as { _idempotentReplay?: boolean })._idempotentReplay ? 200 : 201).json({ success: true, data: sanitizeProductionResponse(req, data) });
  } catch (e) {
    return error(res, e, "Failed to issue material");
  }
}
export async function usage(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    return res.json({
      success: true,
      data: sanitizeProductionResponse(req, await service.getUsage(
        b,
        typeof req.params.id === "string" ? req.params.id : "",
      )),
    });
  } catch (e) {
    return error(res, e, "Failed to retrieve material usage");
  }
}
export async function reconcile(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const x = req.body ?? {};
    for (const k of ["consumedQuantity", "wastedQuantity", "returnedQuantity"])
      if (typeof x[k] !== "string")
        return res
          .status(400)
          .json({
            success: false,
            message: `${k} is required as a decimal string`,
          });
    const membershipId = req.businessPrincipal?.membershipId;
    if (!membershipId) return res.status(401).json({ success: false, message: "Authentication required" });
    const data = await service.reconcileUsage(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
      typeof req.params.usageId === "string" ? req.params.usageId : "",
      membershipId,
      x,
    );
    return res.json({ success: true, data: sanitizeProductionResponse(req, data.issue) });
  } catch (e) {
    return error(res, e, "Failed to update material usage");
  }
}

export async function reconcileEvent(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const membershipId = req.businessPrincipal?.membershipId;
    if (!membershipId) return res.status(401).json({ success: false, message: "Authentication required" });
    const x = req.body ?? {};
    for (const key of ["consumedQuantity", "returnedQuantity", "wastedQuantity"]) {
      if (typeof x[key] !== "string") return res.status(400).json({ success: false, message: `${key} is required as a decimal string` });
    }
    const idempotencyKey = typeof x.idempotencyKey === "string" ? x.idempotencyKey : req.get("Idempotency-Key");
    if (typeof idempotencyKey !== "string") return res.status(400).json({ success: false, message: "Idempotency key is required" });
    const data = await service.recordReconciliationEvent(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
      typeof req.params.usageId === "string" ? req.params.usageId : "",
      membershipId,
      { consumedQuantity: x.consumedQuantity, returnedQuantity: x.returnedQuantity, wastedQuantity: x.wastedQuantity, idempotencyKey, ...(typeof x.notes === "string" ? { notes: x.notes } : {}) },
    );
    return res.status(data.replayed ? 200 : 201).json({ success: true, data: sanitizeProductionResponse(req, data) });
  } catch (e) {
    return error(res, e, "Failed to record material reconciliation");
  }
}
export async function costSheet(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const data = await service.getCostSheet(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
    );
    return data
      ? res.json({ success: true, data })
      : res
          .status(404)
          .json({ success: false, message: "Cost sheet not found" });
  } catch (e) {
    return error(res, e, "Failed to retrieve cost sheet");
  }
}
export async function saveCostSheet(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const x = req.body ?? {};
    if (
      typeof x.laborCost !== "string" ||
      typeof x.otherDirectCost !== "string" ||
      typeof x.markupPercent !== "string" ||
      !Number.isInteger(x.costedQuantity)
    )
      return res
        .status(400)
        .json({
          success: false,
          message:
            "laborCost, otherDirectCost, markupPercent, and costedQuantity are required",
        });
    const data = await service.saveCostSheet(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
      x,
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Production batch not found" });
    return res.json({ success: true, data });
  } catch (e) {
    return error(res, e, "Failed to save cost sheet");
  }
}
export async function calculate(req: Request, res: Response) {
  try {
    const b = business(req, res);
    if (!b) return;
    const data = await service.calculateCost(
      b,
      typeof req.params.id === "string" ? req.params.id : "",
    );
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Production batch not found" });
    return res.json({ success: true, data });
  } catch (e) {
    return error(res, e, "Failed to calculate production cost");
  }
}
