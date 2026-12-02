import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { deltas, SALE_MOVEMENT_TYPES, sumInventory } from "@/lib/inventory";
import { measureErpLoad } from "@/lib/erp-timing";
import { inventoryMovementTotals } from "@/lib/inventory-balance";

export async function getInventoryRows() {
  const [products, groupedMovements, channels] = await Promise.all([
    measureErpLoad("inventory.products", () => prisma.product.findMany({
      where: { active: true },
      select: { id: true, sku: true, name: true, size: true, imagePath: true, imageThumbPath: true, safetyStock: true },
      orderBy: [{ name: "asc" }, { size: "asc" }],
    })),
    measureErpLoad("inventory.movement-totals", () => inventoryMovementTotals(prisma, { activeOnly: true })),
    measureErpLoad("inventory.channels", () => prisma.channel.findMany({
      select: { id: true, name: true, type: true },
    })),
  ]);
  const groupedByProduct = new Map<string, typeof groupedMovements>();
  for (const movement of groupedMovements) {
    const rows = groupedByProduct.get(movement.productId) ?? [];
    rows.push(movement);
    groupedByProduct.set(movement.productId, rows);
  }
  const channelsById = new Map(channels.map((channel) => [channel.id, channel]));
  return products.map((product) => {
    const movements = groupedByProduct.get(product.id) ?? [];
    const totals = sumInventory(movements.map((movement) => ({
      type: movement.type,
      quantity: movement.quantity,
    })));
    const locationMap = new Map<string, { id: string; name: string; type: string; quantity: number }>();
    for (const movement of movements) {
      const channel = movement.channelId === null ? undefined : channelsById.get(movement.channelId);
      const direction = deltas(movement.type, 1).consignment;
      if (!channel || direction === 0) continue;
      // Keep locations whose real movements net to zero, as in the row-by-row ledger.
      const current = locationMap.get(channel.id) ?? { ...channel, quantity: 0 };
      current.quantity += direction * (movement.quantity);
      locationMap.set(channel.id, current);
    }
    return {
      id: product.id,
      sku: product.sku,
      name: product.name,
      size: product.size,
      imagePath: product.imagePath,
      imageThumbPath: product.imageThumbPath,
      safetyStock: product.safetyStock,
      ...totals,
      total: totals.warehouse + totals.consignment,
      status: totals.warehouse <= product.safetyStock ? "補貨注意" : "正常",
      locations: [...locationMap.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, "zh-Hant")),
    };
  });
}

type DashboardSalesGroup = { date: string; productName: string; channelId: string | null; channelName: string | null; quantity: number; revenue: number; transactions: number };

const taipeiToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** Sales summed per Taipei calendar day, product name and channel.
 * The database does the summing, so the result grows with the number of days that
 * had sales rather than with the size of the movement history. Signs match the
 * row-by-row rules: returns count negatively and reversal rows (negative
 * quantities) cancel the sale they reverse. Only live, positive sales count as
 * transactions.
 */
function dashboardSalesGroups() {
  return prisma.$queryRaw<DashboardSalesGroup[]>(Prisma.sql`
    SELECT
      to_char((m."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS "date",
      p."name" AS "productName",
      m."channelId" AS "channelId",
      c."name" AS "channelName",
      SUM(CASE WHEN m."type" = 'SALES_RETURN' THEN -m."quantity" ELSE m."quantity" END)::float8 AS "quantity",
      SUM(CASE WHEN m."type" = 'SALES_RETURN' THEN -1 ELSE 1 END * COALESCE(m."unitPrice", 0) * m."quantity")::float8 AS "revenue",
      (COUNT(*) FILTER (WHERE m."quantity" > 0 AND m."reversedAt" IS NULL AND m."reversalOfId" IS NULL))::float8 AS "transactions"
    FROM "StockMovement" m
    JOIN "Product" p ON p."id" = m."productId"
    LEFT JOIN "Channel" c ON c."id" = m."channelId"
    WHERE m."type"::text IN (${Prisma.join([...SALE_MOVEMENT_TYPES])})
    GROUP BY 1, 2, 3, 4
    ORDER BY 1, 2, 3
  `);
}

export async function getDashboardData() {
  const [inventory, groups] = await Promise.all([
    measureErpLoad("dashboard.inventory", getInventoryRows),
    measureErpLoad("dashboard.sales", dashboardSalesGroups),
  ]);
  const productNames = [...new Set(inventory.map((row) => row.name))].sort((a, b) => a.localeCompare(b, "zh-Hant"));
  // Channels that can narrow the dashboard: those with sales or with consignment stock locations.
  const channelNames = new Map<string, string>();
  for (const group of groups) if (group.channelId) channelNames.set(group.channelId, group.channelName ?? "未指定");
  for (const row of inventory) for (const location of row.locations) channelNames.set(location.id, location.name);
  const channelOptions = [...channelNames.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hant"));
  const today = taipeiToday();
  return {
    inventory: inventory.map((row) => ({
      productName: row.name,
      total: row.total,
      warehouse: row.warehouse,
      consignment: row.consignment,
      lowStock: row.status === "補貨注意",
      locations: row.locations.map((location) => ({ channelId: location.id, quantity: location.quantity })),
    })),
    sales: groups.map((group) => ({
      date: group.date,
      productName: group.productName,
      channelId: group.channelId,
      channelName: group.channelName ?? "未指定",
      quantity: group.quantity,
      revenue: group.revenue,
      transactions: group.transactions,
    })),
    filters: { products: productNames, channels: channelOptions },
    // Groups are ordered by date, so the first and last bound the sales history.
    dateBounds: { min: groups[0]?.date ?? today, max: groups[groups.length - 1]?.date ?? today },
  };
}
