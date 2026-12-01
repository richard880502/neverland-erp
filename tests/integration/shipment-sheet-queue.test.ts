import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { prisma } from "../../lib/prisma";
import { enqueueShipmentSheet, getShipmentSheetJob, processShipmentSheetQueue } from "../../lib/shipment-sheet-queue";
import { deleteShipmentDraft } from "../../lib/services/shipments";

test("shipment render is durable, deduplicated and releases the transaction before remote work", async () => {
  const suffix = "sheet-queue-" + randomUUID().slice(0, 8);
  const user = await prisma.user.create({ data: { email: suffix + "@example.com", name: suffix, passwordHash: "unused", role: "STAFF" } });
  const channel = await prisma.channel.create({ data: { name: suffix, type: "CONSIGNMENT", settlementRate: 0.6 } });
  const a = await prisma.shipment.create({ data: { channelId: channel.id, sheetSpreadsheetId: "fake", sheetTabId: 1, sheetTabName: "tab" } });
  const b = await prisma.shipment.create({ data: { channelId: channel.id } });
  try {
    const first = await enqueueShipmentSheet(a.id, user.id);
    assert.equal(first.status, "PENDING");
    assert.equal((await enqueueShipmentSheet(a.id, user.id)).jobId, first.jobId);
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const running = processShipmentSheetQueue(async (_shipment, _setting, assertLease) => {
      entered();
      await gate;
      await assertLease();
      return { spreadsheetId: "fake", tabName: "tab", sheetId: 1, url: "https://example.com/sheet" };
    });
    try {
      await Promise.race([started, running.then(() => { throw new Error("worker did not claim job"); })]);
      assert.equal((await getShipmentSheetJob(a.id))?.status, "PROCESSING");
      assert.equal(await processShipmentSheetQueue(async () => { throw new Error("duplicate claim"); }), false);
      await assert.rejects(deleteShipmentDraft(a.id, { userId: user.id, role: "STAFF" }), /背景處理/);
      await deleteShipmentDraft(b.id, { userId: user.id, role: "STAFF" });
    } finally {
      release();
      await running;
    }
    assert.equal((await getShipmentSheetJob(a.id))?.status, "SUCCEEDED");
    assert.equal((await getShipmentSheetJob(a.id))?.url, "https://example.com/sheet");
    assert.notEqual((await enqueueShipmentSheet(a.id, user.id)).jobId, first.jobId);
    await processShipmentSheetQueue(async () => { throw new Error("simulated remote failure"); });
    assert.equal((await getShipmentSheetJob(a.id))?.status, "FAILED");
    assert.equal((await enqueueShipmentSheet(a.id, user.id)).status, "PENDING");
    await deleteShipmentDraft(a.id, { userId: user.id, role: "STAFF" });
    assert.equal(await prisma.shipment.count({ where: { id: a.id } }), 0);
  } finally {
    await prisma.shipment.deleteMany({ where: { channelId: channel.id } });
    await prisma.auditLog.deleteMany({ where: { userId: user.id } });
    await prisma.channel.delete({ where: { id: channel.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
});
