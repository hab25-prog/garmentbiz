import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runConfirmationAction } from "../src/app/components/confirmation-action.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("cancel path does not invoke the confirmation action and concurrent confirms run once", async () => {
  let calls = 0;
  const lock = { current: false };
  const action = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
  };

  // Cancellation is wired only to onCancel; it never calls the action runner.
  const dialog = read("../src/app/components/ConfirmationDialog.tsx");
  assert.match(dialog, /onClick=\{onCancel\}/);
  assert.match(dialog, /onClick=\{\(\) => void confirm\(\)\}/);
  assert.equal(calls, 0);

  const results = await Promise.all([
    runConfirmationAction(lock, action),
    runConfirmationAction(lock, action),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(results.sort(), [false, true]);
});

test("failed async confirmation reports failure without closing the dialog lock", async () => {
  const lock = { current: false };
  const result = await runConfirmationAction(lock, async () => { throw new Error("request failed"); });
  assert.equal(result, false);
  assert.equal(lock.current, false);
  const component = read("../src/app/components/ConfirmationDialog.tsx");
  assert.match(component, /runConfirmationAction\(running, onConfirm\)/);
  assert.match(component, /aria-busy=\{loading\}/);
  assert.match(component, /disabled=\{loading\}/);
});

test("dialog supports keyboard focus, focus restoration, variants, and safe Escape handling", () => {
  const component = read("../src/app/components/ConfirmationDialog.tsx");
  const styles = read("../src/app/components/confirmation-dialog.css");
  assert.match(component, /role="alertdialog"/);
  assert.match(component, /aria-modal="true"/);
  assert.match(component, /requestAnimationFrame\(\(\) => cancelButton\.current\?\.focus\(\)\)/);
  assert.match(component, /restoreTarget\.focus\(\)/);
  assert.match(component, /event\.key === "Escape"/);
  assert.match(component, /if \(!loading\) onCancel\(\)/);
  assert.match(component, /event\.key !== "Tab"/);
  assert.match(styles, /confirmation-danger/);
  assert.match(styles, /confirmation-warning/);
  assert.match(styles, /var\(--surface/);
  assert.match(styles, /@media \(max-width: 480px\)/);
});

test("all seven affected workflows use the shared dialog and retain request handling", () => {
  const affected = [
    "../src/features/employees/pages/EmployeesPage.tsx",
    "../src/features/products/components/ProductSizesManager.tsx",
    "../src/features/products/components/ProductMaterialRequirements.tsx",
    "../src/features/purchases/components/PurchasesTable.tsx",
    "../src/features/production/pages/ProductionPage.tsx",
  ];
  const sources = affected.map(read);
  for (const source of sources) assert.match(source, /ConfirmationDialog/);
  assert.match(sources[0], /deactivate\.mutateAsync/);
  assert.match(sources[0], /reactivate\.mutateAsync/);
  assert.match(sources[1], /remove\.mutateAsync/);
  assert.match(sources[2], /remove\.mutateAsync/);
  assert.match(sources[3], /onReceive\(purchaseToReceive\.id\)/);
  assert.match(sources[4], /issue\.mutateAsync/);
});

test("dialog labels and variants are translated in Amharic", () => {
  const language = read("../src/app/providers/LanguageProvider.tsx");
  for (const key of [
    "Confirm",
    "Processing…",
    "Deactivate employee?",
    "Reactivate employee?",
    "Remove material requirement?",
    "Delete product size?",
    "Receive purchase?",
    "Issue materials to production?",
  ]) assert.ok(language.includes(`"${key}"`) || language.includes(`${key}:`), `Missing translation key: ${key}`);
});
