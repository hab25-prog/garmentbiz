import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../src/database/prisma.js";
import {
  AuthError,
  emailDomainCanReceiveMail,
  register,
  requestRegistrationEmailCode,
  verifyRegistrationEmailCode,
  REGISTRATION_CODE_DURATION_MS,
  REGISTRATION_PROOF_DURATION_MS,
  REGISTRATION_CODE_SEND_WINDOW_MS,
  cleanupExpiredRegistrationChallenges,
  isValidRegistrationPassword,
} from "../src/modules/auth/auth.service.js";
import { registrationCodeEmailDelivery } from "../src/modules/auth/email.service.js";
import { hashToken, createOpaqueToken } from "../src/modules/auth/auth.security.js";
import { DEFAULT_MEASUREMENT_UNITS } from "../src/modules/units/units.service.js";

const TEST_SECRET = "test-registration-secret-with-at-least-32-bytes";

test("registration password policy accepts the 8-character boundary and rejects missing character classes", () => {
  assert.equal(isValidRegistrationPassword("Abcdef1g"), true);
  assert.equal(isValidRegistrationPassword("abcdef1g"), false);
  assert.equal(isValidRegistrationPassword("ABCDEF1G"), false);
  assert.equal(isValidRegistrationPassword("Abcdefgh"), false);
  assert.equal(isValidRegistrationPassword("Ab1defg"), false);
  assert.equal(isValidRegistrationPassword(`Abcdef1g${"x".repeat(121)}`), false);
});
function stubMethod(target: object, name: string, replacement: (...args: never[]) => unknown) {
  const original = Reflect.get(target, name);
  Reflect.set(target, name, replacement);
  return () => Reflect.set(target, name, original);
}
function secret(t: { after(callback: () => void): void }) {
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  t.after(() => original === undefined ? delete process.env.JWT_SECRET : process.env.JWT_SECRET = original);
}

test("email-domain check accepts MX or address fallback and rejects a confirmed missing domain", async () => {
  assert.equal(await emailDomainCanReceiveMail("a@valid.test", {
    mx: async () => [{ exchange: "mx.valid.test", priority: 10 }],
    address: async () => [],
  } as never), true);
  assert.equal(await emailDomainCanReceiveMail("a@fallback.test", {
    mx: async () => { throw Object.assign(new Error("no MX"), { code: "ENODATA" }); },
    address: async () => [{ address: "192.0.2.2", family: 4 }],
  } as never), true);
  assert.equal(await emailDomainCanReceiveMail("a@missing.test", {
    mx: async () => { throw Object.assign(new Error("missing"), { code: "ENOTFOUND" }); },
    address: async () => { throw Object.assign(new Error("missing"), { code: "ENOTFOUND" }); },
  } as never), false);
});

test("registration email request stores an HMAC code hash, sends no code in response, and honors cooldown", async (t) => {
  secret(t);
  const now = new Date();
  const persisted: { data?: Record<string, unknown> } = {};
  let cleanupCalls = 0;
  let delivered = "";
  const logs: unknown[][] = [];
  const oldLog = console.log;
  console.log = (...args: unknown[]) => { logs.push(args); };
  t.after(() => { console.log = oldLog; });
  const deliveryRestore = stubMethod(registrationCodeEmailDelivery, "send", (async ({ code }: { code: string }) => { delivered = code; }) as never);
  t.after(deliveryRestore);
  const tx = {
    registrationEmailChallenge: {
      deleteMany: async () => { cleanupCalls += 1; return { count: 0 }; },
      findUnique: async () => null,
      create: async (args: { data: Record<string, unknown> }) => { persisted.data = args.data; return args.data; },
    },
    user: { findUnique: async () => null },
  };
  const restore = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restore);

  const result = await requestRegistrationEmailCode("owner@example.test", async () => true);
  assert.deepEqual(result, { accepted: true, retryAfterSeconds: 60 });
  assert.match(delivered, /^\d{6}$/);
  assert.notEqual(persisted.data?.codeHash, delivered);
  assert.match(String(persisted.data?.codeHash), /^[a-f0-9]{64}$/);
  assert.equal(persisted.data?.email, "owner@example.test");
  assert.equal(cleanupCalls, 0, "request handling does not run a table cleanup");
  assert.equal((persisted.data?.codeExpiresAt as Date).getTime() - (persisted.data?.lastSentAt as Date).getTime(), REGISTRATION_CODE_DURATION_MS);
  const responseText = JSON.stringify(result);
  assert.equal(responseText.includes(delivered), false);
  assert.equal(JSON.stringify(logs).includes(delivered), false);
});

test("invalid domain is rejected before persistence", async (t) => {
  let transactionCalled = false;
  const restore = stubMethod(prisma, "$transaction", (async () => { transactionCalled = true; }) as never);
  t.after(restore);
  await assert.rejects(
    requestRegistrationEmailCode("person@invalid.test", async () => false),
    (error: unknown) => error instanceof AuthError && error.code === "REGISTRATION_EMAIL_INVALID",
  );
  assert.equal(transactionCalled, false);
});

test("email resend cooldown and per-email hourly limit suppress additional sends", async (t) => {
  secret(t);
  let delivered = false;
  const restoreDelivery = stubMethod(registrationCodeEmailDelivery, "send", (async () => { delivered = true; }) as never);
  t.after(restoreDelivery);
  const challenge = {
    id: "challenge-1", email: "owner@example.test", verifiedAt: null,
    // Let the 60-second resend cooldown elapse while keeping this request
    // inside the hourly window, so this specifically verifies the hourly cap.
    lastSentAt: new Date(Date.now() - 61_000), sendWindowStartedAt: new Date(Date.now() - 3_599_000), sendCount: 5,
  };
  const tx = {
    registrationEmailChallenge: {
      deleteMany: async () => ({ count: 0 }),
      findUnique: async () => challenge,
      update: async () => { throw new Error("throttled request must not update challenge"); },
    },
    $queryRaw: async () => [{ id: challenge.id }],
    user: { findUnique: async () => null },
  };
  const restore = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restore);
  const result = await requestRegistrationEmailCode(challenge.email, async () => true);
  assert.equal(result.accepted, true);
  assert.ok(result.retryAfterSeconds >= 1 && result.retryAfterSeconds <= 2);
  assert.equal(delivered, false);
});

test("email resend cooldown suppresses a send before the hourly limit", async (t) => {
  secret(t);
  let delivered = false;
  const restoreDelivery = stubMethod(registrationCodeEmailDelivery, "send", (async () => { delivered = true; }) as never);
  t.after(restoreDelivery);
  const challenge = {
    id: "challenge-cooldown", email: "owner@example.test", verifiedAt: null,
    lastSentAt: new Date(Date.now() - 10_000), sendWindowStartedAt: new Date(Date.now() - 10_000), sendCount: 1,
  };
  const tx = {
    registrationEmailChallenge: {
      deleteMany: async () => ({ count: 0 }),
      findUnique: async () => challenge,
      update: async () => { throw new Error("cooldown request must not update challenge"); },
    },
    $queryRaw: async () => [{ id: challenge.id }],
    user: { findUnique: async () => null },
  };
  const restore = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restore);

  const result = await requestRegistrationEmailCode(challenge.email, async () => true);
  assert.equal(result.accepted, true);
  assert.ok(result.retryAfterSeconds >= 49 && result.retryAfterSeconds <= 50);
  assert.equal(delivered, false);
});

test("expired code preserves the active hourly counter and cannot reset its send cap", async (t) => {
  secret(t);
  const sendWindowStartedAt = new Date(Date.now() - 20 * 60_000);
  const challenge: Record<string, unknown> = {
    id: "challenge-expired-code", email: "owner@example.test", codeHash: "0".repeat(64),
    codeExpiresAt: new Date(Date.now() - 1), failedAttempts: 0, sendWindowStartedAt,
    sendCount: 4, lastSentAt: new Date(Date.now() - 61_000), verifiedAt: null,
    proofHash: null, proofExpiresAt: null, proofConsumedAt: null,
  };
  let delivered = 0;
  let updates = 0;
  const restoreDelivery = stubMethod(registrationCodeEmailDelivery, "send", (async () => { delivered += 1; }) as never);
  t.after(restoreDelivery);
  const tx = {
    $queryRaw: async () => [{ id: challenge.id }],
    registrationEmailChallenge: {
      findUnique: async () => challenge,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        updates += 1;
        Object.assign(challenge, data);
        return challenge;
      },
    },
    user: { findUnique: async () => null },
  };
  const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restoreTx);

  await requestRegistrationEmailCode("owner@example.test", async () => true);
  assert.equal(delivered, 1);
  assert.equal(challenge.sendCount, 5);
  assert.equal(challenge.sendWindowStartedAt, sendWindowStartedAt);
  await requestRegistrationEmailCode("owner@example.test", async () => true);
  assert.equal(delivered, 1);
  assert.equal(updates, 1, "the hourly cap blocks the next send");
});

test("expired proof preserves the active hourly counter when a fresh code is requested", async (t) => {
  secret(t);
  const sendWindowStartedAt = new Date(Date.now() - 20 * 60_000);
  const challenge: Record<string, unknown> = {
    id: "challenge-expired-proof", email: "owner@example.test", codeHash: "0".repeat(64),
    codeExpiresAt: new Date(Date.now() - 1), failedAttempts: 0, sendWindowStartedAt,
    sendCount: 4, lastSentAt: new Date(Date.now() - 61_000), verifiedAt: new Date(Date.now() - 20 * 60_000),
    proofHash: "a".repeat(64), proofExpiresAt: new Date(Date.now() - 1), proofConsumedAt: null,
  };
  let delivered = 0;
  const restoreDelivery = stubMethod(registrationCodeEmailDelivery, "send", (async () => { delivered += 1; }) as never);
  t.after(restoreDelivery);
  const tx = {
    $queryRaw: async () => [{ id: challenge.id }],
    registrationEmailChallenge: {
      findUnique: async () => challenge,
      update: async ({ data }: { data: Record<string, unknown> }) => { Object.assign(challenge, data); return challenge; },
    },
    user: { findUnique: async () => null },
  };
  const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restoreTx);

  await requestRegistrationEmailCode("owner@example.test", async () => true);
  assert.equal(delivered, 1);
  assert.equal(challenge.sendCount, 5);
  assert.equal(challenge.sendWindowStartedAt, sendWindowStartedAt);
  assert.equal(challenge.verifiedAt, null);
  assert.equal(challenge.proofHash, null);
});

test("expired send window permits a new hourly window and resets its counter", async (t) => {
  secret(t);
  const expiredWindow = new Date(Date.now() - REGISTRATION_CODE_SEND_WINDOW_MS - 1);
  const challenge: Record<string, unknown> = {
    id: "challenge-expired-window", email: "owner@example.test", codeHash: "0".repeat(64),
    codeExpiresAt: new Date(Date.now() - 1), failedAttempts: 0, sendWindowStartedAt: expiredWindow,
    sendCount: 5, lastSentAt: new Date(Date.now() - 61_000), verifiedAt: null,
    proofHash: null, proofExpiresAt: null, proofConsumedAt: null,
  };
  let delivered = 0;
  const restoreDelivery = stubMethod(registrationCodeEmailDelivery, "send", (async () => { delivered += 1; }) as never);
  t.after(restoreDelivery);
  const tx = {
    $queryRaw: async () => [{ id: challenge.id }],
    registrationEmailChallenge: {
      findUnique: async () => challenge,
      update: async ({ data }: { data: Record<string, unknown> }) => { Object.assign(challenge, data); return challenge; },
    },
    user: { findUnique: async () => null },
  };
  const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restoreTx);

  await requestRegistrationEmailCode("owner@example.test", async () => true);
  assert.equal(delivered, 1);
  assert.equal(challenge.sendCount, 1);
  assert.ok((challenge.sendWindowStartedAt as Date).getTime() > expiredWindow.getTime());
});

test("concurrent resend requests serialize and send only one fresh code", async (t) => {
  secret(t);
  let challenge: Record<string, unknown> | null = null;
  let sent = 0;
  const restoreDelivery = stubMethod(registrationCodeEmailDelivery, "send", (async () => { sent += 1; }) as never);
  t.after(restoreDelivery);
  const tx = {
    $queryRaw: async () => [{ id: challenge?.id }],
    registrationEmailChallenge: {
      findUnique: async () => challenge,
      create: async ({ data }: { data: Record<string, unknown> }) => { challenge = { id: "challenge-concurrent", ...data }; return challenge; },
      update: async ({ data }: { data: Record<string, unknown> }) => { challenge = { ...challenge!, ...data }; return challenge; },
    },
    user: { findUnique: async () => null },
  };
  let transactionQueue = Promise.resolve();
  const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => {
    let release!: () => void;
    const previous = transactionQueue;
    transactionQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await callback(tx); } finally { release(); }
  }) as never);
  t.after(restoreTx);

  await Promise.all([
    requestRegistrationEmailCode("owner@example.test", async () => true),
    requestRegistrationEmailCode("owner@example.test", async () => true),
  ]);
  assert.equal(sent, 1);
  assert.equal(challenge?.sendCount, 1);
});

test("bounded challenge cleanup preserves active windows and removes eligible expired rows", async (t) => {
  const now = new Date("2026-12-08T12:00:00.000Z");
  let cleanupAt = now;
  let capturedWhere: Record<string, unknown> | undefined;
  let deleteCalls = 0;
  const activeWindowRow = {
    id: "active-window", sendWindowStartedAt: new Date(now.getTime() - REGISTRATION_CODE_SEND_WINDOW_MS + 2),
    codeExpiresAt: new Date(now.getTime() - 1), verifiedAt: null, proofHash: null, proofExpiresAt: null, proofConsumedAt: null,
  };
  const validProofRow = {
    id: "valid-proof", sendWindowStartedAt: new Date(now.getTime() - REGISTRATION_CODE_SEND_WINDOW_MS - 1000),
    codeExpiresAt: new Date(now.getTime() - 1), verifiedAt: new Date(now.getTime() - 1000),
    proofHash: "b".repeat(64), proofExpiresAt: new Date(now.getTime() + 60_000), proofConsumedAt: null,
  };
  const rows = [activeWindowRow, validProofRow];
  const tx = {
    registrationEmailChallenge: {
      findMany: async (args: { where: Record<string, unknown>; take: number }) => {
        capturedWhere = args.where;
        assert.equal(args.take, 100);
        const windowCutoff = (args.where.sendWindowStartedAt as { lte: Date }).lte;
        const codeCutoff = (args.where.codeExpiresAt as { lte: Date }).lte;
        assert.equal(windowCutoff.getTime(), cleanupAt.getTime() - REGISTRATION_CODE_SEND_WINDOW_MS);
        const eligible = rows.filter((row) => row.sendWindowStartedAt <= windowCutoff && row.codeExpiresAt <= codeCutoff && (
          row.verifiedAt === null || row.proofHash === null || row.proofExpiresAt === null ||
          row.proofExpiresAt <= codeCutoff || row.proofConsumedAt !== null
        ));
        return eligible.slice(0, args.take).map(({ id }) => ({ id }));
      },
      deleteMany: async (args: { where: { AND: Array<Record<string, unknown>> } }) => {
        deleteCalls += 1;
        const ids = (args.where.AND[1].id as { in: string[] }).in;
        assert.deepEqual(ids, ["eligible"]);
        return { count: 1 };
      },
    },
  };
  const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restoreTx);

  // Expired code rows remain while their hourly window is active, and a valid
  // proof remains even after its send window expires.
  assert.equal(await cleanupExpiredRegistrationChallenges(now), 0);
  assert.equal(deleteCalls, 0);
  assert.ok(capturedWhere);
  // An expired challenge becomes eligible after both its proof/code and send
  // window are over; cleanup removes only the returned bounded candidate IDs.
  rows.push({
    id: "eligible", sendWindowStartedAt: new Date(now.getTime() - REGISTRATION_CODE_SEND_WINDOW_MS - 1000),
    codeExpiresAt: new Date(now.getTime() - 1), verifiedAt: null, proofHash: null, proofExpiresAt: null, proofConsumedAt: null,
  });
  cleanupAt = new Date(now.getTime() + 1);
  assert.equal(await cleanupExpiredRegistrationChallenges(cleanupAt), 1);
  assert.equal(deleteCalls, 1);
});

test("SMTP failure keeps the response generic and logs no recipient or code", async (t) => {
  secret(t);
  const logs: unknown[][] = [];
  const oldError = console.error;
  console.error = (...args: unknown[]) => { logs.push(args); };
  t.after(() => { console.error = oldError; });
  let code = "";
  const restoreDelivery = stubMethod(registrationCodeEmailDelivery, "send", (async (args: { code: string }) => {
    code = args.code;
    throw Object.assign(new Error(`private recipient owner@example.test code ${code}`), { code: "EAUTH", responseCode: 535, command: "AUTH PLAIN" });
  }) as never);
  t.after(restoreDelivery);
  const tx = {
    registrationEmailChallenge: {
      deleteMany: async () => ({ count: 0 }),
      findUnique: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => data,
    },
    user: { findUnique: async () => null },
  };
  const restoreTransaction = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restoreTransaction);

  const result = await requestRegistrationEmailCode("owner@example.test", async () => true);
  assert.deepEqual(result, { accepted: true, retryAfterSeconds: 60 });
  const serialized = JSON.stringify(logs);
  assert.match(serialized, /EAUTH/);
  assert.match(serialized, /535/);
  assert.equal(serialized.includes("owner@example.test"), false);
  assert.equal(serialized.includes(code), false);
});

test("incorrect code increments attempts and correct code returns a short-lived proof hash", async (t) => {
  secret(t);
  const email = "owner@example.test";
  const code = "123456";
  const attempts = { failedAttempts: 0 };
  const challenge = {
    id: "challenge-1", email,
    codeHash: (await import("node:crypto")).createHmac("sha256", TEST_SECRET).update(`${email}\n${code}`).digest("hex"),
    codeExpiresAt: new Date(Date.now() + 600_000), failedAttempts: 0, verifiedAt: null,
    proofHash: null, proofExpiresAt: null, proofConsumedAt: null,
  };
  let calls = 0;
  const restoreFind = stubMethod(prisma.registrationEmailChallenge, "findUnique", (async () => ({ id: challenge.id })) as never);
  const tx = {
    $queryRaw: async () => [{ id: challenge.id }],
    registrationEmailChallenge: {
      findUnique: async () => ({ ...challenge, failedAttempts: attempts.failedAttempts }),
      update: async (args: { data: { failedAttempts?: { increment: number }; verifiedAt?: Date; proofHash?: string; proofExpiresAt?: Date } }) => {
        calls += 1;
        if (args.data.failedAttempts) attempts.failedAttempts += args.data.failedAttempts.increment;
        Object.assign(challenge, args.data);
        return challenge;
      },
    },
  };
  const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restoreFind); t.after(restoreTx);

  await assert.rejects(verifyRegistrationEmailCode(email, "000000"), (error: unknown) => error instanceof AuthError && error.code === "REGISTRATION_CODE_INVALID");
  assert.equal(attempts.failedAttempts, 1);
  const verified = await verifyRegistrationEmailCode(email, code);
  assert.match(verified.proof, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(challenge.proofHash, hashToken(verified.proof));
  assert.equal(challenge.proofExpiresAt?.getTime() - challenge.verifiedAt?.getTime(), REGISTRATION_PROOF_DURATION_MS);
  assert.notEqual(challenge.proofHash, verified.proof);
  assert.equal(calls, 2);
});

test("expired and exhausted verification codes cannot be used", async (t) => {
  secret(t);
  const email = "owner@example.test";
  const candidate = { id: "challenge-limited" };
  const restoreFind = stubMethod(prisma.registrationEmailChallenge, "findUnique", (async () => candidate) as never);
  t.after(restoreFind);
  const states = [
    { codeExpiresAt: new Date(Date.now() - 1), failedAttempts: 0 },
    { codeExpiresAt: new Date(Date.now() + 600_000), failedAttempts: 5 },
  ];
  for (const state of states) {
    const tx = {
      $queryRaw: async () => [{ id: candidate.id }],
      registrationEmailChallenge: {
        findUnique: async () => ({
          id: candidate.id, email, codeHash: "0".repeat(64), verifiedAt: null, ...state,
        }),
        update: async () => { throw new Error("expired or exhausted code must not be updated"); },
      },
    };
    const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
    await assert.rejects(
      verifyRegistrationEmailCode(email, "123456"),
      (error: unknown) => error instanceof AuthError && error.code === "REGISTRATION_CODE_INVALID",
    );
    restoreTx();
  }
});

test("verified proof atomically creates verified OWNER, business and units without issuing a session", async (t) => {
  secret(t);
  const email = "owner@example.test";
  const proof = createOpaqueToken();
  const now = new Date();
  const challenge = {
    id: "challenge-1", email, verifiedAt: new Date(now.getTime() - 1000),
    proofHash: hashToken(proof), proofExpiresAt: new Date(now.getTime() + 900_000), proofConsumedAt: null,
  };
  const created: string[] = [];
  let sessionCreated = false;
  const tx = {
    $queryRaw: async () => [{ id: challenge.id }],
    registrationEmailChallenge: {
      findUnique: async () => challenge,
      updateMany: async () => { challenge.proofConsumedAt = new Date(); created.push("proof-consumed"); return { count: 1 }; },
    },
    user: {
      findUnique: async () => null,
      create: async (args: { data: { email: string; emailVerifiedAt: Date; language?: string } }) => {
        assert.equal(args.data.email, email);
        assert.ok(args.data.emailVerifiedAt instanceof Date);
        created.push("user");
        return { id: "user-1" };
      },
    },
    business: { create: async () => { created.push("business"); return { id: "business-1" }; } },
    unitOfMeasure: {
      findMany: async () => [],
      createMany: async (args: { data: Array<{ businessId: string; name: string; code: string }>; skipDuplicates: boolean }) => {
        assert.equal(args.skipDuplicates, true);
        assert.equal(args.data.length, DEFAULT_MEASUREMENT_UNITS.length);
        created.push("units");
        return { count: args.data.length };
      },
    },
    membership: { create: async (args: { data: { role: string } }) => { assert.equal(args.data.role, "OWNER"); created.push("membership"); return { id: "membership-1" }; } },
    session: { create: async () => { sessionCreated = true; return { id: "session" }; } },
    emailVerificationToken: { create: async () => { throw new Error("registration must not create a second verification token"); } },
  };
  const restore = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
  t.after(restore);
  const result = await register({ fullName: "Owner", verificationProof: proof, password: "Valid test password1", businessName: "Workshop", language: "am" });
  assert.deepEqual(result, { created: true });
  assert.deepEqual(created, ["proof-consumed", "user", "business", "units", "membership"]);
  assert.equal(sessionCreated, false);
  await assert.rejects(register({
    fullName: "Owner", verificationProof: proof, password: "Valid test password1", businessName: "Workshop",
  }), (error: unknown) => error instanceof AuthError && error.code === "REGISTRATION_PROOF_INVALID");
});

test("expired proof cannot create an account and an existing account consumes the proof generically", async (t) => {
  secret(t);
  const proof = createOpaqueToken();
  const staleChallenge = {
    id: "challenge-expired", verifiedAt: new Date(Date.now() - 20 * 60_000),
    proofExpiresAt: new Date(Date.now() - 1), proofConsumedAt: null,
  };
  const expiredTx = {
    registrationEmailChallenge: {
      findUnique: async () => staleChallenge,
      updateMany: async () => { throw new Error("expired proof cannot be consumed"); },
    },
    $queryRaw: async () => [{ id: staleChallenge.id }],
  };
  const restoreExpired = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof expiredTx) => Promise<unknown>) => callback(expiredTx)) as never);
  await assert.rejects(register({ fullName: "Owner", verificationProof: proof, password: "Valid test password1", businessName: "Workshop" }),
    (error: unknown) => error instanceof AuthError && error.code === "REGISTRATION_PROOF_INVALID");
  restoreExpired();

  const activeProof = createOpaqueToken();
  const duplicateChallenge = {
    id: "challenge-duplicate", verifiedAt: new Date(),
    proofExpiresAt: new Date(Date.now() + 900_000), proofConsumedAt: null,
  };
  let userCreated = false;
  const duplicateTx = {
    registrationEmailChallenge: {
      findUnique: async () => duplicateChallenge,
      updateMany: async () => { duplicateChallenge.proofConsumedAt = new Date(); return { count: 1 }; },
    },
    $queryRaw: async () => [{ id: duplicateChallenge.id }],
    user: {
      findUnique: async () => ({ id: "existing-user" }),
      create: async () => { userCreated = true; throw new Error("existing account must not be recreated"); },
    },
  };
  const restoreDuplicate = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof duplicateTx) => Promise<unknown>) => callback(duplicateTx)) as never);
  t.after(restoreDuplicate);
  const result = await register({ fullName: "Owner", verificationProof: activeProof, password: "Valid test password1", businessName: "Workshop" });
  assert.deepEqual(result, { created: false });
  assert.ok(duplicateChallenge.proofConsumedAt);
  assert.equal(userCreated, false);
});

test("only the User.email unique violation consumes a proof as an existing-account conflict", async (t) => {
  secret(t);
  for (const [meta, expectedCode, expectedOutsideConsumption] of [
    [{ modelName: "User", target: ["email"] }, "EMAIL_EXISTS", 1],
    [{ modelName: "Business", target: ["name"] }, "P2002", 0],
  ] as const) {
    const proof = createOpaqueToken();
    const challenge = {
      id: "challenge-unique", email: "owner@example.test", verifiedAt: new Date(),
      proofHash: hashToken(proof), proofExpiresAt: new Date(Date.now() + 900_000), proofConsumedAt: null,
    };
    const uniqueError = new Prisma.PrismaClientKnownRequestError("Unique constraint", {
      code: "P2002", clientVersion: "test", meta,
    });
    const tx = {
      $queryRaw: async () => [{ id: challenge.id }],
      registrationEmailChallenge: {
        findUnique: async () => challenge,
        updateMany: async () => ({ count: 1 }),
      },
      user: { findUnique: async () => null, create: async () => { throw uniqueError; } },
    };
    let outsideConsumption = 0;
    const restoreTx = stubMethod(prisma, "$transaction", (async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx)) as never);
    const restoreConsume = stubMethod(prisma.registrationEmailChallenge, "updateMany", (async () => {
      outsideConsumption += 1;
      return { count: 1 };
    }) as never);
    try {
      await assert.rejects(
        register({ fullName: "Owner", verificationProof: proof, password: "Valid test password1", businessName: "Workshop" }),
        (error: unknown) => error instanceof AuthError
          ? error.code === expectedCode
          : error instanceof Prisma.PrismaClientKnownRequestError && error.code === expectedCode,
      );
    } finally {
      restoreConsume();
      restoreTx();
    }
    assert.equal(outsideConsumption, expectedOutsideConsumption);
  }
});
