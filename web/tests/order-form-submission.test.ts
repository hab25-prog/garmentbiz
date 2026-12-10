import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

test("order submission snapshots the HTML form before awaiting STANDARD size refreshes", () => {
  const source = readFileSync(new URL("../src/features/orders/pages/OrdersPage.tsx", import.meta.url), "utf8");
  const submit = source.slice(source.indexOf("async function submit(e:"), source.indexOf("function submitCustomer("));
  const formCapture = submit.indexOf("const form=e.currentTarget;");
  const formDataCapture = submit.indexOf("const formData=new FormData(form);");
  const firstAwait = submit.indexOf("await query.refetch()");

  assert.notEqual(formCapture, -1, "capture the submitting HTML form synchronously");
  assert.ok(formDataCapture > formCapture, "construct FormData from the captured form element");
  assert.ok(firstAwait > formDataCapture, "snapshot form fields before asynchronous size validation");
  assert.equal(submit.includes("new FormData(e.currentTarget)"), false, "do not read the React event currentTarget after awaits");
});
