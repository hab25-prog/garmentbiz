import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { prisma } from "../src/database/prisma.js";
import { authenticate, requireActiveBusinessMembership, requireCsrf } from "../src/middleware/auth.middleware.js";
import { getCurrentUserThemeController, updateCurrentUserThemeController } from "../src/modules/auth/auth.controller.js";
import authRoutes from "../src/modules/auth/auth.routes.js";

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

function request(userId = "self-user", body?: unknown): Request {
  return { authPrincipal: { userId, membershipId: "self-membership", businessId: "self-business" }, body } as unknown as Request;
}

test("GET current-user theme returns only the authenticated user's preference", async (t) => {
  let query: unknown;
  const restore = stubMethod(prisma.user, "findUnique", (async (args: unknown) => {
    query = args;
    return { theme: "DARK" };
  }) as never);
  t.after(restore);

  const { response: res, state } = response();
  await getCurrentUserThemeController(request(), res);
  assert.deepEqual(query, { where: { id: "self-user" }, select: { theme: true } });
  assert.equal(state.statusCode, 200);
  assert.deepEqual(state.body, { success: true, data: { theme: "DARK" } });
});

test("PATCH current-user theme accepts only supported values and cannot target another user", async (t) => {
  let query: unknown;
  const restore = stubMethod(prisma.user, "update", (async (args: unknown) => {
    query = args;
    return { theme: (args as { data: { theme: string } }).data.theme };
  }) as never);
  t.after(restore);

  for (const theme of ["LIGHT", "DARK", "SYSTEM"]) {
    const valid = response();
    await updateCurrentUserThemeController(request("self-user", { theme }), valid.response);
    assert.equal(valid.state.statusCode, 200);
    assert.deepEqual(query, { where: { id: "self-user" }, data: { theme }, select: { theme: true } });
  }

  for (const body of [{ theme: "AMOLED" }, { theme: "DARK", userId: "other-user" }, { theme: "SYSTEM", extra: true }]) {
    const invalid = response();
    await updateCurrentUserThemeController(request("self-user", body), invalid.response);
    assert.equal(invalid.state.statusCode, 400);
  }
});

test("theme preference routes require active membership and CSRF for writes", () => {
  const routes = (authRoutes as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } }>;
  }).stack.flatMap((layer) => layer.route ? [layer.route] : []);
  const getRoute = routes.find((route) => route.path === "/me/theme" && route.methods.get);
  const patchRoute = routes.find((route) => route.path === "/me/theme" && route.methods.patch);
  assert.ok(getRoute);
  assert.ok(patchRoute);
  assert.ok(getRoute.stack.some((layer) => layer.handle === authenticate));
  assert.ok(getRoute.stack.some((layer) => layer.handle === requireActiveBusinessMembership));
  assert.ok(patchRoute.stack.some((layer) => layer.handle === authenticate));
  assert.ok(patchRoute.stack.some((layer) => layer.handle === requireActiveBusinessMembership));
  assert.ok(patchRoute.stack.some((layer) => layer.handle === requireCsrf));
});
