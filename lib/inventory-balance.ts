import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** Read the persisted per-type ledger totals. A rollback switch retains the
 * original query without disabling transactional maintenance of the projection.
 */
export async function inventoryMovementTotals(
  db: Prisma.TransactionClient = prisma,
  filter: { productId?: string; productIds?: string[]; activeOnly?: boolean } = {},
) {
  const where = {
    ...(filter.productId ? { productId: filter.productId } : filter.productIds ? { productId: { in: filter.productIds } } : {}),
    ...(filter.activeOnly ? { product: { active: true } } : {}),
  };
  if (process.env.ERP_INVENTORY_BALANCE_READS === "ledger") {
    const groups = await db.stockMovement.groupBy({
      by: ["productId", "channelId", "type"], where: { ...where, quantity: { not: 0 } }, _sum: { quantity: true },
    });
    return groups.map((g) => ({ productId: g.productId, channelId: g.channelId, type: g.type, quantity: g._sum.quantity ?? 0 }));
  }
  const rows = await db.inventoryBalance.findMany({ where, select: { productId: true, channelKey: true, type: true, quantity: true } });
  return rows.map((row) => {
    const quantity = Number(row.quantity);
    if (!Number.isSafeInteger(quantity)) throw new Error("庫存餘額超出安全整數範圍");
    return { productId: row.productId, channelId: row.channelKey === "0" ? null : row.channelKey.slice(1), type: row.type, quantity };
  });
}

/** One statement takes a consistent snapshot of the ledger and projection.
 * Only mismatched groups are returned; never modify financial or stock records.
 */
export async function inventoryBalanceDifferences(db: Prisma.TransactionClient = prisma) {
  return db.$queryRaw<Array<{ productId: string; channelKey: string; type: string }>>`
    WITH ledger AS (
      SELECT "productId", COALESCE('1' || "channelId", '0') AS "channelKey", "type",
        SUM("quantity") AS "quantity", COUNT(*) AS "movementCount"
      FROM "StockMovement" WHERE "quantity" <> 0 GROUP BY 1, 2, 3
    )
    SELECT COALESCE(l."productId", b."productId") AS "productId",
      COALESCE(l."channelKey", b."channelKey") AS "channelKey",
      COALESCE(l."type", b."type")::text AS "type"
    FROM ledger l FULL JOIN "InventoryBalance" b USING ("productId", "channelKey", "type")
    WHERE l."quantity" IS DISTINCT FROM b."quantity" OR l."movementCount" IS DISTINCT FROM b."movementCount"
  `;
}
