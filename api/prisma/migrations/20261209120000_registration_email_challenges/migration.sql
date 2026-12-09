BEGIN;

CREATE TABLE "RegistrationEmailChallenge" (
    "id" TEXT NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "codeHash" VARCHAR(64) NOT NULL,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "sendWindowStartedAt" TIMESTAMP(3) NOT NULL,
    "sendCount" INTEGER NOT NULL DEFAULT 1,
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "proofHash" VARCHAR(64),
    "proofExpiresAt" TIMESTAMP(3),
    "proofConsumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegistrationEmailChallenge_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RegistrationEmailChallenge_email_normalized_check"
      CHECK ("email" = lower("email") AND "email" = btrim("email")),
    CONSTRAINT "RegistrationEmailChallenge_attempts_check"
      CHECK ("failedAttempts" >= 0 AND "failedAttempts" <= 5),
    CONSTRAINT "RegistrationEmailChallenge_send_count_check"
      CHECK ("sendCount" >= 1 AND "sendCount" <= 5),
    CONSTRAINT "RegistrationEmailChallenge_proof_state_check"
      CHECK (
        ("verifiedAt" IS NULL AND "proofHash" IS NULL AND "proofExpiresAt" IS NULL AND "proofConsumedAt" IS NULL)
        OR
        ("verifiedAt" IS NOT NULL AND "proofHash" IS NOT NULL AND "proofExpiresAt" IS NOT NULL AND "proofExpiresAt" > "verifiedAt"
          AND ("proofConsumedAt" IS NULL OR "proofConsumedAt" >= "verifiedAt"))
      )
);

CREATE UNIQUE INDEX "RegistrationEmailChallenge_email_key"
  ON "RegistrationEmailChallenge"("email");
CREATE UNIQUE INDEX "RegistrationEmailChallenge_proofHash_key"
  ON "RegistrationEmailChallenge"("proofHash");
CREATE INDEX "RegistrationEmailChallenge_codeExpiresAt_idx"
  ON "RegistrationEmailChallenge"("codeExpiresAt");
CREATE INDEX "RegistrationEmailChallenge_proofExpiresAt_idx"
  ON "RegistrationEmailChallenge"("proofExpiresAt");

COMMIT;
