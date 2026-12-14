import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import {
  getAuthenticatedProfile,
  login as loginWithApi,
  logout as logoutWithApi,
  refreshAccessToken,
  register as registerWithApi,
  requestRegistrationCode as requestRegistrationCodeWithApi,
  verifyRegistrationCode as verifyRegistrationCodeWithApi,
} from "../api/auth.api";
import type {
  AuthenticatedProfile,
  AuthenticatedSession,
  LoginInput,
  RegistrationCodeResult,
  RegistrationEmailProof,
  RegistrationAcceptedResponse,
  RegisterInput,
} from "../types/auth.types";
import { clearAccessToken } from "../../../lib/access-token";
import { AUTH_SESSION_EXPIRED_EVENT, AUTH_SESSION_REFRESHED_EVENT } from "../../../lib/api-client";
import { useLanguage } from "../../../app/providers/LanguageProvider";
import { useTheme } from "../../../app/providers/ThemeProvider";

export type AuthenticationStatus = "initializing" | "authenticated" | "unauthenticated";

interface AuthContextValue {
  status: AuthenticationStatus;
  user: AuthenticatedProfile["user"] | null;
  membership: AuthenticatedProfile["membership"] | null;
  isAuthenticated: boolean;
  login(input: LoginInput): Promise<AuthenticatedSession>;
  register(input: RegisterInput): Promise<RegistrationAcceptedResponse>;
  requestRegistrationCode(email: string): Promise<RegistrationCodeResult>;
  verifyRegistrationCode(email: string, code: string): Promise<RegistrationEmailProof>;
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
// eslint-disable-next-line react-refresh/only-export-components
export const authSessionQueryKey = ["auth-session"] as const;

async function restoreSession(): Promise<AuthenticatedProfile | null> {
  try {
    await refreshAccessToken();
    return await getAuthenticatedProfile();
  } catch {
    clearAccessToken();
    return null;
  }
}

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const { setLanguage } = useLanguage();
  const { setTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [loggedOut, setLoggedOut] = useState(false);
  const sessionQuery = useQuery({
    queryKey: authSessionQueryKey,
    queryFn: async () => {
      const restored = await restoreSession();
      if (restored?.user.theme) setTheme(restored.user.theme);
      return restored;
    },
    enabled: !loggedOut,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const profile = sessionQuery.data ?? null;
  useEffect(() => {
    if (profile?.user.language) setLanguage(profile.user.language);
  }, [profile?.user.language, setLanguage]);
  useEffect(() => {
    if (profile?.user.theme) setTheme(profile.user.theme);
  }, [profile?.user.theme, setTheme]);
  useEffect(() => {
    function handleSessionRefreshed(event: Event) {
      const refreshedProfile = (event as CustomEvent<AuthenticatedProfile>).detail;
      if (!refreshedProfile?.user || !refreshedProfile.membership) return;
      setLoggedOut(false);
      queryClient.setQueryData<AuthenticatedProfile>(authSessionQueryKey, refreshedProfile);
    }

    function handleSessionExpired() {
      clearAccessToken();
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== authSessionQueryKey[0] });
      queryClient.setQueryData<AuthenticatedProfile | null>(authSessionQueryKey, null);
      setLoggedOut(true);
      navigate("/login", { replace: true });
    }

    window.addEventListener(AUTH_SESSION_REFRESHED_EVENT, handleSessionRefreshed);
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    return () => {
      window.removeEventListener(AUTH_SESSION_REFRESHED_EVENT, handleSessionRefreshed);
      window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleSessionExpired);
    };
  }, [navigate, queryClient]);
  const status: AuthenticationStatus = sessionQuery.isPending && !loggedOut
    ? "initializing"
    : profile
      ? "authenticated"
      : "unauthenticated";

  const acceptSession = useCallback((session: AuthenticatedSession) => {
    setLoggedOut(false);
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== authSessionQueryKey[0] });
    queryClient.setQueryData<AuthenticatedProfile>(authSessionQueryKey, {
      user: session.user,
      membership: session.membership,
    });
    setLanguage(session.user.language);
    setTheme(session.user.theme);
    const requested = (location.state as { from?: { pathname?: string; search?: string; hash?: string } } | null)?.from;
    const safePath = requested?.pathname?.startsWith("/") && !requested.pathname.startsWith("//")
      ? `${requested.pathname}${requested.search ?? ""}${requested.hash ?? ""}`
      : "/app";
    navigate(safePath, { replace: true });
    return session;
  }, [location.state, navigate, queryClient, setLanguage, setTheme]);

  const login = useCallback(async (input: LoginInput) => {
    const session = await loginWithApi(input);
    return acceptSession(session);
  }, [acceptSession]);

  const register = useCallback(async (input: RegisterInput) => {
    return registerWithApi(input);
  }, []);

  const requestRegistrationCode = useCallback(async (email: string) => {
    return requestRegistrationCodeWithApi(email);
  }, []);

  const verifyRegistrationCode = useCallback(async (email: string, code: string) => {
    return verifyRegistrationCodeWithApi(email, code);
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutWithApi();
    } finally {
      clearAccessToken();
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== authSessionQueryKey[0] });
      queryClient.setQueryData<AuthenticatedProfile | null>(authSessionQueryKey, null);
      setLoggedOut(true);
      navigate("/login", { replace: true });
    }
  }, [navigate, queryClient]);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    user: profile?.user ?? null,
    membership: profile?.membership ?? null,
    isAuthenticated: status === "authenticated",
    login,
    register,
    requestRegistrationCode,
    verifyRegistrationCode,
    logout,
  }), [login, logout, profile, register, requestRegistrationCode, verifyRegistrationCode, status]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
