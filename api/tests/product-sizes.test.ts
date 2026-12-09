import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import {
  addProductSizeMaterialRequirements,
  createProductSize,
  deleteProductSize,
  listProductSizes,
  normalizeProductSizeLabel,
  parseBomQuantity,
  updateProductSize,
} from "../src/modules/products/products.service.js";

function stub(target: object, key: string, value: (...args: never[]) => unknown) {
  const prior = Reflect.get(target, key);
  Reflect.set(target, key, value);
  return () => Reflect.set(target, key, prior);
}

test("product size labels are trimmed and normalized for duplicate detection", () => {
  assert.deepEqual(normalizeProductSizeLabel("  Xl "), { label: "Xl", normalizedLabel: "xl" });
  assert.throws(() => normalizeProductSizeLabel("  "), /label is required/);
  assert.throws(() => normalizeProductSizeLabel("x".repeat(81)), /80 characters/);
});

test("creates sizes scoped to the selected business and product", async (t) => {
  let createData: Record<string, unknown> | undefined;
  const tx = {
    product: { findFirst: async ({ where }: { where: Record<string, unknown> }) => where.businessId === "biz-a" && where.id === "product-a" ? { id: "product-a" } : null },
    productSize: { create: async ({ data }: { data: Record<string, unknown> }) => { createData = data; return data; } },
  };
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await createProductSize("biz-a", "product-a", { label: "  Medium ", sortOrder: 2 });
  assert.deepEqual(createData, { businessId: "biz-a", productId: "product-a", label: "Medium", normalizedLabel: "medium", sortOrder: 2 });
});

test("creation rejects products outside the authenticated business", async (t) => {
  let sizeCreated = false;
  const tx = {
    product: { findFirst: async () => null },
    productSize: { create: async () => { sizeCreated = true; return {}; } },
  };
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await assert.rejects(createProductSize("biz-a", "other-product", { label: "M" }), /Product not found for this business/);
  assert.equal(sizeCreated, false);
});

test("list returns no size data for a product owned by another business", async (t) => {
  const restore = stub(prisma.product, "findFirst", (async () => null) as never);
  t.after(restore);
  assert.equal(await listProductSizes("biz-a", "other-product"), null);
});

test("used sizes cannot be renamed", async (t) => {
  let updated = false;
  const tx = {
    product: { findFirst: async () => ({ id: "product-a" }) },
    $queryRaw: async () => [],
    productSize: { findFirst: async () => ({ id: "size-a", label: "M", normalizedLabel: "m" }), update: async () => { updated = true; return {}; } },
    orderItemSize: { findFirst: async () => ({ id: "order-size-a" }) },
  };
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await assert.rejects(updateProductSize("biz-a", "product-a", "size-a", { label: "Medium" }), /cannot be renamed/);
  assert.equal(updated, false);
});

test("used sizes cannot be deleted", async (t) => {
  let deleteCalled = false;
  const tx = {
    product: { findFirst: async () => ({ id: "product-a" }) },
    $queryRaw: async () => [],
    productSize: { findFirst: async () => ({ id: "size-a" }), delete: async () => { deleteCalled = true; } },
    orderItemSize: { findFirst: async () => ({ id: "order-size-a" }) },
    productSizeMaterialRequirement: { deleteMany: async () => ({ count: 0 }) },
  };
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await assert.rejects(deleteProductSize("biz-a", "product-a", "size-a"), /cannot be deleted/);
  assert.equal(deleteCalled, false);
});

test("size BOM addition validates positive three-decimal quantities and material ownership", async (t) => {
  assert.equal(parseBomQuantity("1.125").toFixed(3), "1.125");
  for (const value of ["0", "-1", "0.0001", "1.1234", 1.5]) assert.throws(() => parseBomQuantity(value));

  let created = false;
  const tx = {
    product: { findFirst: async () => ({ id: "product-a" }) },
    productSize: { findFirst: async () => ({ id: "size-a" }) },
    material: { findMany: async () => [] },
    productSizeMaterialRequirement: { create: async () => { created = true; return {}; } },
  };
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await assert.rejects(addProductSizeMaterialRequirements("biz-a", "product-a", "size-a", [
    { materialId: "material-other-business", quantityPerUnit: new Prisma.Decimal("1.125") },
  ]), /Active material not found for this business/);
  assert.equal(created, false);
});

test("duplicate normalized labels are left to the database unique constraint for race safety", async (t) => {
  const unique = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
  const tx = {
    product: { findFirst: async () => ({ id: "product-a" }) },
    productSize: { create: async () => { throw unique; } },
  };
  const restore = stub(prisma, "$transaction", (async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) as never);
  t.after(restore);
  await assert.rejects(createProductSize("biz-a", "product-a", { label: " m " }), (error: unknown) => error === unique);
});
