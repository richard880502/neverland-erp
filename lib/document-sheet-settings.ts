import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type DocumentSheetKind = "shipment" | "billing";
export type TemplateReference = { name?: string; sheetId?: number };

export function findDocumentTemplate<T extends { title?: string | null; sheetId?: number | null }>(tabs: T[], reference: TemplateReference) {
  return tabs.find((tab) => reference.name ? tab.title === reference.name : tab.sheetId === reference.sheetId);
}

export function getDocumentSheetSetting(kind: DocumentSheetKind, db: Prisma.TransactionClient = prisma) {
  return db.documentSheetSetting.findUnique({ where: { id: kind } });
}

export async function saveDocumentSheetSetting(kind: DocumentSheetKind, spreadsheetId: string, templateTab: string, actorId: string) {
  const data = { spreadsheetId, templateTab };
  const [setting] = await prisma.$transaction([
    prisma.documentSheetSetting.upsert({ where: { id: kind }, update: data, create: { id: kind, ...data } }),
    prisma.auditLog.create({ data: { userId: actorId, action: "DOCUMENT_SHEET_SETTINGS_UPDATED", entityType: "DocumentSheetSetting", entityId: kind, metadata: data } }),
  ]);
  return setting;
}
