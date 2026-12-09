import type { OperationType } from "../types/inventory.types";

export interface InventoryOperationRequestIdentity {
  operationType: OperationType;
  materialId?: string;
  quantity: string;
  reason: string;
  reference?: string;
  unitCost?: string;
  supplierId?: string;
  issueOperationId?: string;
  unitId?: string | null;
}

export interface PendingInventoryOperation {
  fingerprint: string;
  key: string;
  version: 1 | 2;
}

export type InventoryRetryError =
  | "invalid-business"
  | "invalid-request"
  | "storage-unavailable"
  | "malformed-storage"
  | "secure-crypto-unavailable";

export type PrepareInventoryRetryResult =
  | { ok: true; pending: PendingInventoryOperation; reused: boolean }
  | { ok: false; error: InventoryRetryError };

const STORAGE_PREFIX_V1 = "garmentbiz:inventory-operation-retry:v1:";
const STORAGE_PREFIX_V2 = "garmentbiz:inventory-operation-retry:v2:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/i;
const QUANTITY_PATTERN = /^\d+(?:\.\d{1,3})?$/;
const COST_PATTERN = /^\d+(?:\.\d{1,2})?$/;

function getStorage(): Storage | null {
  try {
    return globalThis.sessionStorage;
  } catch {
    return null;
  }
}

function storageKey(prefix: string, businessId: string): string {
  return `${prefix}${encodeURIComponent(businessId)}`;
}

function normalizeDecimal(value: string, scale: number, pattern: RegExp): string | null {
  const trimmed = value.trim();
  if (!pattern.test(trimmed)) return null;
  const [rawWhole, rawFraction = ""] = trimmed.split(".");
  const whole = rawWhole.replace(/^0+(?=\d)/, "");
  return `${whole}.${rawFraction.padEnd(scale, "0")}`;
}

function normalizeOptional(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function normalizeUnitId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  return value.trim() || null;
}

interface NormalizedRequest {
  operationType: OperationType;
  materialId: string | null;
  quantity: string;
  reason: string;
  reference: string | null;
  unitCost: string | null;
  supplierId: string | null;
  issueOperationId: string | null;
  unitId: string | null;
}

function normalizedRequest(input: InventoryOperationRequestIdentity): NormalizedRequest | null {
  const quantity = normalizeDecimal(input.quantity, 3, QUANTITY_PATTERN);
  const reason = input.reason.trim();
  if (!quantity || /^0+\.0{3}$/.test(quantity) || !reason) return null;

  const hasUnitCost = input.operationType === "MANUAL_RECEIPT" || input.operationType === "ADJUSTMENT_IN";
  const unitCost = hasUnitCost ? normalizeDecimal(input.unitCost ?? "", 2, COST_PATTERN) : null;
  if (hasUnitCost && (!unitCost || /^0+\.0{2}$/.test(unitCost))) return null;

  const isReturn = input.operationType === "RETURN";
  const materialId = isReturn ? null : input.materialId?.trim() || null;
  const issueOperationId = isReturn ? input.issueOperationId?.trim() || null : null;
  const supplierId = input.operationType === "MANUAL_RECEIPT" ? normalizeOptional(input.supplierId) : null;
  const reference = normalizeOptional(input.reference);
  const unitId = isReturn ? null : normalizeUnitId(input.unitId);

  if ((!isReturn && !materialId) || (isReturn && !issueOperationId)) return null;

  return {
    operationType: input.operationType,
    materialId,
    quantity,
    reason,
    reference,
    unitCost,
    supplierId,
    issueOperationId,
    unitId,
  };
}

function canonicalRequestV2(businessId: string, request: NormalizedRequest): string {
  return JSON.stringify({ version: 2, businessId, ...request });
}

/** Reproduces the exact v1 field set so unresolved v1 keys remain reusable. */
function canonicalRequestV1(businessId: string, request: NormalizedRequest): string {
  return JSON.stringify({
    version: 1,
    businessId,
    operationType: request.operationType,
    materialId: request.materialId,
    quantity: request.quantity,
    reason: request.reason,
    reference: request.reference,
    unitCost: request.unitCost,
    supplierId: request.supplierId,
    issueOperationId: request.issueOperationId,
  });
}

async function fingerprint(canonical: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  try {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

function createKey(): string | null {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    if (!globalThis.crypto?.getRandomValues) return null;
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  } catch {
    return null;
  }
}

function isPendingRecord(value: unknown, version: 1 | 2): value is PendingInventoryOperation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 3 &&
    record.version === version &&
    typeof record.key === "string" && UUID_PATTERN.test(record.key) &&
    typeof record.fingerprint === "string" && FINGERPRINT_PATTERN.test(record.fingerprint);
}

function parseRecords(raw: string, version: 1 | 2): PendingInventoryOperation[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((record) => isPendingRecord(record, version))) return null;
    const records = parsed as PendingInventoryOperation[];
    const keys = new Set(records.map((record) => record.key));
    const fingerprints = new Set(records.map((record) => record.fingerprint));
    return keys.size === records.length && fingerprints.size === records.length ? records : null;
  } catch {
    return null;
  }
}

function loadRecords(store: Storage, businessId: string, version: 1 | 2): PendingInventoryOperation[] | null {
  const prefix = version === 1 ? STORAGE_PREFIX_V1 : STORAGE_PREFIX_V2;
  const raw = store.getItem(storageKey(prefix, businessId));
  return raw === null ? [] : parseRecords(raw, version);
}

export async function prepareInventoryOperationRetry(
  businessId: string,
  input: InventoryOperationRequestIdentity,
): Promise<PrepareInventoryRetryResult> {
  if (typeof businessId !== "string" || !businessId.trim()) return { ok: false, error: "invalid-business" };
  const request = normalizedRequest(input);
  if (!request) return { ok: false, error: "invalid-request" };
  const requestFingerprint = await fingerprint(canonicalRequestV2(businessId, request));
  const legacyFingerprint = await fingerprint(canonicalRequestV1(businessId, request));
  if (!requestFingerprint || !legacyFingerprint) return { ok: false, error: "secure-crypto-unavailable" };
  const store = getStorage();
  if (!store) return { ok: false, error: "storage-unavailable" };

  try {
    const legacyPending = loadRecords(store, businessId, 1);
    const pending = loadRecords(store, businessId, 2);
    if (!legacyPending || !pending) return { ok: false, error: "malformed-storage" };

    const existing = pending.find((record) => record.fingerprint === requestFingerprint);
    if (existing) return { ok: true, pending: existing, reused: true };

    // V1 did not include unitId. The existing v1 page sent no unitId, which the
    // backend normalized to null, so a matching legacy request is safe to reuse
    // only when this request also has no selected unit.
    if (request.unitId === null) {
      const legacy = legacyPending.find((record) => record.fingerprint === legacyFingerprint);
      if (legacy) return { ok: true, pending: legacy, reused: true };
    }

    const operationKey = createKey();
    if (!operationKey) return { ok: false, error: "secure-crypto-unavailable" };
    const record: PendingInventoryOperation = { fingerprint: requestFingerprint, key: operationKey, version: 2 };
    const next = [...pending, record];
    store.setItem(storageKey(STORAGE_PREFIX_V2, businessId), JSON.stringify(next));
    return { ok: true, pending: record, reused: false };
  } catch {
    return { ok: false, error: "storage-unavailable" };
  }
}

/** Remove only after the API confirms success, including a backend idempotent replay. */
export function clearInventoryOperationRetry(
  businessId: string,
  requestFingerprint: string,
  expectedKey: string,
  version: 1 | 2 = 2,
): boolean {
  if (typeof businessId !== "string" || !businessId.trim() ||
      !FINGERPRINT_PATTERN.test(requestFingerprint) || !UUID_PATTERN.test(expectedKey)) return false;
  const store = getStorage();
  if (!store) return false;
  try {
    const prefix = version === 1 ? STORAGE_PREFIX_V1 : STORAGE_PREFIX_V2;
    const key = storageKey(prefix, businessId);
    const raw = store.getItem(key);
    if (raw === null) return true;
    const pending = parseRecords(raw, version);
    if (!pending) return false;
    const remaining = pending.filter((record) => !(record.fingerprint === requestFingerprint && record.key === expectedKey));
    if (remaining.length === pending.length) return true;
    if (remaining.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify(remaining));
    return true;
  } catch {
    return false;
  }
}

export function readPendingInventoryOperations(businessId: string):
  | { ok: true; pending: PendingInventoryOperation[] }
  | { ok: false; error: "invalid-business" | "storage-unavailable" | "malformed-storage" } {
  if (typeof businessId !== "string" || !businessId.trim()) return { ok: false, error: "invalid-business" };
  const store = getStorage();
  if (!store) return { ok: false, error: "storage-unavailable" };
  try {
    const legacy = loadRecords(store, businessId, 1);
    const current = loadRecords(store, businessId, 2);
    return legacy && current
      ? { ok: true, pending: [...legacy, ...current] }
      : { ok: false, error: "malformed-storage" };
  } catch {
    return { ok: false, error: "storage-unavailable" };
  }
}
