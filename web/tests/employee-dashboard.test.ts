import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("employee dashboard uses its own API and does not enable business-wide dashboards for EMPLOYEE", () => {
  const api = read("../src/features/analytics/api/analytics.api.ts");
  const page = read("../src/features/analytics/pages/DashboardPage.tsx");
  const component = read("../src/features/analytics/components/EmployeeDashboard.tsx");
  assert.match(api, /employee\(\)[\s\S]*?\/api\/dashboard\/employee/);
  assert.match(page, /useEmployeeDashboard\(role === "EMPLOYEE"\)/);
  assert.match(page, /if \(role === "EMPLOYEE"\)[\s\S]*?<EmployeeDashboard/);
  assert.match(page, /const operationalRoles = new Set\(\["OWNER", "ADMIN", "MANAGER", "ACCOUNTANT", "INVENTORY_MANAGER", "PRODUCTION_MANAGER"\]\)/);
  assert.match(page, /const financialRoles = new Set\(\["OWNER", "ADMIN", "ACCOUNTANT"\]\)/);
  assert.match(component, /data\.assignedBatches\.map/);
  assert.match(component, /aria-valuenow=\{progress\}/);
  assert.match(component, /No production work assigned/);
  assert.match(component, /Employee profile not linked/);
});

test("employee dashboard strings have Amharic translations", () => {
  const language = read("../src/app/providers/LanguageProvider.tsx");
  for (const key of [
    "My work dashboard",
    "Employee profile not linked",
    "No production work assigned",
    "Assigned batches",
    "Planned garments",
    "Completed garments",
    "Your production batches",
    "Assigned sizes",
    "Welcome back, {name}",
  ]) assert.ok(language.includes(`"${key}"`), `Missing translation: ${key}`);
});
