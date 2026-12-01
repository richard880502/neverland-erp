import { NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin, authErrorResponse, requireApiUser } from "@/lib/auth";
import { parseGoogleSheetReference } from "@/lib/google-sheet-source";
import { validateBillingTemplate } from "@/lib/billing-google-sheet";
import { saveDocumentSheetSetting } from "@/lib/document-sheet-settings";
import { validateShipmentTemplate } from "@/lib/shipment-google-sheet";

const schema = z.object({
  kind: z.enum(["shipment", "billing"]),
  sheetReference: z.string().trim().min(1).max(500),
  templateTab: z.string().trim().max(100),
});

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const auth = await requireApiUser({ roles: ["ADMIN"] });
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "請輸入有效的 Google 試算表連結" }, { status: 400 });

    const { kind, sheetReference, templateTab } = parsed.data;
    const spreadsheetId = parseGoogleSheetReference(sheetReference);
    const gid = sheetReference.match(/[?#&]gid=(\d+)(?:[&#]|$)/)?.[1];
    if (!templateTab && gid === undefined) {
      return NextResponse.json({ error: "請貼上包含頁籤的連結，或填寫公版頁籤名稱" }, { status: 400 });
    }
    const reference = templateTab ? { name: templateTab } : { sheetId: Number(gid) };
    const title = kind === "shipment"
      ? (await validateShipmentTemplate(spreadsheetId, reference)).title
      : await validateBillingTemplate(spreadsheetId, reference);
    const setting = await saveDocumentSheetSetting(kind, spreadsheetId, title, auth.user.id);
    return NextResponse.json({ spreadsheetId: setting.spreadsheetId, templateTab: setting.templateTab });
  } catch (error) {
    const authError = authErrorResponse(error);
    if (authError) return NextResponse.json({ error: authError.error }, { status: authError.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "無法儲存試算表公版設定" }, { status: 400 });
  }
}
