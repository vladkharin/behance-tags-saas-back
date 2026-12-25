CREATE TABLE "PublicDailyCount" (
  "day" DATE NOT NULL,
  "path" VARCHAR(128) NOT NULL,
  "source" VARCHAR(64) NOT NULL,
  "metric" VARCHAR(72) NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "PublicDailyCount_pkey" PRIMARY KEY ("day", "path", "source", "metric")
)
