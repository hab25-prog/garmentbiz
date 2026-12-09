import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  clearInventoryOperationRetry,
  prepareInventoryOperationRetry,
  readPendingInventoryOperations,
  type InventoryOperationRequestIdentity,
} from "../src/features/inventory/utils/inventory-operation-retry.js";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

function setSessionStorage(t: TestContext, storage: Storage | null) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  if (storage === null) {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("storage disabled"); } });
  } else {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage });
  }
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  });
}

const receipt = (overrides: Partial<InventoryOperationRequestIdentity> = {}): InventoryOperationRequestIdentity => ({
  operationType: "MANUAL_RECEIPT",
  materialId: "material-1",
  quantity: "2.000",
  reason: "opening balance",
  reference: "ref-1",
  unitCost: "12.50",
  supplierId: "supplier-1",
  ...overrides,
});

test("same normalized request reuses its persisted key", async (t) => {
  setSessionStorage(t, new MemoryStorage());
  const first = await prepareInventoryOperationRetry("business-1", receipt());
  const retry = await prepareInventoryOperationRetry("business-1", receipt({ quantity: "2", reason: " opening balance " }));
  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  if (!first.ok || !retry.ok) return;
  assert.equal(retry.reused, true);
  assert.equal(retry.pending.key, first.pending.key);
});

test("changed request fields and operation types receive different keys", async (t) => {
  setSessionStorage(t, new MemoryStorage());
  const first = await prepareInventoryOperationRetry("business-1", receipt());
  const changes: InventoryOperationRequestIdentity[] = [
    receipt({ quantity: "3" }),
    receipt({ materialId: "material-2" }),
    { operationType: "ISSUE", materialId: "material-1", quantity: "2", reason: "opening balance", reference: "ref-1" },
    receipt({ reason: "different reason" }),
    receipt({ reference: "different reference" }),
  ];
  assert.equal(first.ok, true);
  if (!first.ok) return;
  for (const changed of changes) {
    const result = await prepareInventoryOperationRetry("business-1", changed);
    assert.equal(result.ok, true);
    if (result.ok) assert.notEqual(result.pending.key, first.pending.key);
  }
});

test("receipt fingerprint distinguishes unit cost and supplier", async (t) => {
  setSessionStorage(t, new MemoryStorage());
  const first = await prepareInventoryOperationRetry("business-1", receipt());
  const costChange = await prepareInventoryOperationRetry("business-1", receipt({ unitCost: "12.51" }));
  const supplierChange = await prepareInventoryOperationRetry("business-1", receipt({ supplierId: "supplier-2" }));
  assert.equal(first.ok && costChange.ok && supplierChange.ok, true);
  if (first.ok && costChange.ok && supplierChange.ok) {
    assert.notEqual(first.pending.key, costChange.pending.key);
    assert.notEqual(first.pending.key, supplierChange.pending.key);
  }
});

test("unit IDs participate in identity and normalize missing, blank, and whitespace values", async (t) => {
  setSessionStorage(t, new MemoryStorage());
  const base = receipt({ unitId: " unit-1 " });
  const first = await prepareInventoryOperationRetry("business-1", base);
  const same = await prepareInventoryOperationRetry("business-1", receipt({ unitId: "unit-1" }));
  const other = await prepareInventoryOperationRetry("business-1", receipt({ unitId: "unit-2" }));
  assert.equal(first.ok && same.ok && other.ok, true);
  if (first.ok && same.ok && other.ok) {
    assert.equal(same.pending.key, first.pending.key);
    assert.notEqual(other.pending.key, first.pending.key);
  }

  const noUnit = await prepareInventoryOperationRetry("business-1", receipt());
  const blankUnit = await prepareInventoryOperationRetry("business-1", receipt({ unitId: "   " }));
  assert.equal(noUnit.ok && blankUnit.ok, true);
  if (noUnit.ok && blankUnit.ok) assert.equal(noUnit.pending.key, blankUnit.pending.key);
});

test("each operation type fingerprints its unit; returns always normalize unit to null", async (t) => {
  setSessionStorage(t, new MemoryStorage());
  const requests: InventoryOperationRequestIdentity[] = [
    receipt({ unitId: "unit-1" }),
    { operationType: "ISSUE", materialId: "material-1", quantity: "2", reason: "issue", unitId: "unit-1" },
    { operationType: "WASTE", materialId: "material-1", quantity: "2", reason: "waste", unitId: "unit-1" },
    { operationType: "ADJUSTMENT_IN", materialId: "material-1", quantity: "2", reason: "adjust", unitCost: "1.00", unitId: "unit-1" },
    { operationType: "ADJUSTMENT_OUT", materialId: "material-1", quantity: "2", reason: "adjust", unitId: "unit-1" },
  ];
  for (const request of requests) {
    const first = await prepareInventoryOperationRetry("business-1", request);
    const changedUnit = await prepareInventoryOperationRetry("business-1", { ...request, unitId: "unit-2" });
    assert.equal(first.ok && changedUnit.ok, true, request.operationType);
    if (first.ok && changedUnit.ok) assert.notEqual(first.pending.key, changedUnit.pending.key, request.operationType);
  }

  const returnRequest: InventoryOperationRequestIdentity = {
    operationType: "RETURN", issueOperationId: "issue-1", quantity: "1", reason: "unused", unitId: "unit-1",
  };
  const returned = await prepareInventoryOperationRetry("business-1", returnRequest);
  const returnedWithoutUnit = await prepareInventoryOperationRetry("business-1", { ...returnRequest, unitId: null });
  assert.equal(returned.ok && returnedWithoutUnit.ok, true);
  if (returned.ok && returnedWithoutUnit.ok) assert.equal(returned.pending.key, returnedWithoutUnit.pending.key);
});

test("a matching legacy v1 retry record is reused and cleared only after success", async (t) => {
  const storage = new MemoryStorage();
  setSessionStorage(t, storage);
  const request = receipt();
  const oldCanonical = JSON.stringify({
    version: 1,
    businessId: "business-1",
    operationType: "MANUAL_RECEIPT",
    materialId: "material-1",
    quantity: "2.000",
    reason: "opening balance",
    reference: "ref-1",
    unitCost: "12.50",
    supplierId: "supplier-1",
    issueOperationId: null,
  });
  const oldDigest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(oldCanonical));
  const oldFingerprint = Array.from(new Uint8Array(oldDigest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const legacyRecord = { fingerprint: oldFingerprint, key: "a35e045f-4f27-4d43-90ad-5740fdc77917", version: 1 };
  storage.setItem("garmentbiz:inventory-operation-retry:v1:business-1", JSON.stringify([legacyRecord]));

  const retry = await prepareInventoryOperationRetry("business-1", request);
  assert.deepEqual(retry, { ok: true, pending: legacyRecord, reused: true });
  assert.equal(clearInventoryOperationRetry("business-1", oldFingerprint, legacyRecord.key, 1), true);
  assert.equal(storage.getItem("garmentbiz:inventory-operation-retry:v1:business-1"), null);
});

test("unmatched legacy v1 records remain available alongside new requests", async (t) => {
  const storage = new MemoryStorage();
  setSessionStorage(t, storage);
  const oldRecord = { fingerprint: "a".repeat(64), key: "a35e045f-4f27-4d43-90ad-5740fdc77917", version: 1 };
  storage.setItem("garmentbiz:inventory-operation-retry:v1:business-1", JSON.stringify([oldRecord]));

  const current = await prepareInventoryOperationRetry("business-1", receipt({ quantity: "8" }));
  const allPending = readPendingInventoryOperations("business-1");
  assert.equal(current.ok, true);
  assert.equal(allPending.ok, true);
  if (current.ok && allPending.ok) {
    assert.notEqual(current.pending.key, oldRecord.key);
    assert.deepEqual(allPending.pending.find((record) => record.version === 1), oldRecord);
    assert.equal(allPending.pending.some((record) => record.key === current.pending.key && record.version === 2), true);
  }
});

test("return fingerprint includes the original issue operation", async (t) => {
  setSessionStorage(t, new MemoryStorage());
  const base: InventoryOperationRequestIdentity = { operationType: "RETURN", issueOperationId: "issue-1", quantity: "1", reason: "unused" };
  const first = await prepareInventoryOperationRetry("business-1", base);
  const changedIssue = await prepareInventoryOperationRetry("business-1", { ...base, issueOperationId: "issue-2" });
  assert.equal(first.ok && changedIssue.ok, true);
  if (first.ok && changedIssue.ok) assert.notEqual(first.pending.key, changedIssue.pending.key);
});

test("multiple unresolved records survive and success clears only its matching record", async (t) => {
  const storage = new MemoryStorage();
  setSessionStorage(t, storage);
  const requestA = await prepareInventoryOperationRetry("business-1", receipt());
  const requestB = await prepareInventoryOperationRetry("business-1", receipt({ quantity: "4" }));
  assert.equal(requestA.ok && requestB.ok, true);
  if (!requestA.ok || !requestB.ok) return;

  // No clear is called after a failed/uncertain request, so its key remains available.
  const retryA = await prepareInventoryOperationRetry("business-1", receipt());
  assert.equal(retryA.ok && retryA.pending.key, requestA.pending.key);
  assert.equal(clearInventoryOperationRetry("business-1", requestA.pending.fingerprint, requestA.pending.key), true);
  const remaining = readPendingInventoryOperations("business-1");
  assert.equal(remaining.ok, true);
  if (remaining.ok) assert.deepEqual(remaining.pending, [requestB.pending]);
  assert.ok(storage.length > 0);
});

test("failed retry-record cleanup reports failure and preserves the record", async (t) => {
  const storage = new MemoryStorage();
  setSessionStorage(t, storage);
  const prepared = await prepareInventoryOperationRetry("business-1", receipt());
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;

  storage.removeItem = () => { throw new Error("storage cleanup blocked"); };
  assert.equal(clearInventoryOperationRetry("business-1", prepared.pending.fingerprint, prepared.pending.key), false);
  const pending = readPendingInventoryOperations("business-1");
  assert.equal(pending.ok, true);
  if (pending.ok) assert.deepEqual(pending.pending, [prepared.pending]);
});

test("business-specific storage prevents keys from crossing businesses", async (t) => {
  setSessionStorage(t, new MemoryStorage());
  const first = await prepareInventoryOperationRetry("business-1", receipt());
  const otherBusiness = await prepareInventoryOperationRetry("business-2", receipt());
  assert.equal(first.ok && otherBusiness.ok, true);
  if (first.ok && otherBusiness.ok) assert.notEqual(first.pending.key, otherBusiness.pending.key);
  const firstBusinessRecords = readPendingInventoryOperations("business-1");
  const secondBusinessRecords = readPendingInventoryOperations("business-2");
  assert.equal(firstBusinessRecords.ok && firstBusinessRecords.pending.length, 1);
  assert.equal(secondBusinessRecords.ok && secondBusinessRecords.pending.length, 1);
});

test("storage errors and malformed data prevent submission", async (t) => {
  setSessionStorage(t, null);
  assert.deepEqual(await prepareInventoryOperationRetry("business-1", receipt()), { ok: false, error: "storage-unavailable" });

  const storage = new MemoryStorage();
  setSessionStorage(t, storage);
  storage.setItem("garmentbiz:inventory-operation-retry:v1:business-1", "not-json");
  assert.deepEqual(await prepareInventoryOperationRetry("business-1", receipt()), { ok: false, error: "malformed-storage" });

  const blockedStorage = new MemoryStorage();
  blockedStorage.setItem = () => { throw new Error("quota exceeded"); };
  setSessionStorage(t, blockedStorage);
  assert.deepEqual(await prepareInventoryOperationRetry("business-2", receipt()), { ok: false, error: "storage-unavailable" });
});

test("stored records contain only the key, fingerprint, and version", async (t) => {
  const storage = new MemoryStorage();
  setSessionStorage(t, storage);
  const result = await prepareInventoryOperationRetry("business-1", receipt());
  assert.equal(result.ok, true);
  const serialized = storage.getItem("garmentbiz:inventory-operation-retry:v2:business-1") ?? "";
  assert.equal(serialized.includes("opening balance"), false);
  assert.equal(serialized.includes("12.50"), false);
  assert.equal(serialized.includes("supplier-1"), false);
  const records = JSON.parse(serialized) as Array<Record<string, unknown>>;
  assert.deepEqual(Object.keys(records[0] ?? {}).sort(), ["fingerprint", "key", "version"]);
});
