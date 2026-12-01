import { redirect } from "next/navigation";
import { DocumentSheetSettings } from "@/components/DocumentSheetSettings";
import { PageHeader } from "@/components/ui/PageHeader";
import { getCurrentUser } from "@/lib/auth";
import { getBillingSheetConfig } from "@/lib/billing-google-sheet";
import { getDocumentSheetSetting } from "@/lib/document-sheet-settings";

export default async function SheetTemplatesPage() {
  const user = await getCurrentUser();
  if (user?.role !== "ADMIN") redirect("/");

  const [shipment, billing] = await Promise.all([getDocumentSheetSetting("shipment"), getBillingSheetConfig()]);
  return <>
    <PageHeader title="試算表公版" description="貼上公版頁籤的 Google 試算表連結，並授予 ERP 的 Google 服務帳號編輯權限。" />
    <div className="sheet-template-settings">
      <DocumentSheetSettings kind="shipment" title="出貨單" spreadsheetId={shipment?.spreadsheetId ?? ""} templateTab={shipment?.templateTab ?? ""} />
      <DocumentSheetSettings kind="billing" title="請款單" spreadsheetId={billing.spreadsheetId} templateTab={billing.templateSheetName} />
    </div>
  </>;
}
