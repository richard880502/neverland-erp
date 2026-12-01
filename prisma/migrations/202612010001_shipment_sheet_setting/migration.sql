CREATE TABLE "DocumentSheetSetting" (
    "id" TEXT NOT NULL,
    "spreadsheetId" TEXT NOT NULL,
    "templateTab" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentSheetSetting_pkey" PRIMARY KEY ("id")
);
