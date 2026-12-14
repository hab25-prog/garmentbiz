import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("employee navigation exposes only Dashboard and Settings and blocks other shell navigation", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /const employeeAllowedPages = new Set\(\["Dashboard", "Settings"\]\)/);
  assert.match(app, /if \(isEmployee && !employeeAllowedPages\.has\(page\)\) return/);
  assert.match(app, /navigation\.filter\(\(item\) => isEmployee\s*\?\s*"name" in item && item\.name !== undefined && employeeAllowedPages\.has\(item\.name\)/);
  assert.match(app, /if \(isEmployee \|\| !canManageOrders\) return;\s*orderCreateRequestId\.current/);
  assert.match(app, /const canManageOrders = \["OWNER", "ADMIN", "MANAGER"\]/);
  assert.match(app, /!isEmployee && <div className="search-box">/);
});
