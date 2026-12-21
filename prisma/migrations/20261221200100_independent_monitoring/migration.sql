-- Only apply after all API and worker instances use (userId, behanceId).
DROP INDEX IF EXISTS "Project_behanceId_key";
