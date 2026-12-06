ALTER TYPE "AnalysisStatus" ADD VALUE IF NOT EXISTS 'FAILED';
ALTER TABLE "Project" ADD COLUMN "lastAnalysisAttemptAt" TIMESTAMP(3);
ALTER TABLE "Project" ADD COLUMN "analysisError" TEXT;
ALTER TABLE "Project" ALTER COLUMN "lastAnalyzedAt" DROP NOT NULL;
ALTER TABLE "Project" ALTER COLUMN "lastAnalyzedAt" DROP DEFAULT;
UPDATE "Project" SET "lastAnalysisAttemptAt" = "lastAnalyzedAt";
UPDATE "Project" p SET "lastAnalyzedAt" = (
  SELECT MAX(h."createdAt") FROM "TagPositionHistory" h WHERE h."projectId" = p.id
);
