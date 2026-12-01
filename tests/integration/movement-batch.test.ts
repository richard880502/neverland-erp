import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../../lib/prisma";
import { sumInventory } from "../../lib/inventory";
import { createInventoryMovement, createInventoryMovementsBatch, reverseInventoryMovement } from "../../lib/services/movements";

const email = "movement-batch-integration@example.com";
const skus = ["MOVEMENT-BATCH-A", "MOVEMENT-BATCH-B"];
const channelName = "Movement Batch Consignment";
const occurredAt = new Date("2041-03-01T12:00:00.000Z");

async function cleanup() {
  await prisma.googleSheetMovementQueue.deleteMany({ where: { movement: { product: { sku: { in: skus } } } } });
  await prisma.stockMovement.deleteMany({ where: { product: { sku: { in: skus } } } });
  await prisma.product.deleteMany({ where: { sku: { in: skus } } });
  await prisma.channel.deleteMany({ where: { name: channelName } });
  await prisma.user.deleteMany({ where: { email } });
}

test.before(cleanup);
test.after(async () => { await cleanup(); await prisma.$disconnect(); });

test("the movement table is written all-or-nothing, names the failing row, and checks stock from database totals", async () => {
  const user = await prisma.user.create({ data: { email, name: "Batch", passwordHash: "x", role: "STAFF" } });
  const actor = { userId: user.id, role: "STAFF" as const };
  const channel = await prisma.channel.create({ data: { name: channelName, type: "CONSIGNMENT", settlementRate: 0.6 } });
  const [a, b] = await Promise.all(skus.map((sku) => prisma.product.create({ data: { sku, name: sku } })));

  await createInventoryMovementsBatch([
    { type: "RECEIVE", productId: a.id, quantity: 5, occurredAt },
    { type: "RECEIVE", productId: b.id, quantity: 2, occurredAt },
  ], actor);

  // Row 2 needs more than the warehouse holds: nothing from the batch may be written.
  await assert.rejects(createInventoryMovementsBatch([
    { type: "CONSIGN_OUT", productId: a.id, channelId: channel.id, quantity: 3, occurredAt },
    { type: "CONSIGN_OUT", productId: b.id, channelId: channel.id, quantity: 3, occurredAt },
  ], actor), { message: "第 2 筆：倉庫庫存不足，目前只有 2 件" });
  assert.equal(await prisma.stockMovement.count({ where: { productId: { in: [a.id, b.id] } } }), 2);

  // Later rows see earlier rows of the same batch: 4 + 2 > 5 must fail on row 2.
  await assert.rejects(createInventoryMovementsBatch([
    { type: "CONSIGN_OUT", productId: a.id, channelId: channel.id, quantity: 4, occurredAt },
    { type: "CONSIGN_OUT", productId: a.id, channelId: channel.id, quantity: 2, occurredAt },
  ], actor), { message: "第 2 筆：倉庫庫存不足，目前只有 1 件" });

  const sent = await createInventoryMovement({ type: "CONSIGN_OUT", productId: a.id, channelId: channel.id, quantity: 4, occurredAt }, actor);
  await assert.rejects(
    createInventoryMovement({ type: "CONSIGN_SOLD", productId: a.id, channelId: channel.id, quantity: 5, unitPrice: 100, occurredAt }, actor),
    { message: `${channelName} 的寄賣庫存不足，目前只有 4 件` },
  );
  await reverseInventoryMovement(sent.id, actor);

  const all = await prisma.stockMovement.findMany({ where: { productId: a.id } });
  assert.deepEqual(sumInventory(all), { warehouse: 5, consignment: 0, sold: 0, defect: 0 });
  // A single-row batch keeps the original message without a row number.
  await assert.rejects(
    createInventoryMovementsBatch([{ type: "SHIP", productId: a.id, channelId: channel.id, quantity: 6, unitPrice: 100, occurredAt }], actor),
    { message: "倉庫庫存不足，目前只有 5 件" },
  );
});
