CREATE TABLE IF NOT EXISTS "ProductEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "userId" TEXT,
  "entityId" TEXT,
  "visitorId" TEXT,
  "source" TEXT NOT NULL DEFAULT 'server',
  "dedupeKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProductEvent_dedupeKey_key" ON "ProductEvent"("dedupeKey");
CREATE INDEX IF NOT EXISTS "ProductEvent_userId_name_createdAt_idx" ON "ProductEvent"("userId", "name", "createdAt");
CREATE INDEX IF NOT EXISTS "ProductEvent_name_createdAt_idx" ON "ProductEvent"("name", "createdAt");
