ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "isCompetitor" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS "Project_userId_behanceId_key" ON "Project"("userId", "behanceId");
