import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { prisma } from "../../lib/prisma";
import { getFinanceDashboardByDates } from "../../lib/services/finance-range";

test("the finance monthly trend buckets transactions by Taipei month and matches the period totals", async () => {
  const suffix = randomUUID().slice(0, 8);
  const user = await prisma.user.create({ data: { email: `finance-month-${suffix}@example.com`, name: suffix, passwordHash: "unused", role: "ADMIN" } });
  const ids: string[] = [];
  const add = async (direction: "INCOME" | "EXPENSE", amount: number, occurredAt: string) => {
    const id = randomUUID();
    ids.push(id);
    await prisma.financeTransaction.create({ data: { id, direction, amount, occurredAt: new Date(occurredAt), createdById: user.id, summary: `month-test-${suffix}` } });
  };
  try {
    // Manual entries are stored at Taipei midnight, i.e. 16:00 UTC the previous day.
    await add("INCOME", 1000, "2043-06-01T00:00:00+08:00");
    await add("EXPENSE", 200, "2043-06-01T00:00:00+08:00");
    await add("INCOME", 500, "2043-05-31T23:30:00+08:00");
    await add("INCOME", 300, "2043-06-30T23:00:00+08:00");
    await add("INCOME", 700, "2043-07-01T00:00:00+08:00");

    const quarter = await getFinanceDashboardByDates("2043-05-01", "2043-07-31");
    assert.deepEqual(quarter.trend.map((month) => [month.month, month.netRevenue, month.estimatedNetProfit]), [
      ["2043-05", 500, 500],
      ["2043-06", 1300, 1100],
      ["2043-07", 700, 700],
    ]);
    assert.equal(quarter.netRevenue, 2500);

    // A period starting on the 1st keeps that day's transactions in its own month.
    const june = await getFinanceDashboardByDates("2043-06-01", "2043-06-30");
    assert.deepEqual(june.trend.map((month) => [month.month, month.netRevenue]), [["2043-06", 1300]]);
    assert.equal(june.trend.reduce((sum, month) => sum + month.netRevenue, 0), june.netRevenue);
  } finally {
    await prisma.financeTransaction.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
});
