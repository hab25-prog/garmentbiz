import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const webRoot = path.resolve(import.meta.dirname, "..");
const sourceRoot = path.join(webRoot, "src");
const readSource = (relativePath: string) => readFileSync(path.join(sourceRoot, relativePath), "utf8");

function tsxFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return tsxFiles(target);
    return target.endsWith(".tsx") ? [target] : [];
  });
}

function tagName(node: ts.JsxElement | ts.JsxSelfClosingElement): string {
  return ts.isJsxElement(node) ? node.openingElement.tagName.getText() : node.tagName.getText();
}

function attributes(node: ts.JsxElement | ts.JsxSelfClosingElement): ts.JsxAttributes {
  return ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
}

function hasNamedAttribute(node: ts.JsxElement | ts.JsxSelfClosingElement, names: string[]): boolean {
  return attributes(node).properties.some((entry) => ts.isJsxAttribute(entry) && names.includes(entry.name.getText()));
}

function hasVisibleName(node: ts.JsxElement | ts.JsxSelfClosingElement): boolean {
  if (!ts.isJsxElement(node)) return false;
  return node.children.some((child) => {
    if (ts.isJsxText(child)) return child.text.trim().length > 0;
    if (ts.isJsxExpression(child)) {
      if (!child.expression) return false;
      let foundText = false;
      function findText(expression: ts.Node) {
        if ((ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) && expression.text.trim()) foundText = true;
        if (ts.isCallExpression(expression)) {
          const callee = expression.expression.getText();
          if (["t", "translateCurrent", "LocalizedText"].includes(callee)) foundText = true;
        }
        ts.forEachChild(expression, findText);
      }
      findText(child.expression);
      return foundText;
    }
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
      if (["LocalizedText", "Trans"].includes(tagName(child))) return true;
      if (hasNamedAttribute(child, ["aria-label", "title"])) return true;
      return hasVisibleName(child);
    }
    return false;
  });
}

function hasLabelAncestor(node: ts.Node): boolean {
  let parent = node.parent;
  while (parent && !ts.isSourceFile(parent)) {
    if ((ts.isJsxElement(parent) || ts.isJsxSelfClosingElement(parent)) && tagName(parent) === "label") return true;
    parent = parent.parent;
  }
  return false;
}

test("icon-only buttons expose an accessible name", () => {
  const missing: string[] = [];
  for (const file of tsxFiles(sourceRoot)) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function visit(node: ts.Node) {
      if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && tagName(node) === "button") {
        if (!hasNamedAttribute(node, ["aria-label", "aria-labelledby", "title"]) && !hasVisibleName(node)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          missing.push(`${path.relative(webRoot, file)}:${line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(missing, [], `Icon-only buttons without accessible names: ${missing.join(", ")}`);
});

test("native inputs, selects, and textareas have associated labels or ARIA names", () => {
  const missing: string[] = [];
  for (const file of tsxFiles(sourceRoot)) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const labeledIds = new Set<string>();
    const controls: Array<ts.JsxElement | ts.JsxSelfClosingElement> = [];
    function visit(node: ts.Node) {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = tagName(node);
        if (["input", "select", "textarea"].includes(tag)) controls.push(node);
        if (tag === "label") {
          const htmlFor = attributes(node).properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === "htmlFor");
          if (htmlFor?.initializer && ts.isStringLiteral(htmlFor.initializer)) labeledIds.add(htmlFor.initializer.text);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);

    for (const control of controls) {
      const tag = tagName(control);
      if (tag === "input") {
        const type = attributes(control).properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === "type");
        if (type?.initializer && ts.isStringLiteral(type.initializer) && type.initializer.text === "hidden") continue;
      }
      const named = hasNamedAttribute(control, ["aria-label", "aria-labelledby"]) || hasLabelAncestor(control);
      const idAttr = attributes(control).properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === "id");
      const id = idAttr?.initializer && ts.isStringLiteral(idAttr.initializer) ? idAttr.initializer.text : null;
      if (!named && !(id && labeledIds.has(id))) {
        const { line } = source.getLineAndCharacterOfPosition(control.getStart(source));
        missing.push(`${path.relative(webRoot, file)}:${line + 1}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Unlabeled form controls: ${missing.join(", ")}`);
});

test("all modal dialogs have modal semantics and an accessible title", () => {
  const missing: string[] = [];
  for (const file of tsxFiles(sourceRoot)) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function visit(node: ts.Node) {
      if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && hasNamedAttribute(node, ["role"])) {
        const role = attributes(node).properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === "role");
        if (role?.initializer?.getText().includes("dialog")) {
          const accessibleTitle = hasNamedAttribute(node, ["aria-labelledby", "aria-label"]);
          if (!accessibleTitle || !hasNamedAttribute(node, ["aria-modal"])) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
            missing.push(`${path.relative(webRoot, file)}:${line + 1}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(missing, [], `Dialogs missing modal semantics or accessible title: ${missing.join(", ")}`);
});

test("theme tokens reach overlays and toast notifications outside the application shell", () => {
  const globalStyles = readSource("index.css");
  const toastStyles = readSource("app/providers/toast.css");
  for (const token of ["--bg", "--surface", "--text", "--muted", "--border"]) {
    assert.match(globalStyles, new RegExp(`:root[\\s\\S]*${token}:`));
  }
  assert.match(globalStyles, /:root\[data-theme="dark"\]/);
  assert.match(toastStyles, /background:\s*var\(--surface/);
  assert.match(toastStyles, /color:\s*var\(--text/);
});

test("major modules use theme tokens for their surfaces", () => {
  const themedStylesheets = [
    "components/Materials.css",
    "features/analytics/components/analytics.css",
    "features/customers/pages/Customers.css",
    "features/orders/pages/orders.css",
    "features/production/pages/production.css",
    "features/inventory/pages/inventory.css",
    "features/purchases/pages/Purchases.css",
    "features/expenses/pages/expenses.css",
    "features/employees/pages/Employees.css",
    "features/products/pages/Products.css",
    "features/invoices/pages/billing-workspace.css",
    "features/settings/settings.css",
  ];
  for (const stylesheet of themedStylesheets) {
    assert.match(readSource(stylesheet), /var\(--(?:surface|bg)/, `${stylesheet} should use theme-aware surface tokens`);
  }
});

test("keyboard focus is visibly indicated globally", () => {
  assert.match(readSource("index.css"), /:where\(button, a, input, textarea, summary, \[tabindex\]\):focus-visible/);
});
