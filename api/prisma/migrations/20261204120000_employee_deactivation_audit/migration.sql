CREATE TYPE "EmployeeAuditAction" AS ENUM ('DEACTIVATED');

CREATE TABLE "EmployeeAuditLog" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorMembershipId" TEXT NOT NULL,
    "actorNameSnapshot" TEXT NOT NULL,
    "action" "EmployeeAuditAction" NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmployeeAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EmployeeAuditLog_businessId_employeeId_createdAt_idx"
    ON "EmployeeAuditLog"("businessId", "employeeId", "createdAt");
CREATE INDEX "EmployeeAuditLog_actorMembershipId_createdAt_idx"
    ON "EmployeeAuditLog"("actorMembershipId", "createdAt");
CREATE INDEX "EmployeeAuditLog_actorUserId_createdAt_idx"
    ON "EmployeeAuditLog"("actorUserId", "createdAt");

ALTER TABLE "EmployeeAuditLog"
    ADD CONSTRAINT "EmployeeAuditLog_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeAuditLog"
    ADD CONSTRAINT "EmployeeAuditLog_businessId_employeeId_fkey"
    FOREIGN KEY ("businessId", "employeeId") REFERENCES "Employee"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeAuditLog"
    ADD CONSTRAINT "EmployeeAuditLog_actorUserId_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeAuditLog"
    ADD CONSTRAINT "EmployeeAuditLog_businessId_actorMembershipId_actorUserId_fkey"
    FOREIGN KEY ("businessId", "actorMembershipId", "actorUserId")
    REFERENCES "Membership"("businessId", "id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;
