import { Prisma, type PrismaClient } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import {
  authorizeEmployeeInvitationActor,
  EmployeeInvitationError,
  isValidInvitationEmail,
  type InvitationActor,
} from "./employee-invitations.service.js";

export interface CreateEmployeeInput {
  businessId: string;
  fullName: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  hireDate?: Date;
  monthlySalary?: string;
}

export interface UpdateEmployeeInput {
  fullName?: string;
  email?: string | null;
  phone?: string | null;
  jobTitle?: string | null;
  hireDate?: Date | null;
  monthlySalary?: string;
  isActive?: boolean;
}

function employeeUniqueConflict(error: unknown): Error {
  const target = typeof error === "object" && error !== null && "meta" in error
    ? (error as { meta?: { target?: unknown } }).meta?.target
    : undefined;
  const fields = Array.isArray(target) ? target.join(" ") : typeof target === "string" ? target : "";
  return new Error(fields.toLowerCase().includes("email")
    ? "Employee email already exists for this business"
    : "Employee code already exists for this business");
}

export function formatEmployeeCode(sequence: bigint): string {
  return `EMP-${sequence.toString().padStart(4, "0")}`;
}

export async function createEmployee(input: CreateEmployeeInput, database: PrismaClient = prisma) {
  try {
    return await database.$transaction(async (tx) => {
      const business = await tx.business.findUnique({
        where: { id: input.businessId },
        select: { id: true },
      });
      if (!business) throw new Error("Business not found");

      // Initialize lazily for businesses created after migration. The unique
      // businessId plus atomic UPDATE serializes concurrent code allocation.
      await tx.$executeRaw`
        INSERT INTO "EmployeeCodeSequence" ("businessId", "lastValue")
        VALUES (${input.businessId}, 0)
        ON CONFLICT ("businessId") DO NOTHING
      `;
      const sequenceRows = await tx.$queryRaw<Array<{ lastValue: bigint }>>`
        UPDATE "EmployeeCodeSequence"
        SET "lastValue" = "lastValue" + 1
        WHERE "businessId" = ${input.businessId}
        RETURNING "lastValue"
      `;
      const sequence = sequenceRows[0]?.lastValue;
      if (typeof sequence !== "bigint" || sequence < 1n) {
        throw new Error("Employee code sequence could not be allocated");
      }

      return tx.employee.create({
        data: {
          businessId: input.businessId,
          fullName: input.fullName,
          employeeCode: formatEmployeeCode(sequence),
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.jobTitle !== undefined ? { jobTitle: input.jobTitle } : {}),
          ...(input.hireDate !== undefined ? { hireDate: input.hireDate } : {}),
          ...(input.monthlySalary !== undefined ? { monthlySalary: new Prisma.Decimal(input.monthlySalary) } : {}),
        },
      });
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw employeeUniqueConflict(error);
    }
    throw error;
  }
}

export async function updateEmployee(
  businessId: string,
  employeeId: string,
  input: UpdateEmployeeInput,
  actor?: InvitationActor,
  database: PrismaClient = prisma,
) {
  const data: Record<string, unknown> = { ...input };
  if (input.monthlySalary !== undefined) {
    data.monthlySalary = new Prisma.Decimal(input.monthlySalary);
  }

  if (input.email !== undefined) {
    if (!actor || actor.businessId !== businessId) {
      throw new Error("An authorized business actor is required to change employee email");
    }
    const normalizedEmail = input.email === null ? null : input.email.trim().toLowerCase();
    if (normalizedEmail !== null && !isValidInvitationEmail(normalizedEmail)) {
      throw new Error("Employee email must be a valid email address");
    }
    data.email = normalizedEmail;
    try {
      return await database.$transaction(async (tx) => {
        await authorizeEmployeeInvitationActor(tx, actor);
        await tx.$queryRaw`
          SELECT "id" FROM "Employee"
          WHERE "id" = ${employeeId} AND "businessId" = ${businessId}
          FOR UPDATE
        `;
        const current = await tx.employee.findFirst({
          where: { id: employeeId, businessId },
          select: { id: true, email: true, userId: true },
        });
        if (!current) return null;

        const currentNormalizedEmail = current.email?.trim().toLowerCase() ?? null;
        const emailChanged = currentNormalizedEmail !== normalizedEmail;
        if (emailChanged && current.userId) {
          throw new EmployeeInvitationError(
            "Employee email cannot be changed after the invitation is accepted. The linked account email must be changed by its user.",
            409,
          );
        }
        const updated = await tx.employee.updateMany({
          where: { id: employeeId, businessId },
          data,
        });
        if (updated.count === 0) return null;

        if (emailChanged) {
          await tx.employeeInvitation.updateMany({
            where: { businessId, employeeId, status: "PENDING" },
            data: {
              status: "REVOKED",
              revokedAt: new Date(),
              revokedByMembershipId: actor.membershipId,
            },
          });
        }
        return tx.employee.findFirst({ where: { id: employeeId, businessId } });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw employeeUniqueConflict(error);
      }
      throw error;
    }
  }

  try {
    const updated = await prisma.employee.updateMany({
      where: { id: employeeId, businessId },
      data,
    });
    if (updated.count === 0) return null;
    return prisma.employee.findFirst({ where: { id: employeeId, businessId } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw employeeUniqueConflict(error);
    }
    throw error;
  }
}

/** Deactivates the business-local profile and membership without deleting user or history. */
export async function deactivateEmployee(
  businessId: string,
  employeeId: string,
  actor: InvitationActor,
  database: PrismaClient = prisma,
) {
  if (actor.businessId !== businessId) {
    throw new EmployeeInvitationError("Employee not found", 404);
  }

  try {
    return await database.$transaction(async (tx) => {
    const actorMembership = await authorizeEmployeeInvitationActor(tx, actor);
    if (actorMembership && actorMembership.role !== "OWNER") {
      throw new EmployeeInvitationError("Only the business owner can deactivate employees", 403);
    }

    const lockedEmployee = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Employee"
      WHERE "id" = ${employeeId} AND "businessId" = ${businessId}
      FOR UPDATE
    `;
    if (lockedEmployee.length !== 1) throw new EmployeeInvitationError("Employee not found", 404);

    const employee = await tx.employee.findFirst({
      where: { id: employeeId, businessId },
      select: { id: true, userId: true, fullName: true, isActive: true },
    });
    if (!employee) throw new EmployeeInvitationError("Employee not found", 404);
    if (!employee.isActive) throw new EmployeeInvitationError("This employee is already inactive", 409);
    if (employee.userId === actor.userId) {
      throw new EmployeeInvitationError("You cannot deactivate your own employee profile", 409);
    }

    let targetMembership: { id: string; role: string; isActive: boolean } | null = null;
    if (employee.userId) {
      const lockedMembership = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Membership"
        WHERE "businessId" = ${businessId} AND "userId" = ${employee.userId}
        FOR UPDATE
      `;
      if (lockedMembership.length > 0) {
        targetMembership = await tx.membership.findFirst({
          where: { id: lockedMembership[0]!.id, businessId, userId: employee.userId },
          select: { id: true, role: true, isActive: true },
        });
      }
      if (targetMembership?.role === "OWNER") {
        throw new EmployeeInvitationError("The business owner cannot be deactivated from the employee directory", 409);
      }
    }

    const now = new Date();
    const employeeUpdate = await tx.employee.updateMany({
      where: { id: employeeId, businessId, isActive: true },
      data: { isActive: false },
    });
    if (employeeUpdate.count !== 1) throw new EmployeeInvitationError("The employee changed concurrently. Refresh and try again", 409);

    let invitationsRevoked = 0;
    if (targetMembership) {
      await tx.membership.updateMany({
        where: { id: targetMembership.id, businessId, userId: employee.userId!, isActive: true },
        data: { isActive: false },
      });
      await tx.session.updateMany({
        where: { membershipId: targetMembership.id, revokedAt: null },
        data: { revokedAt: now, rotatedToSessionId: null },
      });
    }
    const revoked = await tx.employeeInvitation.updateMany({
      where: { businessId, employeeId, status: "PENDING" },
      data: { status: "REVOKED", revokedAt: now, revokedByMembershipId: actor.membershipId },
    });
    invitationsRevoked = revoked.count;

    await tx.employeeAuditLog.create({
      data: {
        businessId,
        employeeId,
        actorUserId: actor.userId,
        actorMembershipId: actor.membershipId,
        actorNameSnapshot: actorMembership.user.fullName,
        action: "DEACTIVATED",
        previousValues: {
          employeeIsActive: true,
          membershipIsActive: targetMembership?.isActive ?? null,
        },
        newValues: {
          employeeIsActive: false,
          membershipIsActive: targetMembership ? false : null,
          pendingInvitationsRevoked: invitationsRevoked,
        },
        createdAt: now,
      },
    });

    return { id: employee.id, fullName: employee.fullName, isActive: false };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new EmployeeInvitationError("The employee record changed concurrently. Refresh and try again", 409);
    }
    throw error;
  }
}

/** Reactivates a business-local employee profile. Revoked sessions remain revoked. */
export async function reactivateEmployee(
  businessId: string,
  employeeId: string,
  actor: InvitationActor,
  database: PrismaClient = prisma,
) {
  if (actor.businessId !== businessId) {
    throw new EmployeeInvitationError("Employee not found", 404);
  }

  try {
    return await database.$transaction(async (tx) => {
      const actorMembership = await authorizeEmployeeInvitationActor(tx, actor);
      const lockedEmployee = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Employee"
        WHERE "id" = ${employeeId} AND "businessId" = ${businessId}
        FOR UPDATE
      `;
      if (lockedEmployee.length !== 1) throw new EmployeeInvitationError("Employee not found", 404);

      const employee = await tx.employee.findFirst({
        where: { id: employeeId, businessId },
        select: { id: true, userId: true, fullName: true, isActive: true },
      });
      if (!employee) throw new EmployeeInvitationError("Employee not found", 404);
      if (employee.isActive) throw new EmployeeInvitationError("This employee is already active", 409);
      if (employee.userId === actor.userId) {
        throw new EmployeeInvitationError("You cannot reactivate your own employee profile", 409);
      }

      let targetMembership: { id: string; role: string; isActive: boolean } | null = null;
      if (employee.userId) {
        const lockedMembership = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Membership"
          WHERE "businessId" = ${businessId} AND "userId" = ${employee.userId}
          FOR UPDATE
        `;
        if (lockedMembership.length > 0) {
          targetMembership = await tx.membership.findFirst({
            where: { id: lockedMembership[0]!.id, businessId, userId: employee.userId },
            select: { id: true, role: true, isActive: true },
          });
        }
        if (!targetMembership) {
          throw new EmployeeInvitationError("The linked business membership could not be found", 409);
        }
        if (targetMembership.role === "OWNER") {
          throw new EmployeeInvitationError("An owner membership cannot be restored from the employee directory", 409);
        }
        if (!targetMembership.isActive && actorMembership.role !== "OWNER") {
          throw new EmployeeInvitationError("Only the business owner can restore inactive business access", 403);
        }
      }

      const now = new Date();
      const employeeUpdate = await tx.employee.updateMany({
        where: { id: employeeId, businessId, isActive: false },
        data: { isActive: true },
      });
      if (employeeUpdate.count !== 1) {
        throw new EmployeeInvitationError("The employee record changed concurrently. Refresh and try again", 409);
      }

      if (targetMembership && !targetMembership.isActive) {
        const membershipUpdate = await tx.membership.updateMany({
          where: { id: targetMembership.id, businessId, userId: employee.userId!, isActive: false },
          data: { isActive: true },
        });
        if (membershipUpdate.count !== 1) {
          throw new EmployeeInvitationError("The business membership changed concurrently. Refresh and try again", 409);
        }
      }

      await tx.employeeAuditLog.create({
        data: {
          businessId,
          employeeId,
          actorUserId: actor.userId,
          actorMembershipId: actor.membershipId,
          actorNameSnapshot: actorMembership.user.fullName,
          action: "REACTIVATED",
          previousValues: {
            employeeIsActive: false,
            membershipIsActive: targetMembership?.isActive ?? null,
          },
          newValues: {
            employeeIsActive: true,
            membershipIsActive: targetMembership ? true : null,
            sessionsRestored: false,
          },
          createdAt: now,
        },
      });

      return { id: employee.id, fullName: employee.fullName, isActive: true };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new EmployeeInvitationError("The employee record changed concurrently. Refresh and try again", 409);
    }
    throw error;
  }
}

export async function getEmployees(businessId: string, includeSensitive: boolean) {
  return prisma.employee.findMany({
    where: { businessId },
    orderBy: { fullName: "asc" },
    ...(includeSensitive ? {} : {
      select: {
        id: true,
        fullName: true,
        employeeCode: true,
        jobTitle: true,
        isActive: true,
      },
    }),
  });
}
