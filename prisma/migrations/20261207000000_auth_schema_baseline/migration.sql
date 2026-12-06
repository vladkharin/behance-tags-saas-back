-- These fields existed in legacy installations but were missing from migration history.
-- IF NOT EXISTS preserves existing verification states and codes on legacy upgrades.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isEmailVerified" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "verificationCode" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "verificationCodeExpires" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Payment_userId_status_idx" ON "Payment"("userId", "status");
CREATE INDEX IF NOT EXISTS "Project_userId_idx" ON "Project"("userId");
CREATE INDEX IF NOT EXISTS "Project_isScheduled_lastAnalyzedAt_idx" ON "Project"("isScheduled", "lastAnalyzedAt");
CREATE INDEX IF NOT EXISTS "TagPositionHistory_projectId_createdAt_idx" ON "TagPositionHistory"("projectId", "createdAt");
CREATE INDEX IF NOT EXISTS "TagPositionHistory_projectId_tagId_createdAt_idx" ON "TagPositionHistory"("projectId", "tagId", "createdAt");
