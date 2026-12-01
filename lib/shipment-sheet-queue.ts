import { randomUUID } from "node:crypto";
import type { Prisma, Shipment } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getDocumentSheetSetting } from "@/lib/document-sheet-settings";
import { lockShipment } from "@/lib/services/shipment-lock";
import { renderShipmentSheetRemote } from "@/lib/shipment-google-sheet";
import { describeRenderFailure, isStaleSheetJob, SHEET_RENDER_EXPIRED as EXPIRED } from "@/lib/shipment-sheet-failure";

const LEASE_MS = 5 * 60_000;
const BUSY = "這張出貨表正在背景處理，請稍後再修改此出貨單。";

export function shipmentSheetJobView(s: Pick<Shipment, "sheetJobId" | "sheetJobStatus" | "sheetJobError" | "sheetJobRequestedAt" | "sheetUrl">) {
  if (!s.sheetJobId || !s.sheetJobStatus) return null;
  const requestedAt = s.sheetJobRequestedAt?.toISOString() ?? null;
  return {
    jobId: s.sheetJobId, status: s.sheetJobStatus, error: s.sheetJobError, requestedAt,
    // Queued for longer than a running worker needs to claim it: the worker is probably down.
    stale: isStaleSheetJob({ status: s.sheetJobStatus, requestedAt }, Date.now()),
    url: s.sheetJobStatus === "SUCCEEDED" ? s.sheetUrl : null,
  };
}

/** Called with the existing shipment lock held, before a business mutation.
 * A queued (PENDING) render stays queued: the worker reads the shipment when it
 * claims the job, so the sheet picks up this edit. Only a render already in
 * progress blocks edits, since it is writing a snapshot taken before them.
 */
export async function prepareShipmentMutation(tx: Prisma.TransactionClient, id: string) {
  const s = await tx.shipment.findUnique({ where: { id }, select: { sheetJobStatus: true, sheetJobLeaseUntil: true } });
  if (s?.sheetJobStatus === "PROCESSING") {
    if (!s.sheetJobLeaseUntil || s.sheetJobLeaseUntil > new Date()) throw new Error(BUSY);
    await tx.shipment.update({ where: { id }, data: { sheetJobStatus: "FAILED", sheetJobError: EXPIRED, sheetJobLeaseUntil: null } });
  }
}

export async function enqueueShipmentSheet(id: string, actorId: string, expectedUpdatedAt?: Date) {
  return prisma.$transaction(async (tx) => {
    await lockShipment(tx, id);
    const s = await tx.shipment.findUnique({ where: { id } });
    if (!s) throw new Error("找不到出貨單");
    if (expectedUpdatedAt && s.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new Error("出貨單已修改，請重新預覽與確認");
    if (s.sheetJobStatus === "PENDING" || (s.sheetJobStatus === "PROCESSING" && (!s.sheetJobLeaseUntil || s.sheetJobLeaseUntil > new Date()))) {
      return shipmentSheetJobView(s)!;
    }
    if (!s.sheetSpreadsheetId && !await getDocumentSheetSetting("shipment", tx)) throw new Error("請由管理員到「試算表公版」設定出貨單");
    const updated = await tx.shipment.update({ where: { id }, data: {
      sheetJobId: randomUUID(), sheetJobStatus: "PENDING", sheetJobRequestedAt: new Date(),
      sheetJobActorId: actorId, sheetJobLeaseUntil: null, sheetJobError: null,
    } });
    await tx.auditLog.create({ data: { userId: actorId, action: "SHIPMENT_SHEET_QUEUED", entityType: "Shipment", entityId: id, metadata: { jobId: updated.sheetJobId } } });
    return shipmentSheetJobView(updated)!;
  });
}

export async function getShipmentSheetJob(id: string) {
  const s = await prisma.shipment.findUnique({ where: { id }, select: { sheetJobId: true, sheetJobStatus: true, sheetJobError: true, sheetJobRequestedAt: true, sheetUrl: true } });
  if (!s) throw new Error("找不到出貨單");
  return shipmentSheetJobView(s);
}

async function claimNextShipmentSheet() {
  return prisma.$transaction(async (tx) => {
    // Short global claim lock; a durable lease serializes remote writes.
    const [claim] = await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext('shipment-sheet-queue'), 0) AS acquired`;
    if (!claim?.acquired) return null;
    await tx.shipment.updateMany({ where: { sheetJobStatus: "PROCESSING", sheetJobLeaseUntil: { lte: new Date() } },
      data: { sheetJobStatus: "FAILED", sheetJobError: EXPIRED, sheetJobLeaseUntil: null } });
    if (await tx.shipment.findFirst({ where: { sheetJobStatus: "PROCESSING" }, select: { id: true } })) return null;
    const candidate = await tx.shipment.findFirst({ where: { sheetJobStatus: "PENDING" }, orderBy: [{ sheetJobRequestedAt: "asc" }, { id: "asc" }], select: { id: true } });
    if (!candidate) return null;
    await lockShipment(tx, candidate.id);
    const shipment = await tx.shipment.findUnique({ where: { id: candidate.id }, include: { channel: true, lines: true } });
    if (!shipment || shipment.sheetJobStatus !== "PENDING" || !shipment.sheetJobId || !shipment.sheetJobActorId) return null;
    const setting = shipment.sheetSpreadsheetId ? null : await getDocumentSheetSetting("shipment", tx);
    await tx.shipment.update({ where: { id: shipment.id }, data: { sheetJobStatus: "PROCESSING", sheetJobLeaseUntil: new Date(Date.now() + LEASE_MS) } });
    return { shipment, setting, jobId: shipment.sheetJobId, actorId: shipment.sheetJobActorId };
  });
}

/** No external API call occurs inside a transaction. Ambiguous failures are
 * visible and require an explicit retry; existing sheet metadata aids recovery.
 */
export async function processShipmentSheetQueue(render: typeof renderShipmentSheetRemote = renderShipmentSheetRemote) {
  const job = await claimNextShipmentSheet();
  if (!job) return false;
  const { shipment, setting, jobId, actorId } = job;
  const owned = () => ({ id: shipment.id, sheetJobId: jobId, sheetJobStatus: "PROCESSING" as const, sheetJobLeaseUntil: { gt: new Date() } });
  const assertLease = async () => {
    if (!await prisma.shipment.findFirst({ where: owned(), select: { id: true } })) throw new Error(EXPIRED);
  };
  try {
    await assertLease();
    const result = await render(shipment, setting, assertLease);
    await prisma.$transaction(async (tx) => {
      await lockShipment(tx, shipment.id);
      const updated = await tx.shipment.updateMany({ where: owned(), data: {
        sheetSpreadsheetId: result.spreadsheetId, sheetTabName: result.tabName, sheetTabId: result.sheetId, sheetUrl: result.url,
        sheetJobStatus: "SUCCEEDED", sheetJobLeaseUntil: null, sheetJobError: null,
      } });
      if (updated.count !== 1) throw new Error(EXPIRED);
      await tx.auditLog.create({ data: { userId: actorId, action: "SHIPMENT_SHEET_RENDERED", entityType: "Shipment", entityId: shipment.id, metadata: { jobId } } });
    });
  } catch (error) {
    const reason = describeRenderFailure(error);
    await prisma.shipment.updateMany({ where: { id: shipment.id, sheetJobId: jobId, sheetJobStatus: "PROCESSING" },
      data: { sheetJobStatus: "FAILED", sheetJobLeaseUntil: null, sheetJobError: reason } });
    console.error("[shipment-sheet-queue] render failed", { shipmentId: shipment.id, jobId, reason }, error);
  }
  return true;
}
