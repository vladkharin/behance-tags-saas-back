ALTER TABLE "ProductEvent" ADD COLUMN IF NOT EXISTS "landingPath" TEXT;
ALTER TABLE "ProductEvent" ADD COLUMN IF NOT EXISTS "attributionKind" TEXT;
ALTER TABLE "ProductEvent" ADD COLUMN IF NOT EXISTS "isInternal" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "ProductEvent_visitorId_name_createdAt_idx" ON "ProductEvent"("visitorId", "name", "createdAt");
