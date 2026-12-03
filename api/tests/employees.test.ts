import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import { createEmployeeController, updateEmployeeController } from "../src/modules/employees/employees.controller.js";
import { createEmployee, formatEmployeeCode, reactivateEmployee, updateEmployee } from "../src/modules/employees/employees.service.js";
import { EmployeeInvitationError } from "../src/modules/employees/employee-invitations.service.js";

function stubMethod(target: object, name: string, replacement: (...args: never[]) => unknown) {
  const original = Reflect.get(target, name);
  Reflect.set(target, name, replacement);
  return () => Reflect.set(target, name, original);
}

function request(body: Record<string, unknown>, method = "POST"): Request {
  return {
    body,
    method,
    params: { employeeId: "employee-1" },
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

function stubDatabase(t: { after(callback: () => void): void }, options: {
  initialSequence?: bigint;
  createFailure?: unknown;
} = {}) {
  let sequence = options.initialSequence ?? 0n;
  const created: Array<Record<string, unknown>> = [];
  const transaction = {
    business: { findUnique: async () => ({ id: "business-a" }) },
    employee: {
      create: async (args: { data: Record<string, unknown> }) => {
        if (options.createFailure) throw options.createFailure;
        created.push(args.data);
        return { id: `employee-${created.length}`, ...args.data, monthlySalary: new Prisma.Decimal("0") };
      },
    },
    $executeRaw: async () => 1,
    $queryRaw: async () => [{ lastValue: ++sequence }],
  };
  const restore = stubMethod(prisma, "$transaction", (async (callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction)) as never);
  t.after(restore);
  return { created, sequence: () => sequence };
}

test("employee creation saves normalized email and phone as separate fields and generates a code", async (t) => {
  const database = stubDatabase(t);
  const { response, state } = responseHarness();
  await createEmployeeController(request({
    fullName: "  Employee One ",
    email: " Staff@Example.Test ",
    phone: "+251 911 000 000",
  }), response);

  assert.equal(state.status, 201);
  assert.equal(database.created[0]?.fullName, "Employee One");
  assert.equal(database.created[0]?.email, "staff@example.test");
  assert.equal(database.created[0]?.phone, "+251 911 000 000");
  assert.equal(database.created[0]?.employeeCode, "EMP-0001");
  assert.notEqual(database.created[0]?.email, database.created[0]?.phone);
});

test("employee creation permits email without phone and preserves legacy-compatible profiles without email", async (t) => {
  const database = stubDatabase(t);
  const withEmail = responseHarness();
  await createEmployeeController(request({ fullName: "Email Only", email: " person@example.test " }), withEmail.response);
  assert.equal(withEmail.state.status, 201);
  assert.equal(database.created[0]?.email, "person@example.test");
  assert.equal(Object.hasOwn(database.created[0]!, "phone"), false);

  const withoutEmail = responseHarness();
  await createEmployeeController(request({ fullName: "Legacy Compatible", phone: "+251 912 000 000" }), withoutEmail.response);
  assert.equal(withoutEmail.state.status, 201);
  assert.equal(Object.hasOwn(database.created[1]!, "email"), false);
  assert.equal(database.created[1]?.phone, "+251 912 000 000");
  assert.equal(database.created[1]?.employeeCode, "EMP-0002");
});

test("employee code generation is business-scoped and increments from the migrated sequence", async (t) => {
  const database = stubDatabase(t, { initialSequence: 42n });
  const first = responseHarness();
  const second = responseHarness();
  await Promise.all([
    createEmployeeController(request({ fullName: "Concurrent A" }), first.response),
    createEmployeeController(request({ fullName: "Concurrent B" }), second.response),
  ]);

  assert.equal(first.state.status, 201);
  assert.equal(second.state.status, 201);
  assert.deepEqual(database.created.map((row) => row.employeeCode).sort(), ["EMP-0043", "EMP-0044"]);
  assert.equal(formatEmployeeCode(10000n), "EMP-10000");
});

test("owner reactivation restores an inactive employee and linked membership, audits the change, and leaves sessions revoked", async () => {
  const writes: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join(" ");
      if (sql.includes('JOIN "Business"')) return [{ id: "membership-owner" }];
      if (sql.includes('FROM "Employee"')) return [{ id: "employee-2" }];
      return [{ id: "membership-employee" }];
    },
    membership: {
      findFirst: async ({ where }: { where: { userId?: string } }) => where.userId === "owner-user"
        ? { role: "OWNER", business: { name: "Workshop" }, user: { fullName: "Owner" } }
        : { id: "membership-employee", role: "EMPLOYEE", isActive: false },
      updateMany: async () => { writes.push("membership"); return { count: 1 }; },
    },
    employee: {
      findFirst: async () => ({ id: "employee-2", userId: "employee-user", fullName: "Staff", isActive: false }),
      updateMany: async () => { writes.push("employee"); return { count: 1 }; },
    },
    employeeAuditLog: {
      create: async ({ data }: { data: { action: string; previousValues: unknown; newValues: unknown } }) => {
        writes.push(`audit:${data.action}:${JSON.stringify(data.previousValues)}:${JSON.stringify(data.newValues)}`);
        return data;
      },
    },
  };
  const database = { $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx) } as unknown as PrismaClient;
  const employee = await reactivateEmployee("business-a", "employee-2", {
    businessId: "business-a", membershipId: "membership-owner", userId: "owner-user",
  }, database);

  assert.deepEqual(employee, { id: "employee-2", fullName: "Staff", isActive: true });
  assert.deepEqual(writes.map((write) => write.startsWith("audit:") ? "audit" : write), ["employee", "membership", "audit"]);
  const auditWrite = writes.find((write) => write.startsWith("audit:")) ?? "";
  assert.ok(auditWrite.startsWith('audit:REACTIVATED:'));
  assert.ok(auditWrite.includes('"sessionsRestored":false'));
});

test("admin cannot restore a linked employee's inactive business membership", async () => {
  const writes: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join(" ");
      if (sql.includes('JOIN "Business"')) return [{ id: "membership-admin" }];
      if (sql.includes('FROM "Employee"')) return [{ id: "employee-2" }];
      return [{ id: "membership-employee" }];
    },
    membership: {
      findFirst: async ({ where }: { where: { userId?: string } }) => where.userId === "admin-user"
        ? { role: "ADMIN", business: { name: "Workshop" }, user: { fullName: "Admin" } }
        : { id: "membership-employee", role: "EMPLOYEE", isActive: false },
      updateMany: async () => { writes.push("membership"); return { count: 1 }; },
    },
    employee: {
      findFirst: async () => ({ id: "employee-2", userId: "employee-user", fullName: "Staff", isActive: false }),
      updateMany: async () => { writes.push("employee"); return { count: 1 }; },
    },
    employeeAuditLog: { create: async () => { writes.push("audit"); } },
  };
  const database = { $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx) } as unknown as PrismaClient;

  await assert.rejects(
    reactivateEmployee("business-a", "employee-2", {
      businessId: "business-a", membershipId: "membership-admin", userId: "admin-user",
    }, database),
    (error: unknown) => error instanceof EmployeeInvitationError && error.status === 403,
  );
  assert.deepEqual(writes, []);
});

test("separate businesses have independent employee-code sequences", async () => {
  const sequences = new Map<string, bigint>();
  const created: Array<{ businessId: string; employeeCode: string }> = [];
  const tx = {
    business: { findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id }) },
    employee: {
      create: async ({ data }: { data: { businessId: string; employeeCode: string } }) => {
        created.push({ businessId: data.businessId, employeeCode: data.employeeCode });
        return { id: `employee-${created.length}`, ...data };
      },
    },
    $executeRaw: async (_query: TemplateStringsArray, businessId: string) => {
      if (!sequences.has(businessId)) sequences.set(businessId, 0n);
      return 1;
    },
    $queryRaw: async (_query: TemplateStringsArray, businessId: string) => {
      const nextValue = (sequences.get(businessId) ?? 0n) + 1n;
      sequences.set(businessId, nextValue);
      return [{ lastValue: nextValue }];
    },
  };
  const database = {
    $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx),
  } as unknown as PrismaClient;

  await Promise.all([
    createEmployee({ businessId: "business-a", fullName: "A" }, database),
    createEmployee({ businessId: "business-b", fullName: "B" }, database),
    createEmployee({ businessId: "business-a", fullName: "C" }, database),
  ]);

  assert.deepEqual(created, [
    { businessId: "business-a", employeeCode: "EMP-0001" },
    { businessId: "business-b", employeeCode: "EMP-0001" },
    { businessId: "business-a", employeeCode: "EMP-0002" },
  ]);
});

test("employee creation rejects invalid email and invalid phone type before writing", async (t) => {
  const database = stubDatabase(t);
  const invalidEmail = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", email: "not-an-email", phone: "+251900000000" }), invalidEmail.response);
  assert.equal(invalidEmail.state.status, 400);
  assert.match((invalidEmail.state.body as { message: string }).message, /email/);

  const invalidPhone = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", email: "staff@example.test", phone: 12345 }), invalidPhone.response);
  assert.equal(invalidPhone.state.status, 400);
  assert.match((invalidPhone.state.body as { message: string }).message, /phone/);
  assert.equal(database.created.length, 0);
});

test("employee code and role cannot be supplied or edited through employee APIs", async (t) => {
  const createWithCode = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", employeeCode: "EMP-9999" }), createWithCode.response);
  assert.equal(createWithCode.state.status, 400);
  assert.match((createWithCode.state.body as { message: string }).message, /generated by the system/);

  const createWithRole = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", role: "OWNER" }), createWithRole.response);
  assert.equal(createWithRole.state.status, 400);
  assert.match((createWithRole.state.body as { message: string }).message, /invitation/);

  const updateCode = responseHarness();
  await updateEmployeeController(request({ employeeCode: "EMP-9999" }, "PATCH"), updateCode.response);
  assert.equal(updateCode.state.status, 400);

  const updateRole = responseHarness();
  await updateEmployeeController(request({ jobTitle: "Tailor", role: "OWNER" }, "PATCH"), updateRole.response);
  assert.equal(updateRole.state.status, 400);
});

test("employee email cannot be changed after an invitation has linked the account", async () => {
  const calls: string[] = [];
  const transaction = {
    $queryRaw: async () => [{ id: "row" }],
    membership: {
      findFirst: async () => ({ role: "OWNER", business: { name: "Workshop" }, user: { fullName: "Owner" } }),
    },
    employee: {
      findFirst: async () => ({ id: "employee-1", email: "old@example.test", userId: "linked-user" }),
      updateMany: async () => { calls.push("employee-update"); return { count: 1 }; },
    },
    employeeInvitation: {
      updateMany: async () => { calls.push("invitation-update"); return { count: 1 }; },
    },
  };
  const database = {
    $transaction: async (work: (tx: typeof transaction) => Promise<unknown>) => work(transaction),
  } as unknown as PrismaClient;

  await assert.rejects(
    updateEmployee(
      "business-a",
      "employee-1",
      { email: "new@example.test" },
      { businessId: "business-a", membershipId: "owner-membership", userId: "owner-user" },
      database,
    ),
    (error: unknown) => error instanceof EmployeeInvitationError && error.status === 409,
  );
  assert.deepEqual(calls, []);
});

test("employee creation rejects missing required name and maps duplicate email to conflict", async (t) => {
  const missingName = responseHarness();
  await createEmployeeController(request({ email: "staff@example.test" }), missingName.response);
  assert.equal(missingName.state.status, 400);

  const duplicateError = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "6.19.3",
    meta: { target: ["businessId", "email"] },
  });
  stubDatabase(t, { createFailure: duplicateError });
  const duplicate = responseHarness();
  await createEmployeeController(request({ fullName: "Staff", email: "staff@example.test" }), duplicate.response);
  assert.equal(duplicate.state.status, 409);
  assert.match((duplicate.state.body as { message: string }).message, /email already exists/);
});
