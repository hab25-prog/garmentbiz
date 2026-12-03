import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import { createEmployeeController } from "../src/modules/employees/employees.controller.js";

function stubMethod(target: object, name: string, replacement: (...args: never[]) => unknown) {
  const original = Reflect.get(target, name);
  Reflect.set(target, name, replacement);
  return () => Reflect.set(target, name, original);
}

function request(body: Record<string, unknown>): Request {
  return {
    body,
    businessPrincipal: {
      userId: "user-a",
      membershipId: "membership-a",
      businessId: "business-a",
      role: "OWNER",
      businessName: "Workshop A",
    },
  } as unknown as Request;
}

function responseHarness() {
  const state: { status: number; body?: unknown } = { status: 200 };
  const response = {
    status(code: number) { state.status = code; return response; },
    json(body: unknown) { state.body = body; return response; },
  } as unknown as Response;
  return { response, state };
}

function stubBusiness(t: { after(callback: () => void): void }) {
  const restore = stubMethod(prisma.business, "findUnique", (async () => ({ id: "business-a" })) as never);
  t.after(restore);
}

test("employee creation saves normalized email and phone as separate fields", async (t) => {
  stubBusiness(t);
  let createdData: Record<string, unknown> | undefined;
  const restore = stubMethod(prisma.employee, "create", (async (args: { data: Record<string, unknown> }) => {
    createdData = args.data;
    return { id: "employee-1", ...args.data, monthlySalary: new Prisma.Decimal("0") };
  }) as never);
  t.after(restore);

  const { response, state } = responseHarness();
  await createEmployeeController(request({
    fullName: "  Employee One ",
    email: " Staff@Example.Test ",
    phone: "+251 911 000 000",
  }), response);

  assert.equal(state.status, 201);
  assert.equal(createdData?.fullName, "Employee One");
  assert.equal(createdData?.email, "staff@example.test");
  assert.equal(createdData?.phone, "+251 911 000 000");
  assert.notEqual(createdData?.email, createdData?.phone);
});

test("employee creation permits email without phone and preserves employees without email", async (t) => {
  stubBusiness(t);
  const saved: Array<Record<string, unknown>> = [];
  const restore = stubMethod(prisma.employee, "create", (async (args: { data: Record<string, unknown> }) => {
    saved.push(args.data);
    return { id: `employee-${saved.length}`, ...args.data, monthlySalary: new Prisma.Decimal("0") };
  }) as never);
  t.after(restore);

  const withEmail = responseHarness();
  await createEmployeeController(request({ fullName: "Email Only", email: " person@example.test " }), withEmail.response);
  assert.equal(withEmail.state.status, 201);
  assert.equal(saved[0]?.email, "person@example.test");
  assert.equal(Object.hasOwn(saved[0]!, "phone"), false);

  const withoutEmail = responseHarness();
  await createEmployeeController(request({ fullName: "Legacy Compatible", phone: "+251 912 000 000" }), withoutEmail.response);
  assert.equal(withoutEmail.state.status, 201);
  assert.equal(Object.hasOwn(saved[1]!, "email"), false);
  assert.equal(saved[1]?.phone, "+251 912 000 000");
});

test("employee creation rejects invalid email and invalid phone type before writing", async (t) => {
  let writes = 0;
  const restore = stubMethod(prisma.employee, "create", (async () => { writes += 1; }) as never);
  t.after(restore);

  const invalidEmail = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", email: "not-an-email", phone: "+251900000000" }), invalidEmail.response);
  assert.equal(invalidEmail.state.status, 400);
  assert.match((invalidEmail.state.body as { message: string }).message, /email/);

  const invalidPhone = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", email: "staff@example.test", phone: 12345 }), invalidPhone.response);
  assert.equal(invalidPhone.state.status, 400);
  assert.match((invalidPhone.state.body as { message: string }).message, /phone/);
  assert.equal(writes, 0);
});

test("employee creation rejects missing required name and maps duplicate email to conflict", async (t) => {
  const missingName = responseHarness();
  await createEmployeeController(request({ email: "staff@example.test" }), missingName.response);
  assert.equal(missingName.state.status, 400);

  stubBusiness(t);
  const restore = stubMethod(prisma.employee, "create", (async () => {
    throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "6.19.3",
      meta: { target: ["businessId", "email"] },
    });
  }) as never);
  t.after(restore);

  const duplicate = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", email: "staff@example.test" }), duplicate.response);
  assert.equal(duplicate.state.status, 409);
  assert.match((duplicate.state.body as { message: string }).message, /email already exists/);
});
