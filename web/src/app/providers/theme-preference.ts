export type ThemePreference = "LIGHT" | "DARK" | "SYSTEM";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "garmentbiz.theme";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "LIGHT" || value === "DARK" || value === "SYSTEM";
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === "SYSTEM") return systemDark ? "dark" : "light";
  return preference === "DARK" ? "dark" : "light";
}

export function readStoredTheme(storage?: Pick<Storage, "getItem">): ThemePreference {
  try {
    const target = storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    const value = target?.getItem(THEME_STORAGE_KEY);
    return isThemePreference(value) ? value : "SYSTEM";
  } catch {
    return "SYSTEM";
  }
}
