import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse } from "@/lib/auth";
import { requireApiKey } from "@/lib/api-key-auth";
import { prisma } from "@/lib/prisma";
import { reverseInventoryMovement } from "@/lib/services/movements";

const MEDUSA_SYNC_USER_EMAIL = "medusa-sync@internal.neverland";
const schema = z.object({ orderId: z.string().trim().min(1).max(200) });

export async function POST(request: Request) {
  try {
    await requireApiKey(request);
    const parsed = schema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: "請提供正確的訂單編號" }, { status: 400 });
    const referencePrefix = `medusa:${parsed.data.orderId}:`;
    const [syncUser, movements] = await Promise.all([
      prisma.user.findUnique({ where: { email: MEDUSA_SYNC_USER_EMAIL } }),
      prisma.stockMovement.findMany({
        where: { referenceNo: { startsWith: referencePrefix }, reversalOfId: null },
        include: { reversal: true },
      }),
    ]);
    if (!syncUser) throw new Error("找不到 Medusa 自動同步使用者，請先執行 db:seed");
    if (!movements.length) return NextResponse.json({ error: "找不到這張 Medusa 訂單的出貨異動" }, { status: 404 });

    const pending = movements.filter((movement) => !movement.reversal && !movement.reversedAt);
    for (const movement of pending) {
      await reverseInventoryMovement(movement.id, { userId: syncUser.id, role: syncUser.role });
    }
    return NextResponse.json({
      orderId: parsed.data.orderId,
      status: pending.length ? "canceled" : "already_canceled",
      reversed: pending.length,
    });
  } catch (error) {
    const authError = authErrorResponse(error);
    if (authError) return NextResponse.json({ error: authError.error }, { status: authError.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "訂單沖銷失敗" }, { status: 409 });
  }
}
