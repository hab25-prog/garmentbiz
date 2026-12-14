-- Add a per-user appearance preference. Existing users default to following their system theme.
CREATE TYPE "UserTheme" AS ENUM ('LIGHT', 'DARK', 'SYSTEM');

ALTER TABLE "User"
  ADD COLUMN "theme" "UserTheme" NOT NULL DEFAULT 'SYSTEM';
