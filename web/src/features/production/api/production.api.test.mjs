import assert from "node:assert/strict";
import test from "node:test";
import { productionApi } from "./production.api.ts";

test("material issue API sends the idempotency key in the request header", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    const data = String(url).endsWith("/api/auth/csrf")
      ? { csrfToken: "csrf-test-token" }
      : { id: "issue-1", issueReference: "ISS-0001" };
    return { ok: true, status: String(url).endsWith("/api/auth/csrf") ? 200 : 201, json: async () => ({ success: true, data }) };
  };
  try {
    await productionApi.issue("batch-1", { materialId: "material-1", quantity: "2.000" }, "00000000-0000-4000-8000-000000000001");
    const request = calls.at(-1);
    const headers = new Headers(request.options.headers);
    assert.equal(headers.get("Idempotency-Key"), "00000000-0000-4000-8000-000000000001");
    assert.equal(request.options.signal instanceof AbortSignal, true);
    assert.deepEqual(JSON.parse(request.options.body), { materialId: "material-1", quantity: "2.000" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
