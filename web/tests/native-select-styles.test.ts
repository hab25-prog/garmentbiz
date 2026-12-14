import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const webRoot = path.resolve(import.meta.dirname, "..");
const sourceRoot = path.join(webRoot, "src");
const sharedStyles = readFileSync(path.join(sourceRoot, "index.css"), "utf8");
const themeStyles = readFileSync(path.join(sourceRoot, "App.css"), "utf8");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(filePath);
    return filePath.endsWith(".tsx") ? [filePath] : [];
  });
}

function jsxTagName(node: ts.JsxElement | ts.JsxSelfClosingElement): string {
  return ts.isJsxElement(node) ? node.openingElement.tagName.getText() : node.tagName.getText();
}

test("shared native select styles cover tokens, focus, disabled, invalid, and narrow layouts", () => {
  assert.match(sharedStyles, /select:not\(\[multiple\]\):not\(\[size\]\)/);
  assert.match(sharedStyles, /min-height:\s*2\.625rem/);
  assert.match(sharedStyles, /padding:\s*0\.625rem 2\.5rem/);
  assert.match(sharedStyles, /border:\s*1px solid var\(--border/);
  assert.match(sharedStyles, /background-color:\s*var\(--surface/);
  assert.match(sharedStyles, /color:\s*var\(--text/);
  assert.match(themeStyles, /\.app-shell\s*\{[^}]*--surface:\s*#ffffff/s);
  assert.match(themeStyles, /\.app-shell\.dark\s*\{[^}]*--surface:\s*#1f2937/s);
  assert.match(themeStyles, /\.app-shell\.dark\s*\{[^}]*--text:\s*#f3f4f6/s);
  assert.match(sharedStyles, /:focus-visible/);
  assert.match(sharedStyles, /:disabled/);
  assert.match(sharedStyles, /\[aria-invalid="true"\]/);
  assert.match(sharedStyles, /max-width:\s*100%/);
  assert.match(sharedStyles, /min-width:\s*0/);
  assert.match(sharedStyles, /color-scheme:\s*inherit/);
  assert.match(sharedStyles, /linear-gradient\(45deg/);
  assert.doesNotMatch(sharedStyles, /select\[multiple\]|select\[size\]/);
});

test("every native select has an accessible name from a label or ARIA attribute", () => {
  const unlabeled: string[] = [];

  for (const filePath of sourceFiles(sourceRoot)) {
    const source = ts.createSourceFile(filePath, readFileSync(filePath, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const labeledIds = new Set<string>();
    const selects: Array<ts.JsxElement | ts.JsxSelfClosingElement> = [];

    function collect(node: ts.Node) {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = jsxTagName(node);
        if (tag === "select") selects.push(node);
        if (tag === "label") {
          const attributes = ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes;
          const htmlFor = attributes.properties.find((attribute): attribute is ts.JsxAttribute =>
            ts.isJsxAttribute(attribute) && attribute.name.getText() === "htmlFor",
          );
          if (htmlFor && htmlFor.initializer && ts.isStringLiteral(htmlFor.initializer)) labeledIds.add(htmlFor.initializer.text);
        }
      }
      ts.forEachChild(node, collect);
    }
    collect(source);

    for (const select of selects) {
      const attributes = ts.isJsxElement(select) ? select.openingElement.attributes : select.attributes;
      const hasAriaName = attributes.properties.some((attribute) => ts.isJsxAttribute(attribute)
        && ["aria-label", "aria-labelledby"].includes(attribute.name.getText()));
      let hasWrappingLabel = false;
      let parent: ts.Node | undefined = select.parent;
      while (parent && !ts.isSourceFile(parent)) {
        if ((ts.isJsxElement(parent) || ts.isJsxSelfClosingElement(parent)) && jsxTagName(parent) === "label") {
          hasWrappingLabel = true;
          break;
        }
        parent = parent.parent;
      }
      const idAttribute = attributes.properties.find((attribute): attribute is ts.JsxAttribute =>
        ts.isJsxAttribute(attribute) && attribute.name.getText() === "id",
      );
      const id = idAttribute?.initializer && ts.isStringLiteral(idAttribute.initializer) ? idAttribute.initializer.text : null;
      if (!hasAriaName && !hasWrappingLabel && !(id && labeledIds.has(id))) {
        const { line } = source.getLineAndCharacterOfPosition(select.getStart(source));
        unlabeled.push(`${path.relative(webRoot, filePath)}:${line + 1}`);
      }
    }
  }

  assert.deepEqual(unlabeled, [], `Unlabeled selects found: ${unlabeled.join(", ")}`);
});
