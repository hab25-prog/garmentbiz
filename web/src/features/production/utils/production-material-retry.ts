export type ProductionMaterialRetryPayload =
  | { kind: "issue"; materialId: string; quantity: string; notes: string }
  | { kind: "reconciliation"; usageId: string; consumedQuantity: string; returnedQuantity: string; wastedQuantity: string; notes: string };

export interface PendingProductionMaterialRequest {
  key: string;
  payload: ProductionMaterialRetryPayload;
  createdAt: string;
}

export type RetryStorageError = "invalid-request" | "storage-unavailable" | "malformed-storage" | "secure-crypto-unavailable";
export type PrepareRetryResult =
  | { ok: true; request: PendingProductionMaterialRequest; reused: boolean }
  | { ok: false; error: RetryStorageError };

const STORAGE_PREFIX = "garmentbiz:production-material-retry:v1:";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function storageKey(batchId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(batchId)}`;
}

function isPayload(value: unknown): value is ProductionMaterialRetryPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  if (payload.kind === "issue") {
    return Object.keys(payload).length === 4 && typeof payload.materialId === "string" && payload.materialId.length > 0 &&
      typeof payload.quantity === "string" && typeof payload.notes === "string";
  }
  return payload.kind === "reconciliation" && Object.keys(payload).length === 6 && typeof payload.usageId === "string" && payload.usageId.length > 0 &&
    typeof payload.consumedQuantity === "string" && typeof payload.returnedQuantity === "string" &&
    typeof payload.wastedQuantity === "string" && typeof payload.notes === "string";
}

function parseRequests(raw: string): PendingProductionMaterialRequest[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.every((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const request = value as Record<string, unknown>;
      return Object.keys(request).length === 3 && typeof request.key === "string" && UUID_PATTERN.test(request.key) &&
        typeof request.createdAt === "string" && Number.isFinite(Date.parse(request.createdAt)) && isPayload(request.payload);
    });
    if (!valid) return null;
    const requests = parsed as PendingProductionMaterialRequest[];
    return new Set(requests.map((request) => request.key)).size === requests.length ? requests : null;
  } catch {
    return null;
  }
}

function read(store: Storage, batchId: string): PendingProductionMaterialRequest[] | null {
  const raw = store.getItem(storageKey(batchId));
  return raw === null ? [] : parseRequests(raw);
}

function makeKey(): string | null {
  try {
    return globalThis.crypto?.randomUUID?.() ?? null;
  } catch {
    return null;
  }
}

function samePayload(left: ProductionMaterialRetryPayload, right: ProductionMaterialRetryPayload): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Persists an exact operation before sending it. Changed payloads get separate keys. */
export function prepareProductionMaterialRetry(
  batchId: string,
  payload: ProductionMaterialRetryPayload,
  store: Storage | null = getStorage(),
): PrepareRetryResult {
  if (!batchId.trim() || !isPayload(payload)) return { ok: false, error: "invalid-request" };
  if (!store) return { ok: false, error: "storage-unavailable" };
  try {
    const requests = read(store, batchId);
    if (!requests) return { ok: false, error: "malformed-storage" };
    const existing = requests.find((request) => samePayload(request.payload, payload));
    if (existing) return { ok: true, request: existing, reused: true };
    const key = makeKey();
    if (!key) return { ok: false, error: "secure-crypto-unavailable" };
    const request = { key, payload, createdAt: new Date().toISOString() };
    store.setItem(storageKey(batchId), JSON.stringify([...requests, request]));
    return { ok: true, request, reused: false };
  } catch {
    return { ok: false, error: "storage-unavailable" };
  }
}

export function readPendingProductionMaterialRequests(
  batchId: string,
  store: Storage | null = getStorage(),
): { ok: true; requests: PendingProductionMaterialRequest[] } | { ok: false; error: Exclude<RetryStorageError, "secure-crypto-unavailable"> } {
  if (!batchId.trim()) return { ok: false, error: "invalid-request" };
  if (!store) return { ok: false, error: "storage-unavailable" };
  try {
    const requests = read(store, batchId);
    return requests ? { ok: true, requests } : { ok: false, error: "malformed-storage" };
  } catch {
    return { ok: false, error: "storage-unavailable" };
  }
}

/** Only call after the API has confirmed the operation, including an idempotent replay. */
export function clearProductionMaterialRetry(batchId: string, requestKey: string, store: Storage | null = getStorage()): boolean {
  if (!batchId.trim() || !UUID_PATTERN.test(requestKey) || !store) return false;
  try {
    const requests = read(store, batchId);
    if (!requests) return false;
    const remaining = requests.filter((request) => request.key !== requestKey);
    if (remaining.length === requests.length) return true;
    if (remaining.length) store.setItem(storageKey(batchId), JSON.stringify(remaining));
    else store.removeItem(storageKey(batchId));
    return true;
  } catch {
    return false;
  }
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}
