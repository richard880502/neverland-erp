import { randomInt } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getGoogleSheetsApiClient } from "@/lib/google-sheet-source";
import { documentSheetUrl, duplicateDocumentSheet, quoteSheetName, readDocumentSheets } from "@/lib/document-google-sheet";
import { findDocumentTemplate, getDocumentSheetSetting, type TemplateReference } from "@/lib/document-sheet-settings";
import { BASE_ITEM_ROWS, planShipmentSheet, SHIPMENT_HEADERS, SHIPMENT_SHEET_METADATA, shipmentSheetTitle } from "@/lib/shipment-sheet-layout";
import { acquireOrExplain, isLockTimeoutError, lockShipment, SHIPMENT_BUSY_MESSAGE, SHIPMENT_SHEET_LOCK_TIMEOUT, SHIPMENT_WORKBOOK_BUSY_MESSAGE } from "@/lib/services/shipment-lock";

const MARKER = "NEVERLAND_SHIPMENT_TEMPLATE_V1";
const HEADERS = ["品項", "S", "M", "L", "XL", "2XL", "F"];
// Each Sheets request is capped so the render (and the shipment lock it holds) cannot hang.
// Worst case: two lock waits (15s) plus four capped requests stays under the transaction timeout.
const SHEETS_REQUEST_TIMEOUT_MS = 12_000;
const RENDER_TRANSACTION_TIMEOUT_MS = 75_000;
type Shipment = Prisma.ShipmentGetPayload<{ include: { channel: true; lines: true } }>;
function day(date: Date | null) { return date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : ""; }

export async function validateShipmentTemplate(
  spreadsheetId: string,
  reference: TemplateReference,
  sheets = getGoogleSheetsApiClient(true),
  workbook?: Awaited<ReturnType<typeof readDocumentSheets>>,
) {
  const tabs = workbook ?? await readDocumentSheets(sheets, spreadsheetId, true);
  const template = findDocumentTemplate(tabs.flatMap(({ properties }) => properties ? [properties] : []), reference);
  if (template?.sheetId == null || !template.title) throw new Error("找不到指定的出貨公版頁籤，請確認連結或頁籤名稱");
  if (tabs.find((tab) => tab.properties?.sheetId === template.sheetId)?.developerMetadata?.some((entry) => entry.metadataKey === SHIPMENT_SHEET_METADATA)) {
    throw new Error("請選擇出貨公版頁籤");
  }
  const response = await sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges: [`${quoteSheetName(template.title)}!A2:I2`, `${quoteSheetName(template.title)}!A8:I11`],
  });
  const [headers, footer] = response.data.valueRanges ?? [];
  if (SHIPMENT_HEADERS.some((header, index) => headers?.values?.[0]?.[index] !== header)
    || !String(footer?.values?.[0]?.[0] ?? "").startsWith("運費") || footer?.values?.[1]?.[7] !== "總件數"
    || !String(footer?.values?.[2]?.[0] ?? "").includes("預計出貨日期")) {
    throw new Error("出貨公版格式與 261126 不符，請確認第 2 列標題與第 8 至 10 列的頁尾");
  }
  return { sheetId: template.sheetId, title: template.title };
}

export async function renderShipmentSheet(id: string, actorId: string) {
  try {
    return await renderShipmentSheetInTransaction(id, actorId);
  } catch (error) {
    if (isLockTimeoutError(error)) throw new Error(SHIPMENT_BUSY_MESSAGE);
    if (isTimeoutError(error)) throw new Error("Google 試算表回應逾時，請稍後再按一次「更新出貨表」");
    throw error;
  }
}

// Google request timeouts (gaxios) and an expired Prisma transaction both mean "try again later".
function isTimeoutError(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  const failure = error as { name?: unknown; code?: unknown; message?: unknown };
  return failure.name === "TimeoutError" || failure.code === "ETIMEDOUT" || failure.code === "P2028"
    || (typeof failure.message === "string" && /timeout/i.test(failure.message));
}

async function renderShipmentSheetInTransaction(id: string, actorId: string) {
  return prisma.$transaction(async (tx) => {
    // A transaction-scoped lock serializes retries, including remote tab creation.
    await lockShipment(tx, id, SHIPMENT_SHEET_LOCK_TIMEOUT);
    const shipment = await tx.shipment.findUnique({ where: { id }, include: { channel: true, lines: true } });
    if (!shipment) throw new Error("找不到出貨單");
    const setting = shipment.sheetSpreadsheetId ? null : await getDocumentSheetSetting("shipment", tx);
    const spreadsheetId = shipment.sheetSpreadsheetId ?? setting?.spreadsheetId;
    if (!spreadsheetId) throw new Error("請由管理員到「試算表公版」設定出貨單");
    if (setting) {
      // New orders for the same workbook choose their titles one at a time.
      await acquireOrExplain(
        tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('shipment-sheet-workbook'), hashtext(${spreadsheetId}))::text`),
        SHIPMENT_WORKBOOK_BUSY_MESSAGE,
      );
    }
    const sheets = getGoogleSheetsApiClient(true, { timeoutMs: SHEETS_REQUEST_TIMEOUT_MS });
    const all = await readDocumentSheets(sheets, spreadsheetId, true);
    // A Google batch may succeed before the ERP transaction saves the sheet link.
    const existing = shipment.sheetTabName
      ? all.find((sheet) => sheet.properties?.title === shipment.sheetTabName)
      : all.find((sheet) => sheet.developerMetadata?.some((entry) =>
        entry.metadataKey === SHIPMENT_SHEET_METADATA && entry.metadataValue?.split(":")[0] === id,
      ));
    const tab = existing?.properties;
    if (shipment.sheetTabId != null && tab?.sheetId !== shipment.sheetTabId) throw new Error("已連結的出貨頁籤不存在或識別碼不符");
    const tabName = tab?.title ?? shipmentSheetTitle(
      shipment.channel.name,
      shipment.plannedDate,
      all.flatMap((sheet) => sheet.properties?.title ? [sheet.properties.title] : []),
    );
    let sheetId: number;
    if (tab?.sheetId == null) {
      if (!setting) throw new Error("已連結的出貨頁籤不存在");
      const template = await validateShipmentTemplate(spreadsheetId, { name: setting.templateTab }, sheets, all);
      const usedIds = new Set(all.map((sheet) => sheet.properties?.sheetId));
      do { sheetId = randomInt(1, 2 ** 31); } while (usedIds.has(sheetId));
      const { requests, itemRows } = planShipmentSheet(shipment, sheetId, BASE_ITEM_ROWS);
      await duplicateDocumentSheet(sheets, spreadsheetId, {
        sourceSheetId: template.sheetId, newSheetId: sheetId, newSheetName: tabName,
      }, [
        ...requests,
        { createDeveloperMetadata: { developerMetadata: {
          metadataKey: SHIPMENT_SHEET_METADATA, metadataValue: `${id}:${itemRows}`, location: { sheetId }, visibility: "DOCUMENT",
        } } },
      ]);
    } else {
      sheetId = tab.sheetId;
      const metadata = existing?.developerMetadata?.find((entry) => entry.metadataKey === SHIPMENT_SHEET_METADATA);
      if (metadata?.metadataId != null) {
        const [owner, count] = (metadata.metadataValue ?? "").split(":");
        const previousRows = Number(count);
        if (owner !== id || !Number.isInteger(previousRows) || previousRows < BASE_ITEM_ROWS || previousRows > 100) {
          throw new Error("出貨頁籤識別資訊不符，已停止更新");
        }
        const { requests, itemRows } = planShipmentSheet(shipment, sheetId, previousRows);
        await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [
          ...requests,
          { updateDeveloperMetadata: {
            dataFilters: [{ developerMetadataLookup: { metadataId: metadata.metadataId } }],
            developerMetadata: { metadataValue: `${id}:${itemRows}` },
            fields: "metadataValue",
          } },
        ] } });
      } else {
        if (!shipment.sheetSpreadsheetId || (tab.gridProperties?.columnCount ?? 0) < 53) {
          throw new Error("出貨頁籤識別資訊不符，已停止更新");
        }
        await updateLegacyShipmentSheet(sheets, spreadsheetId, tabName, sheetId, tab.gridProperties, shipment);
      }
    }
    const url = documentSheetUrl(spreadsheetId, sheetId);
    await tx.shipment.update({ where: { id }, data: { sheetSpreadsheetId: spreadsheetId, sheetTabName: tabName, sheetTabId: sheetId, sheetUrl: url } });
    await tx.auditLog.create({ data: { userId: actorId, action: "SHIPMENT_SHEET_RENDERED", entityType: "Shipment", entityId: id } });
    return { url };
  }, { timeout: RENDER_TRANSACTION_TIMEOUT_MS });
}

// Previously linked V1 tabs retain their original format and ownership marker.
async function updateLegacyShipmentSheet(
  sheets: ReturnType<typeof getGoogleSheetsApiClient>,
  spreadsheetId: string,
  tabName: string,
  sheetId: number,
  grid: { rowCount?: number | null; columnCount?: number | null } | null | undefined,
  shipment: Shipment,
) {
    const id = shipment.id;
    const ownership = await sheets.spreadsheets.values.batchGet({ spreadsheetId, ranges: [`${quoteSheetName(tabName)}!BA1:BA2`] });
    const ownerValues = ownership.data.valueRanges?.[0]?.values ?? [];
    if (ownerValues[0]?.[0] !== MARKER || (ownerValues[1]?.[0] && ownerValues[1][0] !== id)) throw new Error("出貨頁籤識別標記不符，已停止更新");
    const standard = HEADERS.slice(1);
    const extras = [...new Set(shipment.lines.map((line) => line.size?.trim() || "未標示").filter((size) => !standard.includes(size)))].sort();
    const sizes = [...standard, ...extras];
    if (sizes.length > 40) throw new Error("尺寸種類超過範本可容納的數量");
    const groups = new Map<string, { name: string; retail: number; trade: number; quantities: Map<string, number> }>();
    for (const line of shipment.lines) {
      const retail = Number(line.retailPrice); const trade = Number(line.tradePrice);
      const key = JSON.stringify([line.name, retail, trade]);
      const group = groups.get(key) ?? { name: line.name, retail, trade, quantities: new Map() };
      const size = line.size?.trim() || "未標示";
      group.quantities.set(size, (group.quantities.get(size) ?? 0) + line.quantity); groups.set(key, group);
    }
    const rows: (string | number)[][] = [["Neverland"], ["品項", ...sizes, "售價", shipment.kind === "BUYOUT" ? "買斷價格" : "寄賣價格", "件數", "運費"], ...[...groups.values()].map((g) => [g.name, ...sizes.map((size) => g.quantities.get(size) ?? ""), g.retail, g.trade, [...g.quantities.values()].reduce((a, b) => a + b, 0), ""]), ["合計", ...sizes.map((size) => shipment.lines.filter((line) => (line.size?.trim() || "未標示") === size).reduce((sum, line) => sum + line.quantity, 0)), "", "", shipment.lines.reduce((sum, line) => sum + line.quantity, 0), shipment.freightRecoverable == null ? (shipment.freightActual == null ? "待確認" : 0) : Number(shipment.freightRecoverable)], ["物流方式", shipment.shippingMethod ?? ""], ["收件人", shipment.recipient ?? "", "電話", shipment.contactPhone ?? ""], ["地址", shipment.address ?? ""], ["預計出貨日", day(shipment.plannedDate)], ["實際出貨日", day(shipment.dispatchedAt)], ["備註", shipment.note ?? ""]];
    const cellRows = rows.map((row) => ({ values: row.map((value) => ({ userEnteredValue: typeof value === "number" ? { numberValue: value } : { stringValue: value } })) }));
    // One atomic Sheets batch both refreshes the grid and records ownership.
    // A bounded range clears only app-owned cells omitted from the supplied rows.
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [
      { updateSheetProperties: { properties: { sheetId, gridProperties: { rowCount: Math.max(1000, grid?.rowCount ?? 1000), columnCount: Math.max(55, grid?.columnCount ?? 55) } }, fields: "gridProperties.rowCount,gridProperties.columnCount" } },
      { updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 1000, startColumnIndex: 0, endColumnIndex: 51 }, rows: cellRows, fields: "userEnteredValue" } },
      { updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 2, startColumnIndex: 52, endColumnIndex: 53 }, rows: [{ values: [{ userEnteredValue: { stringValue: MARKER } }] }, { values: [{ userEnteredValue: { stringValue: id } }] }], fields: "userEnteredValue" } },
    ] } });
}
