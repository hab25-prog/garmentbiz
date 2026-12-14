import argon2 from "argon2";
import { createHmac, randomInt, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup, resolveMx } from "node:dns/promises";
import { Prisma } from "../../../generated/prisma/client.js";
import type { UserLanguage, UserTheme } from "../../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { ensureDefaultUnits } from "../units/units.service.js";
import { isValidNewAccountPassword } from "./password-policy.js";
import { logVerificationEmailAccepted, logVerificationEmailFailure, registrationCodeEmailDelivery, verificationEmailDelivery } from "./email.service.js";
import {
  assertJwtConfiguration,
  createAccessToken,
  createOpaqueToken,
  hashToken,
  REFRESH_DURATION_MS,
} from "./auth.security.js";

export class AuthError extends Error {
  constructor(
    public readonly code:
      | "EMAIL_EXISTS"
      | "EMAIL_NOT_VERIFIED"
      | "INVALID_CREDENTIALS"
      | "BUSINESS_SELECTION_REQUIRED"
      | "REFRESH_INVALID"
      | "REFRESH_REUSED"
      | "VERIFICATION_TOKEN_INVALID"
      | "REGISTRATION_EMAIL_INVALID"
      | "REGISTRATION_PASSWORD_INVALID"
      | "REGISTRATION_CODE_INVALID"
      | "REGISTRATION_PROOF_INVALID",
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface RegisterInput {
  fullName: string;
  verificationProof: string;
  password: string;
  businessName: string;
  language?: UserLanguage;
}

export function isUserLanguage(value: unknown): value is UserLanguage {
  return value === "en" || value === "am";
}

export function isUserTheme(value: unknown): value is UserTheme {
  return value === "LIGHT" || value === "DARK" || value === "SYSTEM";
}

export function isValidRegistrationPassword(password: unknown): password is string {
  return isValidNewAccountPassword(password);
}

export interface LoginInput {
  email: string;
  password: string;
  businessId?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  userId: string;
  membershipId: string;
  businessId: string;
}

export interface RegistrationResult {
  created: boolean;
}

export interface RegistrationEmailChallengeResult {
  accepted: true;
  retryAfterSeconds: number;
}

export interface RegistrationEmailProof {
  proof: string;
  expiresAt: Date;
}

export const REGISTRATION_CODE_DURATION_MS = 10 * 60 * 1000;
export const REGISTRATION_PROOF_DURATION_MS = 15 * 60 * 1000;
export const REGISTRATION_CODE_RESEND_COOLDOWN_MS = 60 * 1000;
export const REGISTRATION_CODE_SEND_WINDOW_MS = 60 * 60 * 1000;
export const REGISTRATION_CODE_MAX_SENDS = 5;
export const REGISTRATION_CODE_MAX_ATTEMPTS = 5;
export const REGISTRATION_GENERIC_MESSAGE = "If registration can be completed for that address, you can continue after entering the code sent by email.";
export const REGISTRATION_CHALLENGE_CLEANUP_BATCH_SIZE = 100;
export const REGISTRATION_CHALLENGE_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

function expiredRegistrationChallengeWhere(now: Date): Prisma.RegistrationEmailChallengeWhereInput {
  return {
    sendWindowStartedAt: { lte: new Date(now.getTime() - REGISTRATION_CODE_SEND_WINDOW_MS) },
    codeExpiresAt: { lte: now },
    OR: [
      { verifiedAt: null },
      { proofHash: null },
      { proofExpiresAt: null },
      { proofExpiresAt: { lte: now } },
      { proofConsumedAt: { not: null } },
    ],
  };
}

/** Delete a small batch only after both code/proof state and the send window are expired. */
export async function cleanupExpiredRegistrationChallenges(now = new Date()): Promise<number> {
  return prisma.$transaction(async (transaction) => {
    const where = expiredRegistrationChallengeWhere(now);
    const candidates = await transaction.registrationEmailChallenge.findMany({
      where,
      orderBy: [{ sendWindowStartedAt: "asc" }, { createdAt: "asc" }],
      take: REGISTRATION_CHALLENGE_CLEANUP_BATCH_SIZE,
      select: { id: true },
    });
    if (candidates.length === 0) return 0;
    const deleted = await transaction.registrationEmailChallenge.deleteMany({
      where: { AND: [where, { id: { in: candidates.map(({ id }) => id) } }] },
    });
    return deleted.count;
  });
}

let registrationChallengeCleanupTimer: ReturnType<typeof setInterval> | undefined;

/** Render's long-running API process runs bounded cleanup every 15 minutes. */
export function startRegistrationChallengeCleanup(): void {
  if (registrationChallengeCleanupTimer) return;
  registrationChallengeCleanupTimer = setInterval(() => {
    void cleanupExpiredRegistrationChallenges().catch(() => {
      // Fixed message only: cleanup errors must not leak database details or email addresses.
      console.error("Expired registration challenge cleanup failed");
    });
  }, REGISTRATION_CHALLENGE_CLEANUP_INTERVAL_MS);
  registrationChallengeCleanupTimer.unref?.();
}

function isDuplicateUserEmailConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;
  const meta = error.meta as { modelName?: unknown; target?: unknown } | undefined;
  if (meta?.modelName === "User" && Array.isArray(meta.target)) {
    return meta.target.length === 1 && meta.target[0] === "email";
  }
  return meta?.target === "User_email_key";
}

function registrationCodeHash(email: string, code: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 bytes");
  }
  return createHmac("sha256", secret).update(`${email}\n${code}`).digest("hex");
}

function safeDigestEqual(expectedHex: string, actualHex: string): boolean {
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(actualHex, "hex");
  return expected.length === 32 && actual.length === 32 && timingSafeEqual(expected, actual);
}

/** MX proves domain-level routing only; a transient DNS failure is not treated as proof the address is invalid. */
export async function emailDomainCanReceiveMail(
  email: string,
  dns: { mx: typeof resolveMx; address: typeof lookup } = { mx: resolveMx, address: lookup },
): Promise<boolean> {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  try {
    const records = await dns.mx(domain);
    if (records.length > 0) return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
    if (!(["ENODATA", "ENOTFOUND", "ENODOMAIN", "ESERVFAIL"].includes(String(code)))) return true;
  }
  try {
    const addresses = await dns.address(domain, { all: true });
    return addresses.length > 0;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
    return code !== "ENOTFOUND" && code !== "ENODOMAIN";
  }
}

/** Public response is identical for unknown, existing, throttled, and eligible addresses. */
export async function requestRegistrationEmailCode(
  normalizedEmail: string,
  domainCheck: (email: string) => Promise<boolean> = emailDomainCanReceiveMail,
): Promise<RegistrationEmailChallengeResult> {
  if (!(await domainCheck(normalizedEmail))) {
    throw new AuthError("REGISTRATION_EMAIL_INVALID", "This email domain does not appear to accept email.");
  }
  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const now = new Date();
  let state: { shouldSend: boolean; retryAfterSeconds: number };
  try {
    state = await prisma.$transaction(async (transaction) => {
      let challenge = await transaction.registrationEmailChallenge.findUnique({ where: { email: normalizedEmail } });
      if (challenge) {
        await transaction.$queryRaw`SELECT "id" FROM "RegistrationEmailChallenge" WHERE "id" = ${challenge.id} FOR UPDATE`;
        challenge = await transaction.registrationEmailChallenge.findUnique({ where: { id: challenge.id } });
      }
      const accountExists = Boolean(await transaction.user.findUnique({ where: { email: normalizedEmail }, select: { id: true } }));

      const cooldownRemaining = challenge
        ? REGISTRATION_CODE_RESEND_COOLDOWN_MS - (now.getTime() - challenge.lastSentAt.getTime())
        : 0;
      if (cooldownRemaining > 0) {
        return { shouldSend: false, retryAfterSeconds: Math.ceil(cooldownRemaining / 1000) };
      }
      const resetWindow = !challenge || now.getTime() - challenge.sendWindowStartedAt.getTime() >= REGISTRATION_CODE_SEND_WINDOW_MS;
      const currentSendCount = !challenge || resetWindow ? 0 : challenge.sendCount;
      if (currentSendCount >= REGISTRATION_CODE_MAX_SENDS) {
        const secondsUntilReset = Math.max(1, Math.ceil((challenge!.sendWindowStartedAt.getTime() + REGISTRATION_CODE_SEND_WINDOW_MS - now.getTime()) / 1000));
        return { shouldSend: false, retryAfterSeconds: secondsUntilReset };
      }

      if (accountExists) {
        // Keep per-email throttling effective even when no code may be sent for
        // an existing account; the public response remains identical.
        if (!challenge) {
          await transaction.registrationEmailChallenge.create({
            data: {
              email: normalizedEmail,
              codeHash: registrationCodeHash(normalizedEmail, code),
              codeExpiresAt: new Date(now.getTime() + REGISTRATION_CODE_DURATION_MS),
              failedAttempts: 0,
              sendWindowStartedAt: now,
              sendCount: 1,
              lastSentAt: now,
            },
          });
        } else {
          await transaction.registrationEmailChallenge.update({
            where: { id: challenge.id },
            data: {
              sendWindowStartedAt: resetWindow ? now : challenge.sendWindowStartedAt,
              sendCount: currentSendCount + 1,
              lastSentAt: now,
            },
          });
        }
        return { shouldSend: false, retryAfterSeconds: 60 };
      }

      if (!challenge) {
        await transaction.registrationEmailChallenge.create({
          data: {
            email: normalizedEmail,
            codeHash: registrationCodeHash(normalizedEmail, code),
            codeExpiresAt: new Date(now.getTime() + REGISTRATION_CODE_DURATION_MS),
            failedAttempts: 0,
            sendWindowStartedAt: now,
            sendCount: 1,
            lastSentAt: now,
          },
        });
        return { shouldSend: true, retryAfterSeconds: 60 };
      }

      const hasValidProof = Boolean(
        challenge.verifiedAt && challenge.proofHash && challenge.proofExpiresAt &&
        challenge.proofExpiresAt > now && !challenge.proofConsumedAt,
      );
      if (hasValidProof) return { shouldSend: false, retryAfterSeconds: 60 };
      await transaction.registrationEmailChallenge.update({
        where: { id: challenge.id },
        data: {
          codeHash: registrationCodeHash(normalizedEmail, code),
          codeExpiresAt: new Date(now.getTime() + REGISTRATION_CODE_DURATION_MS),
          failedAttempts: 0,
          sendWindowStartedAt: resetWindow ? now : challenge.sendWindowStartedAt,
          sendCount: currentSendCount + 1,
          lastSentAt: now,
          verifiedAt: null,
          proofHash: null,
          proofExpiresAt: null,
          proofConsumedAt: null,
        },
      });
      return { shouldSend: true, retryAfterSeconds: 60 };
    });
  } catch (error) {
    // Two first-time requests can race to insert the email-keyed challenge.
    // The unique index chooses one sender; the loser gets the same generic result.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { accepted: true, retryAfterSeconds: 60 };
    }
    throw error;
  }

  if (state.shouldSend) {
    try {
      await registrationCodeEmailDelivery.send({ email: normalizedEmail, code });
      console.log("Registration verification code accepted by SMTP provider");
    } catch (error) {
      logVerificationEmailFailure(error, "registration_code");
    }
  }
  return { accepted: true, retryAfterSeconds: state.retryAfterSeconds };
}

export async function verifyRegistrationEmailCode(email: string, code: string): Promise<RegistrationEmailProof> {
  if (!/^\d{6}$/.test(code)) {
    throw new AuthError("REGISTRATION_CODE_INVALID", "The verification code is invalid or expired.");
  }
  const candidate = await prisma.registrationEmailChallenge.findUnique({
    where: { email },
    select: { id: true },
  });
  if (!candidate) throw new AuthError("REGISTRATION_CODE_INVALID", "The verification code is invalid or expired.");

  const rawProof = createOpaqueToken();
  const now = new Date();
  const result = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT "id" FROM "RegistrationEmailChallenge" WHERE "id" = ${candidate.id} FOR UPDATE`;
    const challenge = await transaction.registrationEmailChallenge.findUnique({ where: { id: candidate.id } });
    if (
      !challenge || challenge.verifiedAt || challenge.codeExpiresAt <= now ||
      challenge.failedAttempts >= REGISTRATION_CODE_MAX_ATTEMPTS
    ) return { valid: false as const };

    const matches = safeDigestEqual(challenge.codeHash, registrationCodeHash(email, code));
    if (!matches) {
      await transaction.registrationEmailChallenge.update({
        where: { id: challenge.id },
        data: { failedAttempts: { increment: 1 } },
      });
      return { valid: false as const };
    }

    const proofExpiresAt = new Date(now.getTime() + REGISTRATION_PROOF_DURATION_MS);
    await transaction.registrationEmailChallenge.update({
      where: { id: challenge.id },
      data: {
        verifiedAt: now,
        proofHash: hashToken(rawProof),
        proofExpiresAt,
        proofConsumedAt: null,
      },
    });
    return { valid: true as const, proofExpiresAt };
  });
  if (!result.valid) {
    throw new AuthError("REGISTRATION_CODE_INVALID", "The verification code is invalid or expired.");
  }
  return { proof: rawProof, expiresAt: result.proofExpiresAt };
}

export const VERIFICATION_TOKEN_DURATION_MS = 24 * 60 * 60 * 1000;
export const VERIFICATION_RESEND_GENERIC_MESSAGE =
  "If the address is eligible, verification instructions will be sent. If you do not receive them, you can request another email.";

interface RefreshTokenRecord {
  sessionId: string;
  token: string;
  expiresAt: Date;
}

const dummyPasswordHash = argon2.hash(randomBytes(32).toString("base64url"), {
  type: argon2.argon2id,
});

/** Temporary local diagnostics; never log credentials or authentication tokens. */
function logLocalLoginDebug(email: string, stage: string, details: Record<string, string | boolean | number>): void {
  if (process.env.NODE_ENV === "production") return;
  console.log("[auth-debug] login", { email, stage, ...details });
}

async function createRefreshToken(
  client: typeof prisma | Prisma.TransactionClient,
  membershipId: string,
): Promise<RefreshTokenRecord> {
  const token = createOpaqueToken();
  const expiresAt = new Date(Date.now() + REFRESH_DURATION_MS);
  const session = await client.session.create({
    data: {
      membershipId,
      tokenHash: hashToken(token),
      expiresAt,
    },
  });
  return { sessionId: session.id, token, expiresAt };
}

async function issueAuthTokens(
  identity: { userId: string; membershipId: string; businessId: string },
  refresh: RefreshTokenRecord,
): Promise<AuthTokens> {
  return {
    accessToken: await createAccessToken(identity),
    refreshToken: refresh.token,
    refreshExpiresAt: refresh.expiresAt,
    ...identity,
  };
}

export async function register(input: RegisterInput): Promise<RegistrationResult> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.verificationProof)) {
    throw new AuthError("REGISTRATION_PROOF_INVALID", "The registration verification proof is invalid or expired.");
  }
  if (!isValidRegistrationPassword(input.password)) {
    throw new AuthError(
      "REGISTRATION_PASSWORD_INVALID",
      "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, and a number.",
    );
  }
  const passwordHash = await argon2.hash(input.password, {
    type: argon2.argon2id,
  });
  const proofHash = hashToken(input.verificationProof);
  const now = new Date();

  try {
    const registered = await prisma.$transaction(async (transaction) => {
      const candidate = await transaction.registrationEmailChallenge.findUnique({
        where: { proofHash },
        select: { id: true },
      });
      if (!candidate) return { state: "invalid" as const };
      await transaction.$queryRaw`SELECT "id" FROM "RegistrationEmailChallenge" WHERE "id" = ${candidate.id} FOR UPDATE`;
      const challenge = await transaction.registrationEmailChallenge.findUnique({ where: { id: candidate.id } });
      if (
        !challenge || !challenge.verifiedAt || challenge.proofExpiresAt === null ||
        challenge.proofExpiresAt <= now || challenge.proofConsumedAt !== null
      ) return { state: "invalid" as const };

      const consumed = await transaction.registrationEmailChallenge.updateMany({
        where: { id: challenge.id, proofHash, proofConsumedAt: null, proofExpiresAt: { gt: now } },
        data: { proofConsumedAt: now },
      });
      if (consumed.count !== 1) return { state: "invalid" as const };

      if (await transaction.user.findUnique({ where: { email: challenge.email }, select: { id: true } })) {
        return { state: "duplicate" as const };
      }

      const user = await transaction.user.create({
        data: {
          fullName: input.fullName,
          email: challenge.email,
          passwordHash,
          language: input.language ?? "en",
          emailVerifiedAt: now,
        },
        select: { id: true },
      });
      const business = await transaction.business.create({
        data: { name: input.businessName },
        select: { id: true },
      });
      await ensureDefaultUnits(transaction, business.id);
      await transaction.membership.create({
        data: { userId: user.id, businessId: business.id, role: "OWNER" },
        select: { id: true },
      });
      return { state: "created" as const };
    }, {
      // Registration provisions several related records; allow time for a
      // connection under brief pool pressure while keeping the transaction bounded.
      maxWait: 10_000,
      timeout: 20_000,
    });
    if (registered.state === "invalid") {
      throw new AuthError("REGISTRATION_PROOF_INVALID", "The registration verification proof is invalid or expired.");
    }
    return { created: registered.state === "created" };
  } catch (error) {
    if (isDuplicateUserEmailConflict(error)) {
      // A competing registration may have won the unique email constraint.
      // Consume the proof in a separate transaction so it cannot be replayed.
      await prisma.registrationEmailChallenge.updateMany({
        where: { proofHash, proofConsumedAt: null },
        data: { proofConsumedAt: new Date() },
      });
      throw new AuthError("EMAIL_EXISTS", "Unable to complete account registration");
    }
    throw error;
  }
}

export async function login(input: LoginInput): Promise<AuthTokens> {
  assertJwtConfiguration();
  const email = input.email.toLowerCase();
  logLocalLoginDebug(email, "started", { businessIdProvided: Boolean(input.businessId) });
  const user = await prisma.user.findUnique({
    where: { email },
    include: {
      memberships: {
        where: { isActive: true, business: { isActive: true } },
        select: { id: true, businessId: true },
      },
    },
  });
  logLocalLoginDebug(email, "account_lookup", {
    userFound: Boolean(user),
    userActive: user?.isActive ?? false,
    emailVerified: Boolean(user?.emailVerifiedAt),
    activeMembershipCount: user?.memberships.length ?? 0,
  });

  let passwordIsValid = false;
  if (user && typeof user.passwordHash === "string" && user.passwordHash.length > 0) {
    try {
      passwordIsValid = await argon2.verify(user.passwordHash, input.password);
    } catch {
      await argon2.verify(await dummyPasswordHash, input.password).catch(() => false);
    }
  } else {
    await argon2.verify(await dummyPasswordHash, input.password).catch(() => false);
  }
  logLocalLoginDebug(email, "credentials_checked", {
    userFound: Boolean(user),
    userActive: user?.isActive ?? false,
    passwordMatched: passwordIsValid,
  });
  if (!user || !user.isActive || !passwordIsValid) {
    logLocalLoginDebug(email, "rejected", {
      reason: !user ? "user_not_found" : !user.isActive ? "user_inactive" : "password_mismatch",
    });
    throw new AuthError("INVALID_CREDENTIALS", "Invalid email or password");
  }
  if (!user.emailVerifiedAt) {
    logLocalLoginDebug(email, "rejected", { reason: "email_not_verified" });
    throw new AuthError("EMAIL_NOT_VERIFIED", "Please verify your email before signing in.");
  }

  let membership;
  if (input.businessId) {
    membership = user.memberships.find((item) => item.businessId === input.businessId);
    if (!membership) {
      logLocalLoginDebug(email, "rejected", { reason: "business_membership_not_found" });
      throw new AuthError("INVALID_CREDENTIALS", "Invalid email or password");
    }
  } else if (user.memberships.length === 1) {
    membership = user.memberships[0];
  } else if (user.memberships.length > 1) {
    logLocalLoginDebug(email, "rejected", { reason: "business_selection_required" });
    throw new AuthError("BUSINESS_SELECTION_REQUIRED", "Select a business membership to continue");
  } else {
    logLocalLoginDebug(email, "rejected", { reason: "no_active_business_membership" });
    throw new AuthError("INVALID_CREDENTIALS", "Invalid email or password");
  }
  if (!membership) {
    logLocalLoginDebug(email, "rejected", { reason: "membership_not_selected" });
    throw new AuthError("INVALID_CREDENTIALS", "Invalid email or password");
  }

  const refresh = await createRefreshToken(prisma, membership.id);
  const tokens = await issueAuthTokens(
    { userId: user.id, membershipId: membership.id, businessId: membership.businessId },
    refresh,
  );
  logLocalLoginDebug(email, "succeeded", { businessMembershipSelected: true });
  return tokens;
}

async function revokeUserRefreshTokens(userId: string): Promise<void> {
  const memberships = await prisma.membership.findMany({
    where: { userId },
    select: { id: true },
  });
  await prisma.session.updateMany({
    where: {
      membershipId: { in: memberships.map((membership) => membership.id) },
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
}

export async function refresh(refreshToken: string | undefined): Promise<AuthTokens> {
  assertJwtConfiguration();
  if (!refreshToken) {
    throw new AuthError("REFRESH_INVALID", "Refresh token is invalid or expired");
  }

  const tokenHash = hashToken(refreshToken);
  const current = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      membership: {
        include: {
          user: { select: { id: true, isActive: true, emailVerifiedAt: true } },
          business: { select: { id: true, isActive: true } },
        },
      },
    },
  });
  if (!current) {
    throw new AuthError("REFRESH_INVALID", "Refresh token is invalid or expired");
  }
  if (current.revokedAt) {
    if (current.rotatedToSessionId) {
      await revokeUserRefreshTokens(current.membership.userId);
      throw new AuthError("REFRESH_REUSED", "Refresh token reuse detected; sign in again");
    }
    throw new AuthError("REFRESH_INVALID", "Refresh token is invalid or expired");
  }
  if (
    current.expiresAt <= new Date() ||
    !current.membership.isActive ||
    !current.membership.user.isActive ||
    !current.membership.user.emailVerifiedAt ||
    !current.membership.business.isActive
  ) {
    await prisma.session.updateMany({
      where: { id: current.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw new AuthError("REFRESH_INVALID", "Refresh token is invalid or expired");
  }

  const rotated = await prisma.$transaction(async (transaction) => {
    const update = await transaction.session.updateMany({
      where: {
        id: current.id,
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { revokedAt: new Date() },
    });
    if (update.count !== 1) {
      const latest = await transaction.session.findUnique({
        where: { id: current.id },
        select: { rotatedToSessionId: true },
      });
      return { reused: Boolean(latest?.rotatedToSessionId) } as const;
    }

    const newRefresh = await createRefreshToken(transaction, current.membershipId);
    await transaction.session.update({
      where: { id: current.id },
      data: { rotatedToSessionId: newRefresh.sessionId },
    });
    return { reused: false, refresh: newRefresh } as const;
  });

  if (rotated.reused) {
    await revokeUserRefreshTokens(current.membership.userId);
    throw new AuthError("REFRESH_REUSED", "Refresh token reuse detected; sign in again");
  }
  if (!rotated.refresh) {
    throw new AuthError("REFRESH_INVALID", "Refresh token is invalid or expired");
  }
  return issueAuthTokens(
    {
      userId: current.membership.userId,
      membershipId: current.membershipId,
      businessId: current.membership.businessId,
    },
    rotated.refresh,
  );
}

export async function revokeRefreshToken(refreshToken: string | undefined): Promise<void> {
  if (!refreshToken) return;
  await prisma.session.updateMany({
    where: { tokenHash: hashToken(refreshToken), revokedAt: null },
    data: { revokedAt: new Date(), rotatedToSessionId: null },
  });
}

export async function getCurrentUser(principal: {
  userId: string;
  membershipId: string;
}) {
  const membership = await prisma.membership.findFirst({
    where: {
      id: principal.membershipId,
      userId: principal.userId,
      isActive: true,
      business: { isActive: true },
      user: { isActive: true, emailVerifiedAt: { not: null } },
    },
    select: {
      role: true,
      business: { select: { id: true, name: true } },
      user: { select: { id: true, fullName: true, email: true, language: true, theme: true } },
    },
  });
  if (!membership) {
    throw new AuthError("INVALID_CREDENTIALS", "Active business membership required");
  }
  return {
    user: membership.user,
    membership: { role: membership.role, business: membership.business },
  };
}

export async function getUserLanguage(userId: string): Promise<UserLanguage | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { language: true },
  });
  return user?.language ?? null;
}

export async function updateUserLanguage(userId: string, language: UserLanguage): Promise<UserLanguage> {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { language },
    select: { language: true },
  });
  return user.language;
}

export async function getUserTheme(userId: string): Promise<UserTheme | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { theme: true },
  });
  return user?.theme ?? null;
}

export async function updateUserTheme(userId: string, theme: UserTheme): Promise<UserTheme> {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { theme },
    select: { theme: true },
  });
  return user.theme;
}

export async function verifyEmail(rawToken: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(rawToken)) {
    throw new AuthError("VERIFICATION_TOKEN_INVALID", "Verification link is invalid or expired.");
  }
  const tokenHash = hashToken(rawToken);

  await prisma.$transaction(async (transaction) => {
    const candidate = await transaction.emailVerificationToken.findUnique({
      where: { tokenHash },
      select: { userId: true },
    });
    if (!candidate) {
      throw new AuthError("VERIFICATION_TOKEN_INVALID", "Verification link is invalid or expired.");
    }

    // Verification and resend both lock User first, then update token rows.
    const locked = await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "User" WHERE "id" = ${candidate.userId} FOR UPDATE
    `;
    if (locked.length !== 1) {
      throw new AuthError("VERIFICATION_TOKEN_INVALID", "Verification link is invalid or expired.");
    }

    const now = new Date();
    const consumed = await transaction.emailVerificationToken.updateMany({
      where: {
        userId: candidate.userId,
        tokenHash,
        usedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { usedAt: now },
    });
    if (consumed.count !== 1) {
      throw new AuthError("VERIFICATION_TOKEN_INVALID", "Verification link is invalid or expired.");
    }

    await transaction.user.updateMany({
      where: { id: candidate.userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: now },
    });
    await transaction.emailVerificationToken.updateMany({
      where: {
        userId: candidate.userId,
        tokenHash: { not: tokenHash },
        usedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: now },
    });
  });
}

export async function resendVerification(email: string): Promise<void> {
  const normalizedEmail = email.toLowerCase();
  const candidate = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true },
  });
  if (!candidate) return;

  const rawToken = createOpaqueToken();
  const delivery = await prisma.$transaction(async (transaction) => {
    const locked = await transaction.$queryRaw<Array<{
      id: string; fullName: string; email: string; emailVerifiedAt: Date | null;
    }>>`
      SELECT "id", "fullName", "email", "emailVerifiedAt"
      FROM "User" WHERE "id" = ${candidate.id} FOR UPDATE
    `;
    const user = locked[0];
    if (!user || user.emailVerifiedAt) return null;

    const now = new Date();
    await transaction.emailVerificationToken.updateMany({
      where: { userId: user.id, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    const tokenCreatedAt = new Date();
    await transaction.emailVerificationToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(rawToken),
        createdAt: tokenCreatedAt,
        expiresAt: new Date(tokenCreatedAt.getTime() + VERIFICATION_TOKEN_DURATION_MS),
      },
      select: { id: true },
    });
    return { email: user.email, fullName: user.fullName };
  });

  if (!delivery) return;
  try {
    await verificationEmailDelivery.send({ ...delivery, token: rawToken });
    logVerificationEmailAccepted(delivery.email, "resend");
  } catch (error) {
    logVerificationEmailFailure(error, "resend");
  }
}
