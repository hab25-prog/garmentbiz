import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isThemePreference, readStoredTheme, resolveTheme, THEME_STORAGE_KEY } from "../src/app/providers/theme-preference.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("LIGHT, DARK, and SYSTEM resolve correctly and persisted values are validated", () => {
  assert.equal(resolveTheme("LIGHT", true), "light");
  assert.equal(resolveTheme("DARK", false), "dark");
  assert.equal(resolveTheme("SYSTEM", true), "dark");
  assert.equal(resolveTheme("SYSTEM", false), "light");
  assert.equal(isThemePreference("SYSTEM"), true);
  assert.equal(isThemePreference("AUTO"), false);
  assert.equal(readStoredTheme({ getItem: () => "DARK" }), "DARK");
  assert.equal(readStoredTheme({ getItem: () => "invalid" }), "SYSTEM");
  assert.equal(THEME_STORAGE_KEY, "garmentbiz.theme");
});

test("theme provider applies changes immediately and follows OS changes in SYSTEM mode", () => {
  const provider = read("../src/app/providers/ThemeProvider.tsx");
  assert.match(provider, /useLayoutEffect\(\(\) => applyTheme\(resolvedTheme\)/);
  assert.match(provider, /media\.addEventListener\("change", update\)/);
  assert.match(provider, /localStorage\.setItem\(THEME_STORAGE_KEY, next\)/);
  assert.match(provider, /applyTheme\(resolveTheme\(readStoredTheme\(\), getSystemDarkPreference\(\)\)\)/);
});

test("authenticated profile restoration and login apply the database theme preference", () => {
  const auth = read("../src/features/auth/context/AuthProvider.tsx");
  const api = read("../src/features/auth/api/auth.api.ts");
  const routes = read("../../api/src/modules/auth/auth.routes.ts");
  assert.match(auth, /if \(restored\?\.user\.theme\) setTheme\(restored\.user\.theme\)/);
  assert.match(auth, /setTheme\(session\.user\.theme\)/);
  assert.match(api, /GET.*\/api\/auth\/me\/theme|\/api\/auth\/me\/theme/);
  assert.match(routes, /router\.get\("\/me\/theme", authenticate, requireActiveBusinessMembership/);
  assert.match(routes, /router\.patch\("\/me\/theme", authenticate, requireActiveBusinessMembership, requireCsrf/);
});

test("Settings exposes all themes and updates the interface optimistically", () => {
  const settings = read("../src/features/settings/SettingsPage.tsx");
  assert.match(settings, /value="LIGHT"/);
  assert.match(settings, /value="DARK"/);
  assert.match(settings, /value="SYSTEM"/);
  assert.match(settings, /setTheme\(next\)/);
  assert.match(settings, /updateUserThemePreference/);
});

test("theme controls and descriptions are translated in Amharic", () => {
  const dictionary = read("../src/app/providers/LanguageProvider.tsx");
  for (const key of [
    "Appearance",
    "Theme preference",
    "Choose how GarmentBiz looks on your devices.",
    "Light",
    "Dark",
    "System",
    "Always use a light appearance.",
    "Always use a dark appearance.",
    "Match your operating system's appearance.",
    "Your theme preference has been saved.",
    "Unable to load your saved theme preference.",
    "Unable to save your theme preference. Please try again.",
  ]) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const entry = new RegExp(`(?:["']${escaped}["']|\\b${escaped})\\s*:\\s*["']([^"']+)["']`);
    const match = dictionary.match(entry);
    assert.ok(match, `Missing Amharic translation: ${key}`);
    assert.notEqual(match[1], key, `Amharic translation is unchanged: ${key}`);
  }
  assert.match(dictionary, /Object\.keys\(amharic\)\.map\(\(key\) => \[key, key\]\)/);
});
