import { NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin, authErrorResponse, clientIp, requireApiUser } from "@/lib/auth";
import { createInventoryMovementsBatch, movementInputSchema } from "@/lib/services/movements";

// The server owns the shipping group key for a batch, as the MCP batch tool does.
const batchInputSchema = z.object({
  movements: z.array(movementInputSchema.omit({ shippingGroupKey: true })).min(1).max(100),
});

/** Writes every row of the movement entry table in one transaction: all rows are saved, or none. */
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const auth = await requireApiUser({ roles: ["ADMIN", "STAFF"] });
    const parsed = batchInputSchema.safeParse(await request.json());
    if (!parsed.success) {
      const row = parsed.error.issues.find((issue) => issue.path[0] === "movements" && typeof issue.path[1] === "number")?.path[1];
      return NextResponse.json({ error: typeof row === "number" ? `第 ${row + 1} 筆：請檢查日期、商品與數量` : "請檢查日期、商品與數量" }, { status: 400 });
    }
    const result = await createInventoryMovementsBatch(parsed.data.movements, { userId: auth.user.id, role: auth.user.role, ipAddress: clientIp(request) });
    return NextResponse.json({ created: result.movements.length, shippingGroupKey: result.shippingGroupKey }, { status: 201 });
  } catch (error) {
    const authError = authErrorResponse(error); if (authError) return NextResponse.json({ error: authError.error }, { status: authError.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "異動無法儲存" }, { status: 409 });
  }
}
