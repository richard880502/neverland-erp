CREATE TYPE "ShipmentSheetJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED');
ALTER TABLE "Shipment"
  ADD COLUMN "sheetJobId" TEXT,
  ADD COLUMN "sheetJobStatus" "ShipmentSheetJobStatus",
  ADD COLUMN "sheetJobRequestedAt" TIMESTAMP(3),
  ADD COLUMN "sheetJobActorId" TEXT,
  ADD COLUMN "sheetJobLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "sheetJobError" TEXT;
CREATE UNIQUE INDEX "Shipment_sheetJobId_key" ON "Shipment"("sheetJobId");
CREATE INDEX "Shipment_sheetJobStatus_sheetJobRequestedAt_idx" ON "Shipment"("sheetJobStatus", "sheetJobRequestedAt");
