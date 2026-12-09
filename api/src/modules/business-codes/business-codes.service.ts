import type { BusinessCodeType, Prisma } from "../../../generated/prisma/client.js";

type Transaction = Prisma.TransactionClient;

/** Allocate a per-business, per-record-type number atomically inside its caller's transaction. */
export async function allocateBusinessCodeValue(
  tx: Transaction,
  businessId: string,
  codeType: BusinessCodeType,
): Promise<bigint> {
  await tx.$executeRaw`
    INSERT INTO "BusinessCodeSequence" ("businessId", "codeType", "lastValue")
    VALUES (${businessId}, ${codeType}::"BusinessCodeType", 0)
    ON CONFLICT ("businessId", "codeType") DO NOTHING
  `;
  const rows = await tx.$queryRaw<Array<{ lastValue: bigint }>>`
    UPDATE "BusinessCodeSequence"
    SET "lastValue" = "lastValue" + 1
    WHERE "businessId" = ${businessId} AND "codeType" = ${codeType}::"BusinessCodeType"
    RETURNING "lastValue"
  `;
  const value = rows[0]?.lastValue;
  if (typeof value !== "bigint" || value < 1n) {
    throw new Error(`Could not allocate ${codeType.toLowerCase()} code`);
  }
  return value;
}

export function formatBusinessCode(prefix: string, sequence: bigint): string {
  return `${prefix}-${sequence.toString().padStart(4, "0")}`;
}

export async function nextBusinessCode(
  tx: Transaction,
  businessId: string,
  codeType: BusinessCodeType,
  prefix: string,
  isCodeTaken?: (code: string) => Promise<boolean>,
): Promise<string> {
  // Preserved legacy values may use the same prefix but not participate in the
  // new counter. Skip any exact collision while retaining the unique index as
  // the final integrity guard.
  for (let attempt = 0; attempt < 10_000; attempt++) {
    const value = await allocateBusinessCodeValue(tx, businessId, codeType);
    const code = formatBusinessCode(prefix, value);
    if (!isCodeTaken || !(await isCodeTaken(code))) return code;
  }
  throw new Error(`Could not find an unused ${codeType.toLowerCase()} code`);
}
