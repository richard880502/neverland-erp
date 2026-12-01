import { NextResponse } from "next/server";
import { assertSameOrigin, authErrorResponse, requireApiUser } from "@/lib/auth";
import { enqueueShipmentSheet, getShipmentSheetJob } from "@/lib/shipment-sheet-queue";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(request); const auth = await requireApiUser({ roles: ["ADMIN", "STAFF"] });
    const { id } = await context.params;
    return NextResponse.json(await enqueueShipmentSheet(id, auth.user.id), { status: 202 });
  } catch (error) {
    const authError = authErrorResponse(error); if (authError) return NextResponse.json({ error: authError.error }, { status: authError.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "無法更新出貨表" }, { status: 409 });
  }
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireApiUser();
    const { id } = await context.params;
    return NextResponse.json({ sheetJob: await getShipmentSheetJob(id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const authError = authErrorResponse(error); if (authError) return NextResponse.json({ error: authError.error }, { status: authError.status });
    return NextResponse.json({ error: "無法取得出貨表狀態" }, { status: 404 });
  }
}
