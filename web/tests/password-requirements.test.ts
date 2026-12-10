import assert from "node:assert/strict";
import { test } from "node:test";
import { getPasswordRequirementStatus } from "../src/features/auth/utils/password-requirements.ts";

test("password checklist independently marks the four approved requirements", () => {
  const empty = getPasswordRequirementStatus("");
  assert.equal(empty.length, 4);
  assert.deepEqual(empty.map(({ satisfied }) => satisfied), [false, false, false, false]);

  const partial = getPasswordRequirementStatus("abcdefg1");
  assert.deepEqual(partial.map(({ satisfied }) => satisfied), [true, false, true, true]);

  const complete = getPasswordRequirementStatus("Abcdefg1");
  assert.deepEqual(complete.map(({ satisfied }) => satisfied), [true, true, true, true]);
});
