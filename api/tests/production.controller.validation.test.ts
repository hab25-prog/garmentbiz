import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { prisma } from "../src/database/prisma.js";
import { issue, status } from "../src/modules/production/production.controller.js";

function responseMock() {
  const state: { statusCode: number; body?: unknown } = { statusCode: 200 };
  const response = {
    status(code: number) { state.statusCode = code; return response; },
    json(body: unknown) { state.body = body; return response; },
  } as unknown as Response;
  return { response, state };
}

for (const [label, quantity] of [
  ["alphabetic", "abc"],
  ["empty", ""],
  ["malformed decimal", "1.2.3"],
  ["negative", "-1"],
] as const) {
  test(`material issue rejects ${label} quantities as HTTP 400`, async () => {
    const req = {
      params: { id: "batch-1" },
      body: { materialId: "material-1", quantity, idempotencyKey: "validation-key" },
      query: {},
      businessPrincipal: { businessId: "business-1", membershipId: "membership-1", role: "OWNER" },
    } as unknown as Request;
    const { response, state } = responseMock();
    await issue(req, response);
    assert.equal(state.statusCode, 400);
    assert.equal((state.body as { success: boolean }).success, false);
  });
}

test("production status endpoint rejects an update with neither status nor completed quantity", async () => {
  const req = {
    params: { id: "batch-1" },
    body: {},
    query: {},
    businessPrincipal: { businessId: "business-1", membershipId: "membership-1", role: "OWNER" },
  } as unknown as Request;
  const { response, state } = responseMock();
  await status(req, response);
  assert.equal(state.statusCode, 400);
  assert.equal((state.body as { message: string }).message, "Status or completed quantity is required");
});

test("production status endpoint accepts partial quantity without a status transition", async () => {
  const batch = { id: "batch-1", orderId: "order-1", status: "IN_PROGRESS", plannedQuantity: 20, completedQuantity: 0, materialUsages: [] };
  const originalTransaction = prisma.$transaction;
  Reflect.set(prisma, "$transaction", async (callback: (tx: object) => Promise<unknown>) => callback({
    $queryRaw: async () => [],
    productionBatch: {
      findFirst: async (args?: { select?: unknown }) => args?.select ? { orderId: "order-1" } : batch,
      update: async (args: { data: Record<string, unknown> }) => ({ ...batch, ...args.data }),
    },
  }));
  try {
    const req = {
      params: { id: "batch-1" },
      body: { completedQuantity: 5 },
      query: {},
      businessPrincipal: { businessId: "business-1", membershipId: "membership-1", role: "OWNER" },
    } as unknown as Request;
    const { response, state } = responseMock();
    await status(req, response);
    assert.equal(state.statusCode, 200);
    assert.equal((state.body as { data: { status: string; completedQuantity: number } }).data.status, "IN_PROGRESS");
    assert.equal((state.body as { data: { status: string; completedQuantity: number } }).data.completedQuantity, 5);
  } finally {
    Reflect.set(prisma, "$transaction", originalTransaction);
  }
});
