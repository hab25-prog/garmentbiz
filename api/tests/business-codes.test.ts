import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prisma } from "../generated/prisma/client.js";
import { nextBusinessCode } from "../src/modules/business-codes/business-codes.service.js";

function mockTransaction(initial: Record<string, bigint> = {}) {
  const counters = new Map(Object.entries(initial));
  const tx = {
    $executeRaw: async (_strings: TemplateStringsArray, businessId: string, type: string) => {
      const key = `${businessId}:${type}`;
      if (!counters.has(key)) counters.set(key, 0n);
      return 1;
    },
    $queryRaw: async (_strings: TemplateStringsArray, businessId: string, type: string) => {
      const key = `${businessId}:${type}`;
      const next = (counters.get(key) ?? 0n) + 1n;
      counters.set(key, next);
      return [{ lastValue: next }];
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, counters };
}

test("business code allocation applies prefixes and continues existing counters", async () => {
  const { tx } = mockTransaction({ "biz-a:CUSTOMER": 41n });
  assert.equal(await nextBusinessCode(tx, "biz-a", "CUSTOMER", "CUS"), "CUS-0042");
  assert.equal(await nextBusinessCode(tx, "biz-a", "CUSTOMER", "CUS"), "CUS-0043");
});

test("business and code types have independent sequences", async () => {
  const { tx } = mockTransaction();
  const results = await Promise.all([
    nextBusinessCode(tx, "biz-a", "CUSTOMER", "CUS"),
    nextBusinessCode(tx, "biz-b", "CUSTOMER", "CUS"),
    nextBusinessCode(tx, "biz-a", "SUPPLIER", "SUP"),
  ]);
  assert.deepEqual(results, ["CUS-0001", "CUS-0001", "SUP-0001"]);
});

test("padding expands beyond four digits", async () => {
  const { tx } = mockTransaction({ "biz-a:PRODUCT": 9999n });
  assert.equal(await nextBusinessCode(tx, "biz-a", "PRODUCT", "PRD"), "PRD-10000");
});
