import type { sheets_v4 } from "googleapis";

export async function readDocumentSheets(sheets: sheets_v4.Sheets, spreadsheetId: string, includeOwnership = false) {
  const metadata = includeOwnership ? ",developerMetadata(metadataId,metadataKey,metadataValue)" : "";
  const response = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: `sheets(properties(sheetId,title,index,gridProperties(rowCount,columnCount))${metadata})`,
  });
  return response.data.sheets ?? [];
}

export async function duplicateDocumentSheet(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  duplicateSheet: sheets_v4.Schema$DuplicateSheetRequest,
  followUp: sheets_v4.Schema$Request[] = [],
) {
  const result = await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: { requests: [{ duplicateSheet }, ...followUp] },
  });
  return result.data.replies?.[0]?.duplicateSheet?.properties?.sheetId ?? duplicateSheet.newSheetId ?? null;
}

export function quoteSheetName(name: string) {
  return `'${name.replace(/'/g, "''")}'`;
}

export function documentSheetUrl(spreadsheetId: string, sheetId: number) {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit#gid=${sheetId}`;
}
