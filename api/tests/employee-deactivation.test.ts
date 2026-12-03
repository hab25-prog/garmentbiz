import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../generated/prisma/client.js";
import { deactivateEmployee } from "../src/modules/employees/employees.service.js";
import { EmployeeInvitationError } from "../src/modules/employees/employee-invitations.service.js";

const actor = { businessId: "business-a", membershipId: "owner-membership", userId: "owner-user" };

function database(options: { actorRole?: string; employeeUserId?: string | null; targetRole?: string } = {}) {
  const calls: Array<{ model: string; args: Record<string, unknown> }> = [];
  const targetUserId = options.employeeUserId ?? "employee-user";
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const query = strings.join("");
      if (query.includes('JOIN "Business"')) return [{ id: actor.membershipId }];
      if (query.includes('FROM "Employee"')) return [{ id: "employee-1" }];
      if (query.includes('FROM "Membership"')) return [{ id: "employee-membership" }];
      return [];
    },
    membership: {
      findFirst: async (args: Record<string, unknown>) => {
        const where = args.where as { id?: string };
        return where.id === actor.membershipId
          ? { role: options.actorRole ?? "OWNER", business: { name: "Workshop" }, user: { fullName: "Owner Name" } }
          : { id: "employee-membership", role: options.targetRole ?? "EMPLOYEE", isActive: true };
      },
      updateMany: async (args: Record<string, unknown>) => { calls.push({ model: "membership", args }); return { count: 1 }; },
    },
    employee: {
      findFirst: async () => ({ id: "employee-1", userId: targetUserId, fullName: "Employee Name", isActive: true }),
      updateMany: async (args: Record<string, unknown>) => { calls.push({ model: "employee", args }); return { count: 1 }; },
    },
    session: {
      updateMany: async (args: Record<string, unknown>) => { calls.push({ model: "session", args }); return { count: 2 }; },
    },
    employeeInvitation: {
      updateMany: async (args: Record<string, unknown>) => { calls.push({ model: "invitation", args }); return { count: 1 }; },
    },
    employeeAuditLog: {
      create: async (args: Record<string, unknown>) => { calls.push({ model: "audit", args }); return { id: "audit-1" }; },
    },
  };
  const client = {
    $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaClient;
  return { client, calls };
}

test("owner deactivation preserves global account and records scoped access revocation", async () => {
  const db = database();
  const employee = await deactivateEmployee("business-a", "employee-1", actor, db.client);
  assert.deepEqual(employee, { id: "employee-1", fullName: "Employee Name", isActive: false });
  const membershipUpdate = db.calls.find((call) => call.model === "membership")!;
  assert.deepEqual(membershipUpdate.args.where, {
    id: "employee-membership", businessId: "business-a", userId: "employee-user", isActive: true,
  });
  assert.equal(db.calls.some((call) => call.model === "session"), true);
  assert.equal(db.calls.some((call) => call.model === "invitation"), true);
  const audit = db.calls.find((call) => call.model === "audit")!.args.data as Record<string, unknown>;
  assert.equal(audit.actorNameSnapshot, "Owner Name");
  assert.equal(audit.action, "DEACTIVATED");
  assert.equal(audit.businessId, "business-a");
});

test("ADMIN cannot deactivate an employee", async () => {
  const db = database({ actorRole: "ADMIN" });
  await assert.rejects(
    deactivateEmployee("business-a", "employee-1", actor, db.client),
    (error: unknown) => error instanceof EmployeeInvitationError && error.status === 403,
  );
  assert.equal(db.calls.length, 0);
});

test("deactivation cannot target the business owner or the current owner profile", async () => {
  const ownerTarget = database({ targetRole: "OWNER" });
  await assert.rejects(deactivateEmployee("business-a", "employee-1", actor, ownerTarget.client), /business owner cannot be deactivated/);
  const self = database({ employeeUserId: actor.userId });
  await assert.rejects(deactivateEmployee("business-a", "employee-1", actor, self.client), /cannot deactivate your own/);
});

test("cross-business actor cannot deactivate a profile", async () => {
  const db = database();
  await assert.rejects(
    deactivateEmployee("business-b", "employee-1", actor, db.client),
    (error: unknown) => error instanceof EmployeeInvitationError && error.status === 404,
  );
  assert.equal(db.calls.length, 0);
});
