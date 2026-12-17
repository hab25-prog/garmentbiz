import assert from "node:assert/strict";
import test from "node:test";
import { clearProductionMaterialRetry, prepareProductionMaterialRetry, readPendingProductionMaterialRequests } from "./production-material-retry.ts";
import { reconciliationDeltasWithinAvailable, remainingMaterialQuantity } from "./batch-sizing.ts";

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

test("same issue payload reuses its saved key and successful confirmation clears it", () => {
  const storage = new MemoryStorage();
  const payload = { kind: "issue", materialId: "mat-1", quantity: "2.000", notes: "" };
  const first = prepareProductionMaterialRetry("batch-1", payload, storage);
  const retry = prepareProductionMaterialRetry("batch-1", payload, storage);
  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  if (first.ok && retry.ok) {
    assert.equal(first.reused, false);
    assert.equal(retry.reused, true);
    assert.equal(retry.request.key, first.request.key);
    assert.equal(clearProductionMaterialRetry("batch-1", first.request.key, storage), true);
  }
  assert.deepEqual(readPendingProductionMaterialRequests("batch-1", storage), { ok: true, requests: [] });
});

test("changed payload receives a distinct key without discarding the unresolved request", () => {
  const storage = new MemoryStorage();
  const first = prepareProductionMaterialRetry("batch-1", { kind: "issue", materialId: "mat-1", quantity: "2", notes: "" }, storage);
  const changed = prepareProductionMaterialRetry("batch-1", { kind: "issue", materialId: "mat-1", quantity: "3", notes: "" }, storage);
  assert.equal(first.ok && changed.ok && first.request.key !== changed.request.key, true);
  const pending = readPendingProductionMaterialRequests("batch-1", storage);
  assert.equal(pending.ok && pending.requests.length, 2);
});

test("changing material or operation identity cannot reuse a pending key", () => {
  const storage = new MemoryStorage();
  const original = prepareProductionMaterialRetry("batch-1", { kind: "issue", materialId: "mat-1", quantity: "2", notes: "" }, storage);
  const changedMaterial = prepareProductionMaterialRetry("batch-1", { kind: "issue", materialId: "mat-2", quantity: "2", notes: "" }, storage);
  const reconciliation = prepareProductionMaterialRetry("batch-1", { kind: "reconciliation", usageId: "issue-1", consumedQuantity: "2", returnedQuantity: "0", wastedQuantity: "0", notes: "" }, storage);
  assert.equal(original.ok && changedMaterial.ok && original.request.key !== changedMaterial.request.key, true);
  assert.equal(changedMaterial.ok && reconciliation.ok && changedMaterial.request.key !== reconciliation.request.key, true);
  const pending = readPendingProductionMaterialRequests("batch-1", storage);
  assert.equal(pending.ok && pending.requests.length, 3);
});

test("reconciliation payload retries keep the same key", () => {
  const storage = new MemoryStorage();
  const payload = { kind: "reconciliation", usageId: "issue-1", consumedQuantity: "1", returnedQuantity: "0", wastedQuantity: "0", notes: "" };
  const first = prepareProductionMaterialRetry("batch-1", payload, storage);
  const retry = prepareProductionMaterialRetry("batch-1", payload, storage);
  assert.equal(first.ok && retry.ok && first.request.key === retry.request.key && retry.reused, true);
});

test("incremental reconciliation validation uses exact three-place quantities and held totals", () => {
  assert.equal(reconciliationDeltasWithinAvailable("1.000", "0.250", "0.250", "0.500"), true);
  assert.equal(reconciliationDeltasWithinAvailable("1.000", "0.501", "0.250", "0.250"), false);
  assert.equal(reconciliationDeltasWithinAvailable("1.000", "0", "0", "0"), false);
  assert.equal(reconciliationDeltasWithinAvailable("1.000", "0.0001", "0", "0"), false);
  assert.equal(remainingMaterialQuantity("6", "3", "2", "1"), "0.000");
  assert.equal(remainingMaterialQuantity("6", "2", "1", "1"), "2.000");
});
