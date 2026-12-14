import assert from "node:assert/strict";
import { test } from "node:test";
import argon2 from "argon2";
import { prisma } from "../src/database/prisma.js";
import { AuthError, getCurrentUser, login, register, resendVerification, VERIFICATION_TOKEN_DURATION_MS, verifyEmail } from "../src/modules/auth/auth.service.js";
import { createOpaqueToken, hashToken, verifyAccessToken } from "../src/modules/auth/auth.security.js";
import { assertVerificationRecipientAccepted, logVerificationEmailAccepted, logVerificationEmailFailure, verificationEmailDelivery } from "../src/modules/auth/email.service.js";

const TEST_JWT_SECRET = "test-only-jwt-secret-with-at-least-32-bytes";

function stubMethod(target: object, name: string, replacement: (...args: never[]) => unknown) {
  const original = Reflect.get(target, name);
  Reflect.set(target, name, replacement);
  return () => Reflect.set(target, name, original);
}

function configureTestSecret(t: { after(callback: () => void): void }) {
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  t.after(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });
}

function readAuthError(operation: () => Promise<unknown>): Promise<AuthError> {
  return operation().then(
    () => { throw new Error("Expected authentication to fail"); },
    (error: unknown) => {
      if (!(error instanceof AuthError)) throw error;
      return error;
    },
  );
}

test("verification SMTP recipient must be explicitly accepted", () => {
  assert.doesNotThrow(() => assertVerificationRecipientAccepted({ accepted: ["accepted@example.test"], rejected: [] }));
  assert.throws(() => assertVerificationRecipientAccepted({ accepted: [], rejected: ["rejected@example.test"] }), /SMTP did not accept the verification email recipient/);
  assert.throws(() => assertVerificationRecipientAccepted({ accepted: ["accepted@example.test"], rejected: ["another@example.test"] }), /SMTP did not accept the verification email recipient/);
});

test("verification mail logs acceptance and sanitized error details without private data", () => {
  const entries: unknown[][] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => { entries.push(args); };
  console.error = (...args: unknown[]) => { entries.push(args); };
  try {
    logVerificationEmailAccepted("accepted-recipient@example.test", "registration");
    const failure = Object.assign(new Error("SMTP rejected sensitive@example.test token=secret-verification-token"), {
      code: "EAUTH",
      responseCode: 535,
      command: "AUTH PLAIN",
    });
    logVerificationEmailFailure(failure, "resend");
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }

  const output = JSON.stringify(entries);
  assert.match(output, /accepted by SMTP provider/);
  assert.match(output, /accepted-recipient@example\.test/);
  assert.match(output, /Verification email delivery failed/);
  assert.match(output, /EAUTH/);
  assert.match(output, /535/);
  assert.doesNotMatch(output, /sensitive@example\.test|secret-verification-token/);
});

test("unknown, inactive and wrong-password logins share the same generic failure", async (t) => {
  configureTestSecret(t);
  const passwordHash = await argon2.hash("valid test password", { type: argon2.argon2id });
  let user: unknown = null;
  const restoreUser = stubMethod(prisma.user, "findUnique", (async () => user) as never);
  t.after(restoreUser);

  const unknown = await readAuthError(() => login({ email: "unknown@example.test", password: "wrong test password" }));
  user = {
    id: "inactive-user",
    isActive: false,
    passwordHash,
    memberships: [],
  };
  const inactive = await readAuthError(() => login({ email: "inactive@example.test", password: "valid test password" }));
  user = {
    id: "active-user",
    isActive: true,
    passwordHash,
    memberships: [{ id: "membership-1", businessId: "business-1" }],
  };
  const wrongPassword = await readAuthError(() => login({ email: "active@example.test", password: "wrong test password" }));

  assert.deepEqual(
    [unknown, inactive, wrongPassword].map(({ code, message }) => ({ code, message })),
    [
      { code: "INVALID_CREDENTIALS", message: "Invalid email or password" },
      { code: "INVALID_CREDENTIALS", message: "Invalid email or password" },
      { code: "INVALID_CREDENTIALS", message: "Invalid email or password" },
    ],
  );
});

test("owner registration requires a short-lived email verification proof", async () => {
  await assert.rejects(
    register({ fullName: "User", verificationProof: "", password: "valid test password", businessName: "Workshop" }),
    (error: unknown) => error instanceof AuthError && error.code === "REGISTRATION_PROOF_INVALID",
  );
});

test("successful login verifies the password and issues a hashed refresh token", async (t) => {
  configureTestSecret(t);
  const passwordHash = await argon2.hash("correct test password", { type: argon2.argon2id });
  const restoreUser = stubMethod(prisma.user, "findUnique", (async () => ({
    id: "user-1",
    isActive: true,
    emailVerifiedAt: new Date(),
    passwordHash,
    memberships: [{ id: "membership-1", businessId: "business-1" }],
  })) as never);
  let sessionData: { tokenHash: string; membershipId: string } | undefined;
  const restoreSession = stubMethod(prisma.session, "create", (async (args: { data: typeof sessionData }) => {
    sessionData = args.data;
    return { id: "session-1" };
  }) as never);
  t.after(restoreUser);
  t.after(restoreSession);

  const result = await login({ email: "user@example.test", password: "correct test password" });
  assert.equal((await verifyAccessToken(result.accessToken)).sub, "user-1");
  assert.equal(sessionData?.tokenHash, hashToken(result.refreshToken));
  assert.equal(sessionData?.membershipId, "membership-1");
  assert.ok(sessionData?.expiresAt instanceof Date);
});

test("authenticated profile reads the current user's saved language from membership user data", async (t) => {
  let query: unknown;
  const restoreMembership = stubMethod(prisma.membership, "findFirst", (async (args: unknown) => {
    query = args;
    return {
      role: "OWNER",
      business: { id: "business-1", name: "Workshop" },
      user: { id: "user-am", fullName: "Amharic User", email: "user@example.test", language: "am", theme: "SYSTEM" },
    };
  }) as never);
  t.after(restoreMembership);

  const profile = await getCurrentUser({ userId: "user-am", membershipId: "membership-1" });
  assert.deepEqual(profile.user, {
    id: "user-am",
    fullName: "Amharic User",
    email: "user@example.test",
    language: "am",
    theme: "SYSTEM",
  });
  assert.equal(JSON.stringify(query).includes('"language":true'), true);
  assert.equal(JSON.stringify(query).includes('"theme":true'), true);
});

test("unverified login is rejected after valid password verification", async (t) => {
  const passwordHash = await argon2.hash("correct test password", { type: argon2.argon2id });
  const restore = stubMethod(prisma.user, "findUnique", (async () => ({
    id: "user-unverified", isActive: true, emailVerifiedAt: null, passwordHash,
    memberships: [{ id: "membership-1", businessId: "business-1" }],
  })) as never);
  t.after(restore);
  await assert.rejects(login({ email: "user@example.test", password: "correct test password" }),
    (error: unknown) => error instanceof AuthError && error.code === "EMAIL_NOT_VERIFIED");
});

function verificationTransaction(state: { status: "valid" | "expired" | "revoked" | "used"; used: boolean }) {
  return {
    $queryRaw: async () => [{ id: "user-1" }],
    emailVerificationToken: {
      findUnique: async () => ({ userId: "user-1" }),
      updateMany: async (args: { data: { usedAt?: Date }; where: { tokenHash?: string } }) => {
        if (args.data.usedAt && state.status === "valid" && !state.used) {
          state.used = true;
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    user: { updateMany: async () => ({ count: 1 }) },
  };
}

test("valid verification atomically consumes a token and marks its user verified", async (t) => {
  const token = createOpaqueToken();
  const state = { status: "valid" as const, used: false };
  const tokenWhereCalls: unknown[] = [];
  let userUpdate: unknown;
  const tx = verificationTransaction(state);
  tx.emailVerificationToken.updateMany = async (args: { data: { usedAt?: Date }; where: unknown }) => {
    tokenWhereCalls.push(args.where);
    if (args.data.usedAt && state.status === "valid" && !state.used) { state.used = true; return { count: 1 }; }
    return { count: 0 };
  };
  tx.user.updateMany = async (args: unknown) => { userUpdate = args; return { count: 1 }; };
  const restore = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restore);
  await verifyEmail(token);
  assert.equal(state.used, true);
  const consumedWhere = tokenWhereCalls[0] as { userId: string; tokenHash: string; usedAt: null; revokedAt: null; expiresAt: { gt: Date } };
  assert.equal(consumedWhere.userId, "user-1");
  assert.equal(consumedWhere.tokenHash, hashToken(token));
  assert.equal(consumedWhere.usedAt, null);
  assert.equal(consumedWhere.revokedAt, null);
  assert.ok(consumedWhere.expiresAt.gt instanceof Date);
  assert.deepEqual(tokenWhereCalls[1], { userId: "user-1", tokenHash: { not: hashToken(token) }, usedAt: null, revokedAt: null });
  assert.deepEqual(userUpdate, { where: { id: "user-1", emailVerifiedAt: null }, data: { emailVerifiedAt: (userUpdate as { data: { emailVerifiedAt: Date } }).data.emailVerifiedAt } });
  assert.ok((userUpdate as { data: { emailVerifiedAt: Date } }).data.emailVerifiedAt instanceof Date);
});

test("expired, revoked, used and invalid verification tokens are rejected", async (t) => {
  for (const status of ["expired", "revoked", "used"] as const) {
    const state = { status, used: status === "used" };
    const tx = verificationTransaction(state);
    const restore = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
    await assert.rejects(verifyEmail(createOpaqueToken()), (error: unknown) => error instanceof AuthError && error.code === "VERIFICATION_TOKEN_INVALID");
    restore();
  }
  await assert.rejects(verifyEmail("not-a-valid-token"), (error: unknown) => error instanceof AuthError && error.code === "VERIFICATION_TOKEN_INVALID");
});

test("concurrent verification attempts consume a token only once", async (t) => {
  const token = createOpaqueToken();
  const state = { status: "valid" as const, used: false };
  const tx = verificationTransaction(state);
  const restore = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restore);
  const results = await Promise.allSettled([verifyEmail(token), verifyEmail(token)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
});

test("resending revokes prior outstanding tokens and stores only a new hash", async (t) => {
  let revokedWhere: unknown;
  let createdData: { tokenHash: string; createdAt: Date; expiresAt: Date } | undefined;
  let delivered = "";
  const restoreUser = stubMethod(prisma.user, "findUnique", (async () => ({ id: "user-1" })) as never);
  const restoreDelivery = stubMethod(verificationEmailDelivery, "send", (async ({ token: value }: { token: string }) => { delivered = value; }) as never);
  const tx = {
    $queryRaw: async () => [{ id: "user-1", fullName: "User", email: "user@example.test", emailVerifiedAt: null }],
    emailVerificationToken: {
      updateMany: async (args: { where: unknown }) => { revokedWhere = args.where; return { count: 1 }; },
      create: async (args: { data: typeof createdData }) => { createdData = args.data; return { id: "token-new" }; },
    },
  };
  const restoreTransaction = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restoreUser); t.after(restoreDelivery); t.after(restoreTransaction);
  await resendVerification("USER@example.test");
  assert.deepEqual(revokedWhere, { userId: "user-1", usedAt: null, revokedAt: null });
  assert.ok(createdData);
  assert.equal(createdData.tokenHash, hashToken(delivered));
  assert.equal(createdData.expiresAt.getTime() - createdData.createdAt.getTime(), VERIFICATION_TOKEN_DURATION_MS);
  assert.equal(JSON.stringify(createdData).includes(delivered), false);
});

test("owner registration no longer sends a post-creation verification link", async (t) => {
  const restoreDelivery = stubMethod(verificationEmailDelivery, "send", (async () => {
    throw new Error("existing account-verification email must not be used for pre-registration");
  }) as never);
  t.after(restoreDelivery);
  await assert.rejects(register({
    fullName: "User", verificationProof: "", password: "Valid test password1", businessName: "Workshop",
  }), (error: unknown) => error instanceof AuthError && error.code === "REGISTRATION_PROOF_INVALID");
});
