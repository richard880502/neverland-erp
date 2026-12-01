import assert from "node:assert/strict";
import test from "node:test";
import { planShipmentSheet, shipmentSheetTitle } from "../lib/shipment-sheet-layout";

type Shipment = Parameters<typeof planShipmentSheet>[0];

test("shipment titles use the store and planned date in Taipei", () => {
  const date = new Date("2026-11-30T16:00:00.000Z");
  assert.equal(shipmentSheetTitle("Chambers", date, []), "Chambers_2026-12-01");
  assert.equal(shipmentSheetTitle("Chambers", date, ["chambers_2026-12-01", "Chambers_2026-12-01-02"]), "Chambers_2026-12-01-03");
  assert.equal(shipmentSheetTitle(" 台北/西區 ", null, []), "台北-西區_日期未定");
});

test("long store names keep the complete date and sequence within the tab length limit", () => {
  const name = "台".repeat(85) + "😀".repeat(20);
  const date = new Date("2026-12-01T05:00:00.000Z");
  const first = shipmentSheetTitle(name, date, []);
  const second = shipmentSheetTitle(name, date, [first]);
  assert.ok(first.length <= 100 && second.length <= 100);
  assert.match(first, /_2026-12-01$/);
  assert.match(second, /_2026-12-01-02$/);
  assert.ok(first.isWellFormed() && second.isWellFormed());
});

function shipment(lines: { name: string; size: string; quantity: number }[]) {
  return {
    kind: "CONSIGNMENT",
    channel: { name: "SIMON" },
    plannedDate: new Date("2026-11-25T16:00:00.000Z"),
    freightRecoverable: 80,
    shippingMethod: "親送",
    lines: lines.map((line) => ({ ...line, retailPrice: 3080, tradePrice: 1540 })),
  } as unknown as Shipment;
}

test("261126 retains four item rows and includes extra sizes in the subtotals", () => {
  const plan = planShipmentSheet(shipment([
    { name: "Jacket", size: "S(01)", quantity: 5 },
    { name: "Jacket", size: "2XL", quantity: 2 },
    { name: "Jacket", size: "F", quantity: 1 },
  ]), 17, 4);
  assert.equal(plan.itemRows, 4);
  const [items, freight, method, total, dealer] = plan.requests.map((request) => request.updateCells);
  assert.equal(items?.range?.startRowIndex, 2);
  assert.equal(items?.range?.endRowIndex, 6);
  assert.deepEqual(items?.rows?.[0]?.values?.map((cell) => cell.userEnteredValue), [
    { stringValue: "Jacket" }, { numberValue: 5 }, undefined, undefined, undefined, { numberValue: 1 },
    { formulaValue: "=SUM(B3:F3)+2" }, { numberValue: 3080 }, { stringValue: "2XL × 2" },
  ]);
  assert.equal(freight?.start?.rowIndex, 7);
  assert.equal(method?.start?.columnIndex, 6);
  assert.equal(total?.rows?.[0]?.values?.[0]?.userEnteredValue?.formulaValue, "=SUM(G3:G6)");
  assert.equal(dealer?.start?.rowIndex, 9);
  assert.match(dealer?.rows?.[0]?.values?.[0]?.userEnteredValue?.stringValue ?? "", /2026\/11\/26/);
  assert.equal(plan.requests.length, 5);
});

test("adding and removing item rows moves the footer with the template formatting", () => {
  const items = Array.from({ length: 6 }, (_, index) => ({ name: `Item ${index}`, size: "M", quantity: 1 }));
  const expanded = planShipmentSheet(shipment(items), 17, 4);
  assert.equal(expanded.itemRows, 6);
  assert.equal(expanded.requests[0]?.insertDimension?.range?.startIndex, 6);
  assert.equal(expanded.requests[1]?.copyPaste?.pasteType, "PASTE_FORMAT");
  assert.equal(expanded.requests[3]?.updateCells?.start?.rowIndex, 9);
  assert.equal(expanded.requests[5]?.updateCells?.rows?.[0]?.values?.[0]?.userEnteredValue?.formulaValue, "=SUM(G3:G8)");

  const shrunk = planShipmentSheet(shipment(items.slice(0, 1)), 17, expanded.itemRows);
  assert.equal(shrunk.itemRows, 4);
  assert.deepEqual(shrunk.requests[0]?.deleteDimension?.range, { sheetId: 17, dimension: "ROWS", startIndex: 6, endIndex: 8 });
  assert.equal(shrunk.requests[2]?.updateCells?.start?.rowIndex, 7);
});
