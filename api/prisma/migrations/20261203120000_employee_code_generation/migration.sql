BEGIN;

CREATE TABLE "EmployeeCodeSequence" (
    "businessId" TEXT NOT NULL,
    "lastValue" BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT "EmployeeCodeSequence_pkey" PRIMARY KEY ("businessId")
);

-- Assign codes only to legacy rows that do not already have one. Existing
-- codes, IDs, invitation records, and membership assignments are preserved.
WITH existing_code_max AS (
    SELECT
        e."businessId",
        MAX(
            CASE
                WHEN code_parts."suffix" ~ '^[0-9]{1,19}$' THEN
                    CASE
                        WHEN code_parts."suffix"::NUMERIC <= 9223372036854775807::NUMERIC
                            THEN code_parts."suffix"::BIGINT
                        ELSE 0::BIGINT
                    END
                ELSE 0::BIGINT
            END
        ) AS "maxValue"
    FROM "Employee" e
    CROSS JOIN LATERAL (
        SELECT substring(e."employeeCode" FROM '^EMP-([0-9]+)$') AS "suffix"
    ) code_parts
    GROUP BY e."businessId"
), missing_codes AS (
    SELECT
        e."id",
        COALESCE(m."maxValue", 0::BIGINT)
            + ROW_NUMBER() OVER (PARTITION BY e."businessId" ORDER BY e."createdAt", e."id") AS "codeValue"
    FROM "Employee" e
    LEFT JOIN existing_code_max m ON m."businessId" = e."businessId"
    WHERE e."employeeCode" IS NULL
)
UPDATE "Employee" e
SET "employeeCode" = 'EMP-' || LPAD(m."codeValue"::TEXT, GREATEST(4, LENGTH(m."codeValue"::TEXT)), '0')
FROM missing_codes m
WHERE e."id" = m."id";

INSERT INTO "EmployeeCodeSequence" ("businessId", "lastValue")
SELECT
    b."id",
    COALESCE(
        MAX(
            CASE
                WHEN code_parts."suffix" ~ '^[0-9]{1,19}$' THEN
                    CASE
                        WHEN code_parts."suffix"::NUMERIC <= 9223372036854775807::NUMERIC
                            THEN code_parts."suffix"::BIGINT
                        ELSE 0::BIGINT
                    END
                ELSE 0::BIGINT
            END
        ),
        0::BIGINT
    )
FROM "Business" b
LEFT JOIN "Employee" e ON e."businessId" = b."id"
CROSS JOIN LATERAL (
    SELECT substring(e."employeeCode" FROM '^EMP-([0-9]+)$') AS "suffix"
) code_parts
GROUP BY b."id";

ALTER TABLE "EmployeeCodeSequence"
    ADD CONSTRAINT "EmployeeCodeSequence_businessId_fkey"
    FOREIGN KEY ("businessId") REFERENCES "Business"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Employee"
    ALTER COLUMN "employeeCode" SET NOT NULL;

COMMIT;
