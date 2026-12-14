import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { prisma } from "../../lib/prisma";
import { callMcpTool } from "../../lib/mcp/registry";
import { createInventoryMovement } from "../../lib/services/movements";
import { saveShipment } from "../../lib/services/shipments";
import type { McpAuth } from "../../lib/mcp/oauth";

const suffix = "mcp-shipments-" + randomUUID().slice(0, 8);
const skus = [suffix + "-A", suffix + "-B"];
const clientId = suffix + "-client";
let userId = "";
let channelId = "";
let createdShippingCategory = false;

async function cleanup() {
  if (channelId) {
    const shipments = await prisma.shipment.findMany({ where: { channelId }, select: { id: true } });
    await prisma.shipment.deleteMany({ where: { channelId } });
    await prisma.financeTransaction.deleteMany({ where: { sourceRef: { in: shipments.map((s) => `MOVEMENT_SHIPPING:SHIPMENT:${s.id}`) } } });
    await prisma.shippingGroup.deleteMany({ where: { channelId } });
  }
  if (userId) {
    await prisma.financeTransaction.deleteMany({ where: { createdById: userId } });
    await prisma.googleSheetMovementQueue.deleteMany({ where: { movement: { createdById: userId } } });
    await prisma.stockMovement.deleteMany({ where: { createdById: userId } });
    await prisma.auditLog.deleteMany({ where: { userId } });
    await prisma.mcpPreparedAction.deleteMany({ where: { userId } });
    await prisma.mcpConnection.deleteMany({ where: { userId } });
  }
  await prisma.product.deleteMany({ where: { sku: { in: skus } } });
  if (channelId) await prisma.channel.deleteMany({ where: { id: channelId } });
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
  if (createdShippingCategory) await prisma.financeCategory.deleteMany({ where: { code: "shipping" } });
}

test.after(async () => { await cleanup(); await prisma.$disconnect(); });

type Prepared = { requiresConfirmation: true; confirmationToken: string; preview: Record<string, unknown> };
async function prepare(name: string, command: Record<string, unknown>, auth: McpAuth) {
  const result = (await callMcpTool(name, command, auth)).structuredContent as Prepared;
  assert.equal(result.requiresConfirmation, true, `${name} must preview before writing`);
  return result;
}
async function commit(name: string, command: Record<string, unknown>, auth: McpAuth) {
  const { confirmationToken } = await prepare(name, command, auth);
  return (await callMcpTool(name, { ...command, confirmationToken }, auth)).structuredContent as Record<string, unknown>;
}

test("MCP shipment tools run the ERP shipment flow with preview and confirmation", async () => {
  const user = await prisma.user.create({ data: { email: suffix + "@example.com", name: suffix, passwordHash: "unused", role: "STAFF", mustChangePassword: false } });
  userId = user.id;
  const channel = await prisma.channel.create({ data: { name: suffix, type: "CONSIGNMENT", settlementRate: 0.6, contactName: "店長" } });
  channelId = channel.id;
  if (!await prisma.financeCategory.findUnique({ where: { code: "shipping" } })) {
    await prisma.financeCategory.create({ data: { id: randomUUID(), code: "shipping", name: "物流費", direction: "EXPENSE" } });
    createdShippingCategory = true;
  }
  const [a, b] = await Promise.all([
    prisma.product.create({ data: { sku: skus[0], name: "Shipment A", listPrice: 1000 } }),
    prisma.product.create({ data: { sku: skus[1], name: "Shipment B", listPrice: 500 } }),
  ]);
  const webActor = { userId, role: "STAFF" } as const;
  await createInventoryMovement({ productId: a.id, type: "RECEIVE", quantity: 5 }, webActor);
  await createInventoryMovement({ productId: b.id, type: "RECEIVE", quantity: 5 }, webActor);
  const scopes: McpAuth["scopes"] = ["inventory:read", "inventory:write"];
  const conn = await prisma.mcpConnection.create({ data: { userId, clientId, clientName: suffix, scopes } });
  const auth: McpAuth = { userId, role: "STAFF", scopes, clientId, connectionId: conn.id };

  // Draft: preview prices like the ERP page and writes nothing until confirmed.
  const draftCommand = { channelId, plannedDate: "2042-06-01", shippingMethod: "黑貓宅急便", items: [{ sku: skus[0], quantity: 2 }, { productId: b.id, quantity: 1 }] };
  const preview = await prepare("save_shipment_draft", draftCommand, auth);
  const previewLines = preview.preview.lines as Array<{ sku: string; tradePrice: number; warehouse: number }>;
  assert.deepEqual(previewLines.map((line) => [line.sku, line.tradePrice, line.warehouse]), [[skus[0], 600, 5], [skus[1], 300, 5]]);
  assert.equal((preview.preview.totals as { tradeTotal: number }).tradeTotal, 1500);
  assert.equal(await prisma.shipment.count({ where: { channelId } }), 0);

  const created = await callMcpTool("save_shipment_draft", { ...draftCommand, confirmationToken: preview.confirmationToken }, auth);
  const draft = (created.structuredContent as { shipment: { id: string; status: string; kind: string; tradeTotal: number } }).shipment;
  assert.equal(draft.status, "DRAFT");
  assert.equal(draft.kind, "CONSIGNMENT");
  assert.equal(draft.tradeTotal, 1500);
  await assert.rejects(callMcpTool("save_shipment_draft", { ...draftCommand, confirmationToken: preview.confirmationToken }, auth), /confirmationToken/);

  // The same draft saved through the ERP service stores identical lines.
  const web = await saveShipment({ channelId, kind: "CONSIGNMENT", plannedDate: "2042-06-01", shippingMethod: "黑貓宅急便", lines: [{ productId: a.id, quantity: 2 }, { productId: b.id, quantity: 1 }] }, webActor);
  const mcpLines = await prisma.shipmentLine.findMany({ where: { shipmentId: draft.id }, orderBy: { sku: "asc" } });
  const webLines = await prisma.shipmentLine.findMany({ where: { shipmentId: web.id }, orderBy: { sku: "asc" } });
  const shape = (lines: typeof mcpLines) => lines.map((line) => [line.sku, line.quantity, Number(line.retailPrice), Number(line.tradePrice)]);
  assert.deepEqual(shape(mcpLines), shape(webLines));

  // A draft edited on the ERP page after the preview invalidates the token.
  const update = { ...draftCommand, shipment: draft.id, items: [{ sku: skus[0], quantity: 3 }] };
  const stale = await prepare("save_shipment_draft", update, auth);
  await saveShipment({ channelId, kind: "CONSIGNMENT", note: "edited on the page", lines: [{ productId: a.id, quantity: 1 }] }, webActor, draft.id);
  await assert.rejects(callMcpTool("save_shipment_draft", { ...update, confirmationToken: stale.confirmationToken }, auth), /confirmationToken/);
  await commit("save_shipment_draft", update, auth);

  const listed = (await callMcpTool("list_shipments", { status: "DRAFT", channelId }, auth)).structuredContent as { shipments: Array<{ id: string; quantity: number }> };
  assert.deepEqual(listed.shipments.map((s) => s.id).sort(), [draft.id, web.id].sort());
  const detail = (await callMcpTool("get_shipment", { shipment: draft.id }, auth)).structuredContent as { lines: Array<{ sku: string; quantity: number }> };
  assert.deepEqual(detail.lines.map((line) => [line.sku, line.quantity]), [[skus[0], 3]]);

  // Dispatch: preview shows the warehouse effect; confirming deducts stock once.
  const dispatchPreview = await prepare("dispatch_shipment", { shipment: draft.id }, auth);
  assert.equal(dispatchPreview.preview.canDispatch, true);
  assert.deepEqual((dispatchPreview.preview.lines as Array<{ warehouseAfter: number }>).map((line) => line.warehouseAfter), [2]);
  // Dispatch tells Medusa which SKUs left the warehouse (after commit, signed).
  const notified: Array<{ url: string; body: string; signature: string | null }> = [];
  const realFetch = globalThis.fetch;
  const notifyEnv = { url: process.env.MEDUSA_NOTIFY_URL, secret: process.env.MEDUSA_NOTIFY_SECRET };
  process.env.MEDUSA_NOTIFY_URL = "http://medusa.test/hooks/erp/changed";
  process.env.MEDUSA_NOTIFY_SECRET = "test-secret";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    notified.push({ url: String(url), body: String(init?.body), signature: new Headers(init?.headers).get("X-Neverland-Signature") });
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  let dispatched: { shipment: { status: string } };
  try {
    dispatched = (await callMcpTool("dispatch_shipment", { shipment: draft.id, confirmationToken: dispatchPreview.confirmationToken }, auth)).structuredContent as { shipment: { status: string } };
  } finally {
    globalThis.fetch = realFetch;
    if (notifyEnv.url === undefined) delete process.env.MEDUSA_NOTIFY_URL; else process.env.MEDUSA_NOTIFY_URL = notifyEnv.url;
    if (notifyEnv.secret === undefined) delete process.env.MEDUSA_NOTIFY_SECRET; else process.env.MEDUSA_NOTIFY_SECRET = notifyEnv.secret;
  }
  assert.equal(dispatched.shipment.status, "DISPATCHED");
  assert.equal(notified.length, 1);
  assert.equal(notified[0].url, "http://medusa.test/hooks/erp/changed");
  assert.deepEqual(JSON.parse(notified[0].body), { skus: [skus[0]] });
  assert.match(notified[0].signature ?? "", /^[0-9a-f]{64}$/);
  const movements = await prisma.stockMovement.findMany({ where: { referenceNo: draft.id } });
  assert.deepEqual(movements.map((m) => [m.type, m.quantity, Number(m.unitPrice)]), [["CONSIGN_OUT", 3, 600]]);
  await assert.rejects(callMcpTool("dispatch_shipment", { shipment: draft.id }, auth), /已出貨/);
  await assert.rejects(callMcpTool("delete_shipment_draft", { shipment: draft.id }, auth), /不可刪除/);

  // Freight filled in after dispatch syncs one finance expense.
  await assert.rejects(callMcpTool("update_shipment_freight", { shipment: draft.id }, auth), /完整運費/);
  await commit("update_shipment_freight", { shipment: draft.id, freightActual: 120, freightPaid: 120, freightRecoverable: 80 }, auth);
  const expenses = await prisma.financeTransaction.findMany({ where: { sourceRef: `MOVEMENT_SHIPPING:SHIPMENT:${draft.id}` } });
  assert.deepEqual(expenses.map((e) => Number(e.amount)), [120]);
  const withFreight = (await callMcpTool("get_shipment", { shipment: draft.id }, auth)).structuredContent as { freight: unknown };
  assert.deepEqual(withFreight.freight, { actual: 120, paid: 120, recoverable: 80 });

  // Deleting a draft also goes through preview and confirmation.
  await commit("delete_shipment_draft", { shipment: web.id }, auth);
  assert.equal(await prisma.shipment.count({ where: { id: web.id } }), 0);

  // Viewers can read shipments but not write them.
  const viewer: McpAuth = { ...auth, role: "VIEWER" };
  assert.equal(((await callMcpTool("list_shipments", { channelId }, viewer)).structuredContent as { shipments: unknown[] }).shipments.length, 1);
  await assert.rejects(callMcpTool("save_shipment_draft", draftCommand, viewer), /角色權限不足/);
});
