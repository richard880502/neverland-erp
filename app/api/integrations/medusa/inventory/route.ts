import { NextResponse } from "next/server";
import { authErrorResponse } from "@/lib/auth";
import { requireApiKey } from "@/lib/api-key-auth";
import { inventoryMovementTotals } from "@/lib/inventory-balance";
import { sumInventory } from "@/lib/inventory";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    await requireApiKey(request);
    const requested = new URL(request.url).searchParams.get("skus")
      ?.split(",")
      .map((sku) => sku.trim())
      .filter(Boolean);
    const skus = requested ? [...new Set(requested)].slice(0, 500) : undefined;
    const products = await prisma.product.findMany({
      where: skus ? { sku: { in: skus } } : undefined,
      orderBy: { sku: "asc" },
    });
    const totals = await inventoryMovementTotals(prisma, { productIds: products.map((product) => product.id) });
    const totalsByProduct = new Map<string, typeof totals>();
    for (const total of totals) {
      const rows = totalsByProduct.get(total.productId) ?? [];
      rows.push(total);
      totalsByProduct.set(total.productId, rows);
    }

    return NextResponse.json({
      items: products.map((product) => ({
        sku: product.sku,
        name: product.name,
        size: product.size,
        listPrice: product.listPrice == null ? null : Number(product.listPrice),
        active: product.active,
        warehouse: sumInventory(totalsByProduct.get(product.id) ?? []).warehouse,
        createdAt: product.createdAt.toISOString(),
        updatedAt: product.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    const authError = authErrorResponse(error);
    if (authError) return NextResponse.json({ error: authError.error }, { status: authError.status });
    return NextResponse.json({ error: "庫存資料無法讀取" }, { status: 500 });
  }
}
