import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getDashboardData } from "../../lib/data";
import { isSale, salesSign } from "../../lib/inventory";
import { prisma } from "../../lib/prisma";

const taipeiDay = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);

test("dashboard sales are summed by the database per Taipei day, product name and channel, matching the row-by-row rules", async () => {
  const suffix = randomUUID().slice(0, 8);
  const name = `dashboard-${suffix}`;
  const user = await prisma.user.create({ data: { email: `${name}@example.com`, name, passwordHash: "unused", role: "STAFF" } });
  // Two sizes of one product share a name and are reported together.
  const [small, large] = await Promise.all(["S", "L"].map((size) => prisma.product.create({ data: { sku: `${name}-${size}`, name, size } })));
  const direct = await prisma.channel.create({ data: { name: `${name}-direct`, type: "DIRECT" } });
  const consignment = await prisma.channel.create({ data: { name: `${name}-consignment`, type: "CONSIGNMENT", settlementRate: 0.6 } });
  const row = (productId: string, type: "RECEIVE" | "SHIP" | "SALES_RETURN" | "CONSIGN_SOLD" | "BUYOUT", quantity: number, at: string, extra: { channelId?: string; unitPrice?: number; reversalOfId?: string } = {}) =>
    prisma.stockMovement.create({ data: { productId, type, quantity, occurredAt: new Date(at), createdById: user.id, ...extra } });
  try {
    await row(small.id, "RECEIVE", 50, "2041-05-01T00:00:00Z");
    // 20:00 UTC on 1 May is 04:00 on 2 May in Taipei.
    await row(small.id, "SHIP", 2, "2041-05-01T20:00:00Z", { channelId: direct.id, unitPrice: 100 });
    await row(large.id, "SHIP", 1, "2041-05-02T03:00:00Z", { channelId: direct.id, unitPrice: 150 });
    await row(small.id, "SALES_RETURN", 1, "2041-05-02T05:00:00Z", { channelId: direct.id, unitPrice: 100 });
    // A reversed sale and its reversal cancel out and are not transactions.
    const sold = await row(small.id, "CONSIGN_SOLD", 3, "2041-05-03T10:00:00Z", { channelId: consignment.id, unitPrice: 80 });
    await prisma.stockMovement.update({ where: { id: sold.id }, data: { reversedAt: new Date("2041-05-03T11:00:00Z") } });
    await row(small.id, "CONSIGN_SOLD", -3, "2041-05-03T11:00:00Z", { channelId: consignment.id, unitPrice: 80, reversalOfId: sold.id });
    // 15:59:59 UTC is still 3 May in Taipei; no price means no revenue.
    await row(large.id, "BUYOUT", 4, "2041-05-03T15:59:59Z", { channelId: consignment.id });
    await row(small.id, "SHIP", 1, "2041-05-04T00:00:00Z", { unitPrice: 50 });

    const data = await getDashboardData();
    const actual = data.sales.filter((sale) => sale.productName === name)
      .map((sale) => `${sale.date}|${sale.channelName}|${sale.quantity}|${sale.revenue}|${sale.transactions}`);

    // The previous row-by-row computation, with Taipei days.
    const movements = await prisma.stockMovement.findMany({ where: { productId: { in: [small.id, large.id] } }, include: { channel: true }, orderBy: { occurredAt: "asc" } });
    const expected = new Map<string, { date: string; channelName: string; quantity: number; revenue: number; transactions: number }>();
    for (const movement of movements.filter((m) => isSale(m.type))) {
      const date = taipeiDay(movement.occurredAt);
      const channelName = movement.channel?.name ?? "未指定";
      const group = expected.get(`${date}|${movement.channelId}`) ?? { date, channelName, quantity: 0, revenue: 0, transactions: 0 };
      group.quantity += salesSign(movement.type) * movement.quantity;
      group.revenue += salesSign(movement.type) * Number(movement.unitPrice ?? 0) * movement.quantity;
      if (movement.quantity > 0 && !movement.reversedAt && !movement.reversalOfId) group.transactions += 1;
      expected.set(`${date}|${movement.channelId}`, group);
    }
    assert.deepEqual(actual.sort(), [...expected.values()].map((g) => `${g.date}|${g.channelName}|${g.quantity}|${g.revenue}|${g.transactions}`).sort());

    assert.deepEqual(actual.sort(), [
      `2041-05-02|${name}-direct|2|250|3`,
      `2041-05-03|${name}-consignment|4|0|1`,
      "2041-05-04|未指定|1|50|1",
    ]);
    assert.ok(data.filters.channels.some((channel) => channel.id === direct.id));
    assert.ok(data.filters.channels.some((channel) => channel.id === consignment.id));
    assert.ok(data.dateBounds.max >= "2041-05-04");
    assert.deepEqual([...data.sales.map((sale) => sale.date)], [...data.sales.map((sale) => sale.date)].sort(), "sales are ordered by date");
  } finally {
    await prisma.stockMovement.updateMany({ where: { productId: { in: [small.id, large.id] } }, data: { reversalOfId: null } });
    await prisma.stockMovement.deleteMany({ where: { productId: { in: [small.id, large.id] } } });
    await prisma.product.deleteMany({ where: { id: { in: [small.id, large.id] } } });
    await prisma.channel.deleteMany({ where: { id: { in: [direct.id, consignment.id] } } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
});
