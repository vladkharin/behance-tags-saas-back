-- CreateTable
CREATE TABLE "WorkshopPass" (
    "paymentId" TEXT NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "WorkshopPass_pkey" PRIMARY KEY ("paymentId")
);

-- CreateTable
CREATE TABLE "WorkshopRefund" (
    "paymentId" TEXT NOT NULL,
    "reference" VARCHAR(96) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkshopRefund_pkey" PRIMARY KEY ("paymentId")
);

-- CreateTable
CREATE TABLE "WorkshopRequest" (
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,

    CONSTRAINT "WorkshopRequest_pkey" PRIMARY KEY ("userId","requestId")
);

-- CreateTable
CREATE TABLE "WorkshopVersion" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" UUID NOT NULL,
    "caseName" VARCHAR(80) NOT NULL,
    "tool" VARCHAR(20) NOT NULL,
    "content" VARCHAR(12000) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkshopVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkshopRefund_reference_key" ON "WorkshopRefund"("reference");

-- CreateIndex
CREATE INDEX "WorkshopVersion_userId_createdAt_id_idx" ON "WorkshopVersion"("userId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WorkshopVersion_userId_requestId_key" ON "WorkshopVersion"("userId", "requestId");

-- AddForeignKey
ALTER TABLE "WorkshopPass" ADD CONSTRAINT "WorkshopPass_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkshopRefund" ADD CONSTRAINT "WorkshopRefund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkshopRequest" ADD CONSTRAINT "WorkshopRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkshopVersion" ADD CONSTRAINT "WorkshopVersion_userId_requestId_fkey" FOREIGN KEY ("userId", "requestId") REFERENCES "WorkshopRequest"("userId", "requestId") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "WorkshopPass" ADD CONSTRAINT "WorkshopPass_duration" CHECK ("endsAt" - "startsAt" = interval '720 hours');
ALTER TABLE "WorkshopVersion" ADD CONSTRAINT "WorkshopVersion_valid_tool"
  CHECK ("tool" IN ('title', 'description', 'cover', 'audit', 'competitor'));
ALTER TABLE "WorkshopVersion" ADD CONSTRAINT "WorkshopVersion_has_case" CHECK (length(btrim("caseName")) > 0);
ALTER TABLE "WorkshopVersion" ADD CONSTRAINT "WorkshopVersion_has_text" CHECK (length(btrim("content")) > 0);
