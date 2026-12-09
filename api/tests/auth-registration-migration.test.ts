import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const path = new URL("../prisma/migrations/20261209120000_registration_email_challenges/migration.sql", import.meta.url);

test("pre-registration verification migration is isolated and matches the challenge model", async () => {
  const sql = await readFile(path, "utf8");
  const executable = sql.replace(/--.*$/gm, "");
  assert.match(sql, /CREATE TABLE "RegistrationEmailChallenge"/);
  assert.match(sql, /"email" VARCHAR\(254\) NOT NULL/);
  assert.match(sql, /"codeHash" VARCHAR\(64\) NOT NULL/);
  assert.match(sql, /"proofHash" VARCHAR\(64\)/);
  assert.match(sql, /"failedAttempts" INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql, /"sendCount" INTEGER NOT NULL DEFAULT 1/);
  assert.match(sql, /"RegistrationEmailChallenge_email_key"/);
  assert.match(sql, /"RegistrationEmailChallenge_proofHash_key"/);
  assert.match(sql, /"RegistrationEmailChallenge_proof_state_check"/);
  assert.doesNotMatch(executable, /\b(?:DROP TABLE|TRUNCATE|DELETE FROM|ALTER TABLE)\b/i);
  assert.doesNotMatch(sql, /REFERENCES\s+"User"/);
});
