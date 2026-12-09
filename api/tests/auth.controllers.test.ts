import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import {
  getCsrfTokenController,
  loginController,
  registerController,
  requestRegistrationEmailCodeController,
  verifyRegistrationEmailCodeController,
  resendVerificationController,
  verifyEmailController,
} from "../src/modules/auth/auth.controller.js";
import { requireCsrf } from "../src/middleware/auth.middleware.js";
import authRoutes from "../src/modules/auth/auth.routes.js";
import { registrationEmailCodeRateLimit, registrationEmailRequestRateLimit, verificationRateLimit, verificationResendRateLimit } from "../src/modules/auth/auth.rate-limit.js";

function request(body: unknown, origin = "http://localhost:5173", query: Record<string, unknown> = {}): Request {
  return {
    body,
    query,
    headers: {},
    get(name: string) {
      if (name.toLowerCase() === "origin") return origin;
      return undefined;
    },
  } as unknown as Request;
}

function response() {
  const state: { statusCode: number; body: unknown; headers: string[] } = {
    statusCode: 200,
    body: undefined,
    headers: [],
  };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(body: unknown) {
      state.body = body;
      return res;
    },
    append(_name: string, value: string) {
      state.headers.push(value);
      return res;
    },
  } as unknown as Response;
  return { res, state };
}

function stubMethod(target: object, name: string, replacement: (...args: never[]) => unknown) {
  const original = Reflect.get(target, name);
  Reflect.set(target, name, replacement);
  return () => Reflect.set(target, name, original);
}

test("registration validates required identity and business fields before database access", async () => {
  const { res, state } = response();
  await registerController(
    request({ fullName: " ", email: "invalid", password: "short", businessName: " " }),
    res,
  );
  assert.equal(state.statusCode, 400);
  assert.equal((state.body as { success: boolean }).success, false);
  assert.deepEqual(state.headers, []);
});

test("login rejects malformed credentials before database access", async () => {
  const { res, state } = response();
  await loginController(request({ email: "bad-email", password: "short password" }), res);
  assert.equal(state.statusCode, 400);
  assert.equal((state.body as { success: boolean }).success, false);
  assert.deepEqual(state.headers, []);
});

test("registration accepts only the supported language values", async () => {
  const { res, state } = response();
  await registerController(request({
    fullName: "Language Test",
    verificationProof: "A".repeat(43),
    password: "Valid registration test password1",
    businessName: "Language Workshop",
    language: "fr",
  }), res);
  assert.equal(state.statusCode, 400);
  assert.deepEqual(state.body, { success: false, message: "Language must be either en or am" });
});

test("duplicate registration returns a generic response without saying the email is registered", async (t) => {
  const restore = stubMethod(prisma, "$transaction", (async () => {
    throw new Prisma.PrismaClientKnownRequestError("Unique constraint", {
      code: "P2002",
      clientVersion: "test",
      meta: { modelName: "User", target: ["email"] },
    });
  }) as never);
  const restoreChallenge = stubMethod(prisma.registrationEmailChallenge, "updateMany", (async () => ({ count: 1 })) as never);
  t.after(restore);
  t.after(restoreChallenge);
  const { res, state } = response();
  await registerController(request({
    fullName: "Test User",
    verificationProof: "A".repeat(43),
    password: "Long enough test password1",
    businessName: "Test Workshop",
  }), res);

  assert.equal(state.statusCode, 202);
  assert.equal((state.body as { message: string }).message, "If registration can be completed for that address, you can continue after entering the code sent by email.");
  assert.equal(JSON.stringify(state.body).toLowerCase().includes("already exists"), false);
  assert.deepEqual(state.headers, []);
});

test("CSRF bootstrap sets a readable anti-CSRF cookie and returns its matching value", () => {
  const { res, state } = response();
  getCsrfTokenController(request(undefined), res);
  const data = (state.body as { data: { csrfToken: string } }).data;
  assert.ok(data.csrfToken.length >= 40);
  assert.ok(state.headers.some((value) => value.startsWith("garmentbiz_csrf=")));
});

test("CSRF middleware rejects state changes without valid anti-CSRF headers", () => {
  const { res, state } = response();
  let nextCalled = false;
  requireCsrf(request({}), res, () => { nextCalled = true; });
  assert.equal(state.statusCode, 403);
  assert.equal(nextCalled, false);
});

test("verification endpoints are CSRF protected and rate limited", () => {
  const routes = (authRoutes as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } }>;
  }).stack.flatMap((layer) => layer.route ? [layer.route] : []);
  for (const [path, limiter, controller] of [
    ["/verify-email", verificationRateLimit, verifyEmailController],
    ["/resend-verification", verificationResendRateLimit, resendVerificationController],
    ["/registration-email", registrationEmailRequestRateLimit, requestRegistrationEmailCodeController],
    ["/registration-email/verify", registrationEmailCodeRateLimit, verifyRegistrationEmailCodeController],
  ] as const) {
    const route = routes.find((item) => item.path === path && item.methods.post);
    assert.ok(route);
    assert.ok(route.stack.some((layer) => layer.handle === limiter));
    assert.ok(route.stack.some((layer) => layer.handle === requireCsrf));
    assert.ok(route.stack.some((layer) => layer.handle === controller));
  }
});

test("verification requires a token in the request body", async () => {
  const { res, state } = response();
  await verifyEmailController(request(undefined), res);
  assert.equal(state.statusCode, 400);
  assert.deepEqual(state.body, { success: false, message: "A valid verification token is required" });
});

test("verification rejects tokens supplied in the API query string", async () => {
  const { res, state } = response();
  await verifyEmailController(request({ token: "body-token" }, "http://localhost:5173", { token: "query-token" }), res);
  assert.equal(state.statusCode, 400);
  assert.deepEqual(state.body, { success: false, message: "Submit the verification token in the request body" });
});

test("resend response is generic when no matching account exists", async (t) => {
  const restore = stubMethod(prisma.user, "findUnique", (async () => null) as never);
  t.after(restore);
  const { res, state } = response();
  await resendVerificationController(request({ email: "unknown@example.test" }), res);
  assert.equal(state.statusCode, 202);
  assert.deepEqual(state.body, {
    success: true,
    message: "If the address is eligible, verification instructions will be sent. If you do not receive them, you can request another email.",
  });
});

test("registration routes require CSRF and reject completion without an email proof", async (t) => {
  const routes = (authRoutes as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } }>;
  }).stack.flatMap((layer) => layer.route ? [layer.route] : []);
  const registerRoute = routes.find((route) => route.path === "/register" && route.methods.post);
  assert.ok(registerRoute);
  assert.ok(registerRoute.stack.some((layer) => layer.handle === requireCsrf));
  assert.ok(registerRoute.stack.some((layer) => layer.handle === registerController));

  let transactionCalled = false;
  const restore = stubMethod(prisma, "$transaction", (async () => { transactionCalled = true; }) as never);
  t.after(restore);
  const { res, state } = response();
  await registerController(request({
    fullName: "Test Owner",
    email: "owner@example.test",
    password: "Valid registration test password1",
    businessName: "Workshop",
  }), res);
  assert.equal(state.statusCode, 400);
  assert.equal(transactionCalled, false);
  assert.equal(state.headers.length, 0);
});

test("pre-registration code controllers validate input before service or database work", async () => {
  const invalidEmail = response();
  await requestRegistrationEmailCodeController(request({ email: "bad-domain" }), invalidEmail.res);
  assert.equal(invalidEmail.state.statusCode, 400);

  const invalidCode = response();
  await verifyRegistrationEmailCodeController(request({ email: "owner@example.test", code: "123" }), invalidCode.res);
  assert.equal(invalidCode.state.statusCode, 400);
  assert.equal((invalidCode.state.body as { success: boolean }).success, false);
});
