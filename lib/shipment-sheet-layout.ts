import type { Prisma } from "@prisma/client";
import type { sheets_v4 } from "googleapis";

export const SHIPMENT_HEADERS = ["品項", "S(01)", "M(02)", "L(03)", "XL", "F", "件數小計", "售價", "備註"];
export const SHIPMENT_SHEET_METADATA = "NEVERLAND_SHIPMENT_261126";
export const BASE_ITEM_ROWS = 4;
const FIRST_ITEM_INDEX = 2;
const SIZES = ["S", "M", "L", "XL", "F"];

type Shipment = Prisma.ShipmentGetPayload<{ include: { channel: true; lines: true } }>;

const value = (input: string | number | undefined): sheets_v4.Schema$CellData => ({
  userEnteredValue: typeof input === "number" ? { numberValue: input } : input === undefined ? undefined : { stringValue: input },
});
const formula = (input: string): sheets_v4.Schema$CellData => ({ userEnteredValue: { formulaValue: input } });

function dateLabel(date: Date | null) {
  return date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(date).replaceAll("-", "/") : "";
}

export function shipmentSheetTitle(channelName: string, plannedDate: Date | null, occupiedTitles: string[]) {
  const channel = channelName.replace(/[\\/:?*[\]\p{Cc}]+/gu, "-").trim() || "店家";
  const date = dateLabel(plannedDate).replaceAll("/", "-") || "日期未定";
  const occupied = new Set(occupiedTitles.map((title) => title.toLowerCase()));
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? `_${date}` : `_${date}-${String(index).padStart(2, "0")}`;
    const prefix = channel.slice(0, 100 - suffix.length).replace(/[\uD800-\uDBFF]$/u, "");
    const title = prefix + suffix;
    if (!occupied.has(title.toLowerCase())) return title;
  }
}

export function planShipmentSheet(shipment: Shipment, sheetId: number, previousItemRows: number) {
  const groups = new Map<string, { name: string; retail: number; trade: number; quantities: Map<string, number> }>();
  for (const line of shipment.lines) {
    const retail = Number(line.retailPrice);
    const trade = Number(line.tradePrice);
    const key = JSON.stringify([line.name, retail, trade]);
    const group = groups.get(key) ?? { name: line.name, retail, trade, quantities: new Map() };
    const size = (line.size?.trim().toUpperCase() || "未標示").replace(/^(S|M|L)\s*\(0[1-3]\)$/, "$1");
    group.quantities.set(size, (group.quantities.get(size) ?? 0) + line.quantity);
    groups.set(key, group);
  }

  const itemRows = Math.max(BASE_ITEM_ROWS, groups.size);
  const previousItemEnd = FIRST_ITEM_INDEX + previousItemRows;
  const itemEnd = FIRST_ITEM_INDEX + itemRows;
  const requests: sheets_v4.Schema$Request[] = [];
  if (itemRows > previousItemRows) {
    requests.push(
      { insertDimension: { range: { sheetId, dimension: "ROWS", startIndex: previousItemEnd, endIndex: itemEnd }, inheritFromBefore: true } },
      { copyPaste: {
        source: { sheetId, startRowIndex: previousItemEnd - 1, endRowIndex: previousItemEnd, startColumnIndex: 0, endColumnIndex: 9 },
        destination: { sheetId, startRowIndex: previousItemEnd, endRowIndex: itemEnd, startColumnIndex: 0, endColumnIndex: 9 },
        pasteType: "PASTE_FORMAT",
      } },
    );
  }
  if (itemRows < previousItemRows) {
    requests.push({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: itemEnd, endIndex: previousItemEnd } } });
  }

  const kind = shipment.kind === "BUYOUT" ? "買斷" : "寄賣";
  const rows = Array.from(groups.values(), (group, index) => {
    const row = FIRST_ITEM_INDEX + index + 1;
    const extras = Array.from(group.quantities).filter(([size]) => !SIZES.includes(size));
    const extraQuantity = extras.reduce((total, [, quantity]) => total + quantity, 0);
    return { values: [
      value(group.name),
      ...SIZES.map((size) => value(group.quantities.get(size))),
      formula(`=SUM(B${row}:F${row})${extraQuantity ? `+${extraQuantity}` : ""}`),
      { ...value(group.retail), note: `${kind}價：${group.trade}` },
      value(extras.length ? extras.map(([size, quantity]) => `${size} × ${quantity}`).join("、") : undefined),
    ] };
  });

  requests.push({ updateCells: {
    range: { sheetId, startRowIndex: FIRST_ITEM_INDEX, endRowIndex: itemEnd, startColumnIndex: 0, endColumnIndex: 9 },
    rows,
    fields: "userEnteredValue,note",
  } });

  const shippingDetails = [
    shipment.recipient && `收件人：${shipment.recipient}`,
    shipment.contactPhone && `電話：${shipment.contactPhone}`,
    shipment.address && `地址：${shipment.address}`,
    shipment.dispatchedAt && `實際出貨日期：${dateLabel(shipment.dispatchedAt)}`,
    shipment.note && `備註：${shipment.note}`,
  ].filter(Boolean).join("\n");
  const freightLabel = shipment.freightRecoverable == null ? "運費：待確認" : `運費：${Number(shipment.freightRecoverable)}`;
  const write = (rowIndex: number, columnIndex: number, cell: sheets_v4.Schema$CellData) => ({
    updateCells: { start: { sheetId, rowIndex, columnIndex }, rows: [{ values: [cell] }], fields: "userEnteredValue,note" },
  });

  requests.push(
    write(itemEnd + 1, 0, value(freightLabel)),
    write(itemEnd + 1, 6, value(shipment.shippingMethod ?? undefined)),
    write(itemEnd + 2, 8, formula(`=SUM(G${FIRST_ITEM_INDEX + 1}:G${itemEnd})`)),
    write(itemEnd + 3, 0, {
      ...value(`${kind}店家： ${shipment.channel.name}       預計出貨日期：${dateLabel(shipment.plannedDate)}`),
      note: shippingDetails || undefined,
    }),
  );
  return { requests, itemRows };
}
