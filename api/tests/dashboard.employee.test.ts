import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { MembershipRole, PERMISSIONS, roleHasPermission } from "../src/authorization/permissions.js";
import { prisma } from "../src/database/prisma.js";
import { requirePermission } from "../src/middleware/authorization.middleware.js";
import { getEmployeeDashboardController } from "../src/modules/dashboard/dashboard.controller.js";
import { getEmployeeDashboard } from "../src/modules/dashboard/dashboard.service.js";
import dashboardRoutes from "../src/modules/dashboard/dashboard.routes.js";

function stubMethod(target: object, name: string, replacement: (...args: never[]) => unknown) {
  const original = Reflect.get(target, name);
  Reflect.set(target, name, replacement);
  return () => Reflect.set(target, name, original);
}

function response() {
  const state: { statusCode: number; body?: unknown } = { statusCode: 200 };
  const result = {
    status(code: number) { state.statusCode = code; return result; },
    json(body: unknown) { state.body = body; return result; },
  } as unknown as Response;
  return { response: result, state };
}

function request(role = "EMPLOYEE", query: Request["query"] = {}): Request {
  const principal = { userId: "user-a", membershipId: "membership-a", businessId: "business-a" };
  return {
    query,
    authPrincipal: principal,
    businessPrincipal: { ...principal, role, businessName: "Workshop" },
  } as unknown as Request;
}

test("employee dashboard returns only the authenticated employee's non-cancelled assigned batches", async (t) => {
  let employeeWhere: unknown;
  let batchArgs: unknown;
  const restoreEmployee = stubMethod(prisma.employee, "findFirst", (async (args: { where: unknown }) => {
    employeeWhere = args.where;
    return { id: "employee-a", fullName: "Employee A", jobTitle: "Tailor" };
  }) as never);
  const restoreBatches = stubMethod(prisma.productionBatch, "findMany", (async (args: unknown) => {
    batchArgs = args;
    return [
      {
        id: "batch-a", batchNo: "BAT-0001", status: "IN_PROGRESS", plannedQuantity: 5, completedQuantity: 2,
        orderItem: { product: { name: "Shirt" } },
        sizeAllocations: [{ sizeLabelSnapshot: "M", quantity: 3 }, { sizeLabelSnapshot: "L", quantity: 2 }],
      },
    ];
  }) as never);
  t.after(() => { restoreBatches(); restoreEmployee(); });

  const data = await getEmployeeDashboard("business-a", "user-a");
  assert.deepEqual(employeeWhere, { businessId: "business-a", userId: "user-a", isActive: true });
  assert.deepEqual((batchArgs as { where: unknown }).where, {
    businessId: "business-a", employeeId: "employee-a", status: { not: "CANCELLED" },
  });
  assert.deepEqual(data.summary, { assignedBatchCount: 1, activeBatchCount: 1, plannedQuantity: 5, completedQuantity: 2 });
  assert.deepEqual(data.assignedBatches[0], {
    id: "batch-a", batchNo: "BAT-0001", status: "IN_PROGRESS", productName: "Shirt",
    plannedQuantity: 5, completedQuantity: 2,
    sizeAllocations: [{ sizeLabelSnapshot: "M", quantity: 3 }, { sizeLabelSnapshot: "L", quantity: 2 }],
  });
  assert.equal(JSON.stringify(data).includes("monthlySalary"), false);
  assert.equal(JSON.stringify(data).includes("invoice"), false);
});

test("missing linked employee profile returns an empty dashboard without batch lookup", async (t) => {
  const restoreEmployee = stubMethod(prisma.employee, "findFirst", (async () => null) as never);
  const restoreBatches = stubMethod(prisma.productionBatch, "findMany", (async () => {
    assert.fail("Must not query batches without a linked employee profile");
  }) as never);
  t.after(() => { restoreBatches(); restoreEmployee(); });

  assert.deepEqual(await getEmployeeDashboard("business-a", "user-a"), {
    employee: null,
    summary: { assignedBatchCount: 0, activeBatchCount: 0, plannedQuantity: 0, completedQuantity: 0 },
    assignedBatches: [],
  });
});

test("employee dashboard controller derives user and business from active authenticated context", async (t) => {
  let scope: unknown;
  const restore = stubMethod(prisma.employee, "findFirst", (async (args: { where: unknown }) => {
    scope = args.where;
    return null;
  }) as never);
  t.after(restore);
  const { response: res, state } = response();
  await getEmployeeDashboardController(request("EMPLOYEE", { businessId: "other-business", employeeId: "other-employee" }), res);
  assert.equal(state.statusCode, 200);
  assert.deepEqual(scope, { businessId: "business-a", userId: "user-a", isActive: true });
  assert.deepEqual((state.body as { data: unknown }).data, {
    employee: null,
    summary: { assignedBatchCount: 0, activeBatchCount: 0, plannedQuantity: 0, completedQuantity: 0 },
    assignedBatches: [],
  });
});

test("employee dashboard permission is separate from business-wide operational and financial dashboards", async () => {
  assert.ok(PERMISSIONS.includes("dashboard.employee.read"));
  assert.equal(roleHasPermission(MembershipRole.EMPLOYEE, "dashboard.employee.read"), true);
  assert.equal(roleHasPermission(MembershipRole.EMPLOYEE, "dashboard.operational.read"), false);
  assert.equal(roleHasPermission(MembershipRole.EMPLOYEE, "dashboard.financial.read"), false);

  const routeStack = (dashboardRoutes as unknown as {
    stack: Array<{ route?: { path: string; stack: Array<{ handle: unknown }> } }>;
  }).stack;
  const employeeRoute = routeStack.find((layer) => layer.route?.path === "/employee")?.route;
  assert.ok(employeeRoute);
  const employeePermission = employeeRoute.stack[0]?.handle as (req: Request, res: Response, next: (error?: unknown) => void) => Promise<void>;
  const denied = response();
  let deniedNext = false;
  await employeePermission(request("MANAGER"), denied.response, () => { deniedNext = true; });
  assert.equal(denied.state.statusCode, 403);
  assert.equal(deniedNext, false);

  const allowed = response();
  let employeeNext = false;
  await employeePermission(request("EMPLOYEE"), allowed.response, () => { employeeNext = true; });
  assert.equal(employeeNext, true);

  assert.equal(roleHasPermission(MembershipRole.OWNER, "dashboard.employee.read"), true);
  assert.equal(roleHasPermission(MembershipRole.ADMIN, "dashboard.employee.read"), true);
  for (const role of [MembershipRole.MANAGER, MembershipRole.ACCOUNTANT, MembershipRole.INVENTORY_MANAGER, MembershipRole.PRODUCTION_MANAGER]) {
    assert.equal(roleHasPermission(role, "dashboard.employee.read"), false, `${role} must not get employee dashboard permission`);
  }
});
