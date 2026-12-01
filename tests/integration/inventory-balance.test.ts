import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { prisma } from "../../lib/prisma";
import { inventoryMovementTotals, inventoryBalanceDifferences } from "../../lib/inventory-balance";
import { sumInventory } from "../../lib/inventory";

test("inventory projection follows all ledger writes, updates, reversals, deletes and rollbacks", async () => {
  const suffix = randomUUID();
  const user = await prisma.user.create({ data: { email: suffix + "@example.com", name: suffix, passwordHash: "unused", role: "STAFF" } });
  const product = await prisma.product.create({ data: { sku: suffix, name: suffix } });
  const channel = await prisma.channel.create({ data: { name: suffix, type: "CONSIGNMENT" } });
  const common = { productId: product.id, createdById: user.id, occurredAt: new Date() };
  const totals = async () => sumInventory(await inventoryMovementTotals(prisma, { productId: product.id }));
  try {
    await prisma.stockMovement.create({ data: { ...common, type: "RECEIVE", quantity: 100 } });
    const out = await prisma.stockMovement.create({ data: { ...common, type: "CONSIGN_OUT", quantity: 20, channelId: channel.id } });
    await prisma.stockMovement.create({ data: { ...common, type: "CONSIGN_SOLD", quantity: 5, channelId: channel.id } });
    assert.deepEqual(await totals(), { warehouse: 80, consignment: 15, sold: 5, defect: 0 });
    await prisma.stockMovement.update({ where: { id: out.id }, data: { quantity: 25 } });
    assert.equal((await totals()).warehouse, 75);
    const reversal = await prisma.stockMovement.create({ data: { ...common, type: "CONSIGN_OUT", quantity: -25, channelId: channel.id } });
    assert.equal((await totals()).warehouse, 100);
    await prisma.stockMovement.delete({ where: { id: reversal.id } });
    assert.equal((await totals()).warehouse, 75);
    await assert.rejects(prisma.$transaction(async (tx) => {
      await tx.stockMovement.create({ data: { ...common, type: "DEFECT", quantity: 3 } });
      assert.equal(sumInventory(await inventoryMovementTotals(tx, { productId: product.id })).warehouse, 72);
      throw new Error("rollback");
    }), /rollback/);
    assert.equal((await totals()).warehouse, 75);
    assert.equal((await inventoryBalanceDifferences()).filter((g) => g.productId === product.id).length, 0);
    await prisma.stockMovement.deleteMany({ where: { productId: product.id } });
    assert.equal(await prisma.inventoryBalance.count({ where: { productId: product.id } }), 0);
  } finally {
    await prisma.stockMovement.deleteMany({ where: { productId: product.id } });
    await prisma.product.delete({ where: { id: product.id } });
    await prisma.channel.delete({ where: { id: channel.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
});
