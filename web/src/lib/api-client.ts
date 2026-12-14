import { environment } from "../config/environment";
import type { AuthenticatedProfile, AuthenticatedSession } from "../features/auth/types/auth.types";
import { clearAccessToken, getAccessToken, setAccessToken } from "./access-token";

interface ApiResponse<T> {
  success: boolean;
  message?: string;
  data: T;
}

interface CsrfTokenResponse {
  csrfToken: string;
}

export interface ApiRequestOptions extends RequestInit {
  /** Set false for public authentication endpoints that should not carry a stale bearer token. */
  authenticated?: boolean;
  /** Return the success envelope itself for endpoints whose contract has no `data` property. */
  responseFormat?: "data" | "envelope";
}

export class ApiError extends Error {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export const AUTH_SESSION_REFRESHED_EVENT = "garmentbiz:auth-session-refreshed";
export const AUTH_SESSION_EXPIRED_EVENT = "garmentbiz:auth-session-expired";

let csrfToken: string | null = null;
let csrfTokenRequest: Promise<string> | null = null;
let authRefreshRequest: Promise<AuthenticatedSession> | null = null;

function publishAuthEvent<T>(name: string, detail?: T): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

async function refreshAuthenticatedSession(): Promise<AuthenticatedSession> {
  const performRefresh = () => request<AuthenticatedSession>(
    "/api/auth/refresh",
    { method: "POST", authenticated: false },
    true,
    false,
  );

  // Web Locks also serialize refresh-token rotation between same-origin tabs.
  // The in-memory promise below covers parallel requests within this tab.
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request("garmentbiz-auth-refresh", performRefresh);
  }
  return performRefresh();
}

function getRefreshedSession(): Promise<AuthenticatedSession> {
  if (!authRefreshRequest) {
    authRefreshRequest = refreshAuthenticatedSession().finally(() => {
      authRefreshRequest = null;
    });
  }
  return authRefreshRequest;
}

async function refreshCurrentSession(): Promise<AuthenticatedSession> {
  const session = await getRefreshedSession();
  if (!session.accessToken || !session.user || !session.membership) {
    throw new ApiError("The server returned an invalid refreshed session.", 500);
  }
  setAccessToken(session.accessToken);
  const profile: AuthenticatedProfile = { user: session.user, membership: session.membership };
  publishAuthEvent(AUTH_SESSION_REFRESHED_EVENT, profile);
  return session;
}

async function retryAfterAuthRefresh<T>(
  endpoint: string,
  options: ApiRequestOptions,
  retryCsrf: boolean,
): Promise<T> {
  try {
    await refreshCurrentSession();
    return await request<T>(endpoint, options, retryCsrf, false);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      clearAccessToken();
      publishAuthEvent(AUTH_SESSION_EXPIRED_EVENT);
      throw new ApiError("Your session has expired. Please sign in again.", 401);
    }
    throw error;
  }
}

function responseMessage(result: unknown): string | undefined {
  if (
    typeof result === "object" &&
    result !== null &&
    "message" in result &&
    typeof result.message === "string"
  ) {
    return result.message;
  }
  return undefined;
}

function userMessage(status: number, serverMessage?: string): string {
  if (status === 0) {
    return "Unable to connect. Check your internet connection and try again.";
  }
  if (status === 401) {
    return serverMessage || "Your session has expired. Please sign in again.";
  }
  if (status === 403 && serverMessage === "CSRF validation failed") {
    return "Your security session expired. Please try again.";
  }
  if (status === 403 && serverMessage === "Origin not allowed") {
    return "Email verification could not start from this site. Please contact support.";
  }
  if (status === 403) {
    const approvedMessages = new Set([
      "Please verify your email before signing in.",
      "You do not have permission to complete this action.",
      "You do not have permission to manage employee invitations",
      "Only the business owner can calculate or change order pricing",
      "Managers cannot change order pricing",
      "Active business membership is required",
    ]);
    if (serverMessage && approvedMessages.has(serverMessage)) return serverMessage;
    return "You do not have permission to complete this action.";
  }
  if (status === 400 || status === 404 || status === 409 || status === 410 || status === 422) {
    const safeMessage = serverMessage && serverMessage.length <= 240 &&
      !/(?:prisma|sql|stack trace|exception|constraint|database|internal server|\bat\s+\w+\s*\()/i.test(serverMessage)
      ? serverMessage
      : undefined;
    return safeMessage || "Please review the information and try again.";
  }
  if (status === 429) {
    return "Too many requests. Please wait a moment and try again.";
  }
  if (status >= 500) {
    return "The service could not complete your request. Please try again later.";
  }
  return serverMessage || "Something went wrong. Please try again.";
}

function isMutation(method?: string): boolean {
  return method !== undefined && !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}

async function loadCsrfToken(): Promise<string> {
  if (csrfToken) return csrfToken;
  if (csrfTokenRequest) return csrfTokenRequest;

  csrfTokenRequest = request<CsrfTokenResponse>(
    "/api/auth/csrf",
    { authenticated: false },
    false,
  )
    .then(({ csrfToken: token }) => {
      if (typeof token !== "string" || token.length === 0) {
        throw new ApiError("Unable to establish a secure session. Please reload and try again.", 500);
      }
      csrfToken = token;
      return token;
    })
    .finally(() => {
      csrfTokenRequest = null;
    });

  return csrfTokenRequest;
}

async function request<T>(
  endpoint: string,
  options: ApiRequestOptions = {},
  retryCsrf = true,
  retryAuth = true,
): Promise<T> {
  const { authenticated = true, responseFormat = "data", ...fetchOptions } = options;
  const method = (fetchOptions.method ?? "GET").toUpperCase();
  const headers = new Headers(fetchOptions.headers);
  if (fetchOptions.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (isMutation(method)) {
    headers.set("X-CSRF-Token", await loadCsrfToken());
  }

  const accessToken = authenticated ? getAccessToken() : null;
  if (accessToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }

  let response: Response;
  try {
    response = await fetch(`${environment.apiUrl}${endpoint}`, {
      ...fetchOptions,
      credentials: fetchOptions.credentials ?? "include",
      headers,
    });
  } catch (error) {
    // Browser/network errors can contain implementation details. Keep those in developer logs only.
    console.error("API request could not reach the server", error);
    throw new ApiError(userMessage(0), 0);
  }

  if (response.status === 401 && authenticated && endpoint !== "/api/auth/refresh") {
    if (retryAuth) return retryAfterAuthRefresh<T>(endpoint, options, retryCsrf);
    clearAccessToken();
    publishAuthEvent(AUTH_SESSION_EXPIRED_EVENT);
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new ApiError(userMessage(response.status), response.status);
  }

  const message = responseMessage(result);
  if (!response.ok) {
    if (response.status === 403 && message === "CSRF validation failed" && retryCsrf) {
      csrfToken = null;
      csrfTokenRequest = null;
      return request<T>(endpoint, options, false);
    }
    throw new ApiError(userMessage(response.status, message), response.status);
  }

  if (
    typeof result !== "object" ||
    result === null ||
    !("success" in result) ||
    result.success !== true
  ) {
    throw new ApiError("The server returned an unexpected response. Please try again.", response.status);
  }

  if (responseFormat === "envelope") return result as T;

  if (!("data" in result)) {
    throw new ApiError("The server returned an unexpected response. Please try again.", response.status);
  }

  return (result as ApiResponse<T>).data;
}

export const apiClient = {
  refreshSession(): Promise<AuthenticatedSession> {
    return refreshCurrentSession();
  },

  getCsrfToken(): Promise<string> {
    return loadCsrfToken();
  },

  clearCsrfToken(): void {
    csrfToken = null;
    csrfTokenRequest = null;
  },

  get<T>(endpoint: string, options: ApiRequestOptions = {}): Promise<T> {
    return request<T>(endpoint, options);
  },

  post<T>(
    endpoint: string,
    body?: unknown,
    options: ApiRequestOptions = {},
  ): Promise<T> {
    return request<T>(endpoint, {
      body: JSON.stringify(body),
      ...options,
      method: "POST",
    });
  },

  put<T>(
    endpoint: string,
    body: unknown,
    options: ApiRequestOptions = {},
  ): Promise<T> {
    return request<T>(endpoint, {
      body: JSON.stringify(body),
      ...options,
      method: "PUT",
    });
  },

  patch<T>(
    endpoint: string,
    body: unknown,
    options: ApiRequestOptions = {},
  ): Promise<T> {
    return request<T>(endpoint, {
      body: JSON.stringify(body),
      ...options,
      method: "PATCH",
    });
  },

  delete<T>(endpoint: string, options: ApiRequestOptions = {}): Promise<T> {
    return request<T>(endpoint, {
      ...options,
      method: "DELETE",
    });
  },
};
