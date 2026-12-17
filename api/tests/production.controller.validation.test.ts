import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { issue } from "../src/modules/production/production.controller.js";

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
