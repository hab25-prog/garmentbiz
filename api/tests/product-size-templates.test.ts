import assert from "node:assert/strict";
import { test } from "node:test";
import { prisma } from "../src/database/prisma.js";
import { applyProductSizeTemplateController } from "../src/modules/products/products.controller.js";
import {
  applyProductSizeTemplate,
  listProductSizeTemplates,
} from "../src/modules/products/products.service.js";

function stub(target: object, key: string, value: (...args: never[]) => unknown) {
  const prior = Reflect.get(target, key);
  Reflect.set(target, key, value);
  return () => Reflect.set(target, key, prior);
}

function templateTx(options: {
  productExists?: boolean;
  entries?: Array<{ id: string; label: string; normalizedLabel: string; sortOrder: number }>;
  existingSizes?: Array<{ id: string; normalizedLabel: string; isActive: boolean }>;
  create?: (data: Record<string, unknown>) => Promise<Record<string, unknown>>;
}) {
  const created: Record<string, unknown>[] = [];
  const tx = {
    $queryRaw: async () => options.productExists === false ? [] : [{ id: "product-a" }],
    productSizeTemplate: { findUnique: async () => ({ id: "template-a" }) },
    productSizeTemplateEntry: { findMany: async () => options.entries ?? [] },
    productSize: {
      findMany: async () => options.existingSizes ?? [],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return options.create ? options.create(data) : { id: `size-${created.length}`, ...data };
      },
    },
  };
  return { tx, created };
}

const twoEntries = [
  { id: "entry-s", label: "S", normalizedLabel: "s", sortOrder: 2 },
  { id: "entry-m", label: "M", normalizedLabel: "m", sortOrder: 3 },
];

test("lists global templates and requests stable template and entry ordering", async (t) => {
  let query: Record<string, unknown> | undefined;
  const restore = stub(prisma.productSizeTemplate, "findMany", (async (args: Record<string, unknown>) => {
    query = args;
    return [{ code: "ADULT_ALPHA", entries: [{ label: "XS" }, { label: "S" }] }];
  }) as never);
  t.after(restore);
  const result = await listProductSizeTemplates();
  assert.equal(result[0]?.code, "ADULT_ALPHA");
  assert.deepEqual(query, {
    include: { entries: { orderBy: [{ sortOrder: "asc" }, { normalizedLabel: "asc" }] } },
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
});

test("applies selected template entries as product-scoped sizes", async (t) => {
  const { tx, created } = templateTx({ entries: twoEntries });
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);

  const result = await applyProductSizeTemplate("biz-a", "product-a", "template-a", ["entry-s", "entry-m"]);
  assert.equal(result.created.length, 2);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(created.map(({ businessId, productId, label, normalizedLabel, sortOrder }) => ({ businessId, productId, label, normalizedLabel, sortOrder })), [
    { businessId: "biz-a", productId: "product-a", label: "S", normalizedLabel: "s", sortOrder: 2 },
    { businessId: "biz-a", productId: "product-a", label: "M", normalizedLabel: "m", sortOrder: 3 },
  ]);
});

test("rejects entry IDs that are not part of the selected template", async (t) => {
  const { tx, created } = templateTx({ entries: [twoEntries[0]!] });
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await assert.rejects(applyProductSizeTemplate("biz-a", "product-a", "template-a", ["entry-s", "foreign-entry"]), /do not belong to this size template/);
  assert.equal(created.length, 0);
});

test("rejects duplicate template entry IDs before opening a transaction", async (t) => {
  let transactionStarted = false;
  const restore = stub(prisma, "$transaction", (async () => { transactionStarted = true; return {}; }) as never);
  t.after(restore);
  await assert.rejects(applyProductSizeTemplate("biz-a", "product-a", "template-a", ["entry-s", "entry-s"]), /Duplicate template entry IDs/);
  assert.equal(transactionStarted, false);
});

test("skips existing labels including inactive sizes without reactivating them", async (t) => {
  const { tx, created } = templateTx({
    entries: twoEntries,
    existingSizes: [
      { id: "existing-s", normalizedLabel: "s", isActive: true },
      { id: "inactive-m", normalizedLabel: "m", isActive: false },
    ],
  });
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);

  const result = await applyProductSizeTemplate("biz-a", "product-a", "template-a", ["entry-s", "entry-m"]);
  assert.equal(created.length, 0);
  assert.deepEqual(result.skipped, [
    { templateEntryId: "entry-s", label: "S", existingSizeId: "existing-s", reason: "already_configured" },
    { templateEntryId: "entry-m", label: "M", existingSizeId: "inactive-m", reason: "inactive_size" },
  ]);
});

test("rejects a product outside the authenticated business scope", async (t) => {
  const { tx, created } = templateTx({ productExists: false, entries: twoEntries });
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await assert.rejects(applyProductSizeTemplate("biz-a", "other-business-product", "template-a", ["entry-s"]), /Product not found for this business/);
  assert.equal(created.length, 0);
});

test("does not commit partially created sizes when a later insert fails", async (t) => {
  const { tx } = templateTx({
    entries: twoEntries,
    create: async (data) => {
      if (data.label === "M") throw new Error("simulated insert failure");
      return { id: "pending-size", ...data };
    },
  });
  const committed: Record<string, unknown>[] = [];
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => {
    const result = await cb(tx) as { created: Record<string, unknown>[] };
    committed.push(...result.created);
    return result;
  }) as never);
  t.after(restore);
  await assert.rejects(applyProductSizeTemplate("biz-a", "product-a", "template-a", ["entry-s", "entry-m"]), /simulated insert failure/);
  assert.deepEqual(committed, []);
});

test("template apply controller reads templateId and entryIds from the documented request body", async (t) => {
  let selectedTemplateId = "";
  const tx = {
    $queryRaw: async () => [{ id: "product-a" }],
    productSizeTemplate: { findUnique: async ({ where }: { where: { id: string } }) => { selectedTemplateId = where.id; return { id: where.id }; } },
    productSizeTemplateEntry: { findMany: async () => [{ id: "entry-s", label: "S", normalizedLabel: "s", sortOrder: 1 }] },
    productSize: { findMany: async () => [], create: async ({ data }: { data: Record<string, unknown> }) => ({ id: "created-size", ...data }) },
  };
  const restore = stub(prisma, "$transaction", (async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restore);

  let statusCode = 0;
  let responseBody: Record<string, unknown> | undefined;
  const req = {
    businessPrincipal: { businessId: "biz-a" },
    params: { productId: "product-a" },
    body: { templateId: "template-a", entryIds: ["entry-s"] },
  } as never;
  const res = {
    status(code: number) { statusCode = code; return this; },
    json(body: Record<string, unknown>) { responseBody = body; return this; },
  } as never;

  await applyProductSizeTemplateController(req, res);
  assert.equal(statusCode, 201);
  assert.equal(selectedTemplateId, "template-a");
  assert.equal(responseBody?.success, true);
  assert.deepEqual((responseBody?.data as { created: unknown[] }).created.length, 1);
});

test("concurrent applications serialize on the product lock and create each label once", async (t) => {
  const sizes: Array<{ id: string; normalizedLabel: string; isActive: boolean }> = [];
  const tx = {
    $queryRaw: async () => [{ id: "product-a" }],
    productSizeTemplate: { findUnique: async () => ({ id: "template-a" }) },
    productSizeTemplateEntry: { findMany: async () => twoEntries },
    productSize: {
      findMany: async () => [...sizes],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const size = { id: `size-${sizes.length + 1}`, normalizedLabel: data.normalizedLabel as string, isActive: true };
        sizes.push(size);
        return { ...data, ...size };
      },
    },
  };
  let tail = Promise.resolve();
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => {
    const prior = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await prior;
    try { return await cb(tx); } finally { release(); }
  }) as never);
  t.after(restore);

  const results = await Promise.all([
    applyProductSizeTemplate("biz-a", "product-a", "template-a", ["entry-s", "entry-m"]),
    applyProductSizeTemplate("biz-a", "product-a", "template-a", ["entry-s", "entry-m"]),
  ]);
  assert.equal(sizes.length, 2);
  assert.deepEqual(results.map((result) => result.created.length).sort(), [0, 2]);
  assert.deepEqual(results.map((result) => result.skipped.length).sort(), [0, 2]);
});
