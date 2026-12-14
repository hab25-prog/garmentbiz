import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ApiError, apiClient } from "../src/lib/api-client.js";
import { clearAccessToken, getAccessToken, setAccessToken } from "../src/lib/access-token.js";

const refreshedSession = {
  success: true,
  data: {
    accessToken: "fresh-access-token",
    user: { id: "user-1", fullName: "Test User", email: "test@example.com", language: "en", theme: "SYSTEM" },
    membership: { role: "OWNER", business: { id: "business-1", name: "Test Business" } },
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installFetch(handler: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://garmentbiz.test").pathname;
    return handler(path, init);
  };
  return () => { globalThis.fetch = originalFetch; };
}

function resetAuthClient() {
  apiClient.clearCsrfToken();
  clearAccessToken();
}

test("expired access token refreshes once and retries the original request", async () => {
  resetAuthClient();
  setAccessToken("expired-access-token");
  const calls: Array<{ path: string; authorization: string | null; csrf: string | null }> = [];
  const restoreFetch = installFetch((path, init) => {
    const headers = new Headers(init?.headers);
    calls.push({ path, authorization: headers.get("Authorization"), csrf: headers.get("X-CSRF-Token") });
    if (path === "/api/orders") {
      return headers.get("Authorization") === "Bearer expired-access-token"
        ? jsonResponse({ success: false, message: "Authentication required" }, 401)
        : jsonResponse({ success: true, data: [{ id: "order-1" }] });
    }
    if (path === "/api/auth/csrf") return jsonResponse({ success: true, data: { csrfToken: "csrf-token" } });
    if (path === "/api/auth/refresh") return jsonResponse(refreshedSession);
    throw new Error(`Unexpected request path: ${path}`);
  });

  try {
    const orders = await apiClient.get<Array<{ id: string }>>("/api/orders");
    assert.deepEqual(orders, [{ id: "order-1" }]);
    assert.equal(getAccessToken(), "fresh-access-token");
    assert.equal(calls.filter((call) => call.path === "/api/auth/refresh").length, 1);
    assert.deepEqual(calls.filter((call) => call.path === "/api/orders").map((call) => call.authorization), [
      "Bearer expired-access-token",
      "Bearer fresh-access-token",
    ]);
    assert.equal(calls.find((call) => call.path === "/api/auth/refresh")?.csrf, "csrf-token");
  } finally {
    restoreFetch();
    resetAuthClient();
  }
});

test("parallel unauthorized requests share one refresh request", async () => {
  resetAuthClient();
  setAccessToken("expired-access-token");
  let refreshCount = 0;
  const restoreFetch = installFetch((path, init) => {
    const authorization = new Headers(init?.headers).get("Authorization");
    if (path === "/api/first" || path === "/api/second") {
      return authorization === "Bearer fresh-access-token"
        ? jsonResponse({ success: true, data: path })
        : jsonResponse({ success: false, message: "Authentication required" }, 401);
    }
    if (path === "/api/auth/csrf") return jsonResponse({ success: true, data: { csrfToken: "csrf-token" } });
    if (path === "/api/auth/refresh") {
      refreshCount += 1;
      return jsonResponse(refreshedSession);
    }
    throw new Error(`Unexpected request path: ${path}`);
  });

  try {
    const [first, second] = await Promise.all([
      apiClient.get<string>("/api/first"),
      apiClient.get<string>("/api/second"),
    ]);
    assert.deepEqual([first, second], ["/api/first", "/api/second"]);
    assert.equal(refreshCount, 1);
  } finally {
    restoreFetch();
    resetAuthClient();
  }
});

test("invalid refresh clears the expired access token without retry loops", async () => {
  resetAuthClient();
  setAccessToken("expired-access-token");
  let protectedRequestCount = 0;
  let refreshCount = 0;
  const restoreFetch = installFetch((path) => {
    if (path === "/api/private") {
      protectedRequestCount += 1;
      return jsonResponse({ success: false, message: "Authentication required" }, 401);
    }
    if (path === "/api/auth/csrf") return jsonResponse({ success: true, data: { csrfToken: "csrf-token" } });
    if (path === "/api/auth/refresh") {
      refreshCount += 1;
      return jsonResponse({ success: false, message: "Refresh token is invalid or expired" }, 401);
    }
    throw new Error(`Unexpected request path: ${path}`);
  });

  try {
    await assert.rejects(apiClient.get("/api/private"), (error: unknown) => error instanceof ApiError && error.status === 401 && error.message === "Your session has expired. Please sign in again.");
    assert.equal(getAccessToken(), null);
    assert.equal(protectedRequestCount, 1);
    assert.equal(refreshCount, 1);
  } finally {
    restoreFetch();
    resetAuthClient();
  }
});

test("auth provider updates the current profile after refresh and returns to login after refresh failure", () => {
  const source = readFileSync(new URL("../src/features/auth/context/AuthProvider.tsx", import.meta.url), "utf8");
  assert.match(source, /AUTH_SESSION_REFRESHED_EVENT/);
  assert.match(source, /setQueryData<AuthenticatedProfile>\(authSessionQueryKey, refreshedProfile\)/);
  assert.match(source, /AUTH_SESSION_EXPIRED_EVENT/);
  assert.match(source, /navigate\("\/login", \{ replace: true \}\)/);
});
