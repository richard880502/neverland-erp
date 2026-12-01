import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { deltas } from "@/lib/inventory";
import { enqueueShipmentSheet, shipmentSheetJobView } from "@/lib/shipment-sheet-queue";
import { getDocumentSheetSetting } from "@/lib/document-sheet-settings";
import {
  deleteShipmentDraft,
  dispatchShipment,
  freightFromInput,
  resolveShipmentDraft,
  saveShipment,
  shipmentInputSchema,
  updateShipmentFreight,
  type ShipmentInput,
} from "@/lib/services/shipments";
import { consumeMcpAction, prepareMcpAction } from "@/lib/mcp/confirmation";
import type { McpAuth, McpScope } from "@/lib/mcp/oauth";

/**
 * 經銷出貨單 (dealer shipment notes) over MCP, mirroring /api/shipments.
 * Every write goes through the same domain services as the ERP pages and
 * uses the preview → confirmationToken flow, like the inventory tools.
 */

type Tool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties?: Record<string, unknown>; required?: string[] };
  annotations: Record<string, boolean>;
  scope: McpScope;
  run: (input: unknown, auth: McpAuth) => Promise<unknown>;
};

const readOnly = { readOnlyHint: true, idempotentHint: true, destructiveHint: false };
const confirmationProperty = { type: "string", description: "第一次 preview 回傳的短效單次 token；只有使用者確認後才能傳入。" };
const shipmentProperty = { type: "string", description: "出貨單 ID（list_shipments 回傳的 id）" };
const freightProperties = {
  freightActual: { type: ["number", "null"], minimum: 0, maximum: 1000000, description: "實際運費。三個運費欄位要一起填，或全部省略表示「運費待確認」" },
  freightPaid: { type: ["number", "null"], minimum: 0, maximum: 1000000, description: "Neverland 先付（記入財務物流支出），不可超過 freightActual" },
  freightRecoverable: { type: ["number", "null"], minimum: 0, maximum: 1000000, description: "之後向通路請款回收的運費，不可超過 freightPaid；同一張出貨單只會請款一次" },
};
const money = z.union([z.null(), z.coerce.number().min(0).max(1_000_000)]).optional();
const shipmentIdSchema = z.string().trim().min(1).max(64);

const draftItemSchema = z.object({
  productId: z.string().trim().min(1).optional(),
  sku: z.string().trim().min(1).max(80).optional(),
  quantity: z.coerce.number().int().positive().max(1_000_000),
}).refine((value) => Boolean(value.productId || value.sku), { message: "每個品項需要 productId 或 sku" });

const draftSchema = z.object({
  shipment: shipmentIdSchema.optional(),
  channelId: z.string().trim().min(1),
  kind: z.enum(["CONSIGNMENT", "BUYOUT"]).optional(),
  plannedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  recipient: z.string().trim().max(120).optional().nullable(),
  contactPhone: z.string().trim().max(120).optional().nullable(),
  address: z.string().trim().max(500).optional().nullable(),
  note: z.string().trim().max(1000).optional().nullable(),
  shippingMethod: z.string().trim().max(120).optional().nullable(),
  freightActual: money,
  freightPaid: money,
  freightRecoverable: money,
  items: z.array(draftItemSchema).min(1).max(100),
  confirmationToken: z.string().optional(),
});

const freightSchema = z.object({
  shipment: shipmentIdSchema,
  freightActual: money,
  freightPaid: money,
  freightRecoverable: money,
  confirmationToken: z.string().optional(),
});

const shipmentInclude = { channel: true, lines: true } satisfies Prisma.ShipmentInclude;
type ShipmentRow = Prisma.ShipmentGetPayload<{ include: typeof shipmentInclude }>;

function tool(definition: Tool) { return definition; }
function json(result: unknown) { return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result }; }
function round(value: number) { return Math.round((value + Number.EPSILON) * 100) / 100; }
function taipeiDate(value: Date | null) {
  return value ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(value) : null;
}
function jsonValue(value: unknown) { return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue; }
function actor(auth: McpAuth) { return { userId: auth.userId, role: auth.role, source: "MCP" as const, connectionId: auth.connectionId, clientId: auth.clientId }; }
const groupKey = (id: string) => `SHIPMENT:${id}`;

function freightView(row: { freightActual: unknown; freightPaid: unknown; freightRecoverable: unknown }) {
  if (row.freightActual == null || row.freightPaid == null || row.freightRecoverable == null) return null;
  return { actual: Number(row.freightActual), paid: Number(row.freightPaid), recoverable: Number(row.freightRecoverable) };
}

function shipmentView(shipment: ShipmentRow, claimed: boolean, includeLines = true) {
  const quantity = shipment.lines.reduce((sum, line) => sum + line.quantity, 0);
  const tradeTotal = round(shipment.lines.reduce((sum, line) => sum + Number(line.tradePrice) * line.quantity, 0));
  return {
    id: shipment.id,
    channel: { id: shipment.channel.id, name: shipment.channel.name, type: shipment.channel.type },
    kind: shipment.kind,
    status: shipment.status,
    createdDate: taipeiDate(shipment.createdAt),
    plannedDate: taipeiDate(shipment.plannedDate),
    dispatchedAt: shipment.dispatchedAt?.toISOString() ?? null,
    recipient: shipment.recipient, contactPhone: shipment.contactPhone, address: shipment.address,
    shippingMethod: shipment.shippingMethod, note: shipment.note,
    freight: freightView(shipment),
    freightClaimed: claimed,
    sheetUrl: shipment.sheetUrl,
    sheetJob: shipmentSheetJobView(shipment),
    skuCount: shipment.lines.length,
    quantity,
    tradeTotal,
    updatedAt: shipment.updatedAt.toISOString(),
    ...(includeLines ? { lines: shipment.lines.map((line) => ({ productId: line.productId, sku: line.sku, name: line.name, size: line.size, quantity: line.quantity, retailPrice: Number(line.retailPrice), tradePrice: Number(line.tradePrice), movementId: line.movementId })) } : {}),
  };
}

async function claimedKeys(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const claims = await prisma.billingShippingClaim.findMany({ where: { groupKey: { in: ids.map(groupKey) } }, select: { groupKey: true } });
  return new Set(claims.map((claim) => claim.groupKey));
}

async function findShipment(id: string) {
  const shipment = await prisma.shipment.findUnique({ where: { id }, include: shipmentInclude });
  if (!shipment) throw new Error("找不到出貨單");
  return shipment;
}

/** Warehouse balance per product, from database totals (inventory deltas are linear in quantity). */
async function warehouseByProduct(productIds: string[]) {
  const groups = productIds.length
    ? await prisma.stockMovement.groupBy({ by: ["productId", "type"], where: { productId: { in: productIds } }, _sum: { quantity: true } })
    : [];
  const warehouse = new Map(productIds.map((id) => [id, 0]));
  for (const group of groups) warehouse.set(group.productId, (warehouse.get(group.productId) ?? 0) + deltas(group.type, group._sum.quantity ?? 0).warehouse);
  return warehouse;
}

async function resolveItems(items: z.infer<typeof draftItemSchema>[]) {
  const skus = items.flatMap((item) => item.productId ? [] : [item.sku!]);
  const bySku = new Map((skus.length ? await prisma.product.findMany({ where: { sku: { in: skus } }, select: { id: true, sku: true } }) : []).map((product) => [product.sku, product.id]));
  return items.map((item) => {
    const productId = item.productId ?? bySku.get(item.sku!);
    if (!productId) throw new Error(`找不到 SKU ${item.sku}`);
    return { productId, quantity: item.quantity };
  });
}

function freightPreview(freight: { actual: number; paid: number; recoverable: number } | null) {
  return freight
    ? { ...freight, absorbed: round(freight.paid - freight.recoverable), note: `財務記 ${freight.paid} 物流支出，之後向通路回收 ${freight.recoverable}` }
    : { note: "運費待確認：出貨時不記運費，之後可用 update_shipment_freight 補登" };
}

function writeAudit(auth: McpAuth, action: string, entityId: string, metadata: Record<string, Prisma.InputJsonValue | null> = {}) {
  return prisma.auditLog.create({ data: { userId: auth.userId, action, entityType: "Shipment", entityId, metadata: { source: "MCP", connectionId: auth.connectionId, clientId: auth.clientId, ...metadata } } });
}

const shipmentTools: Tool[] = [
  tool({
    name: "list_shipments",
    description: "列出經銷出貨單（草稿與已出貨），含通路、件數、寄賣/買斷金額、運費與出貨表連結。",
    inputSchema: { type: "object", properties: {
      status: { type: "string", enum: ["DRAFT", "DISPATCHED"] },
      channelId: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      offset: { type: "integer", minimum: 0 },
    } },
    annotations: readOnly,
    scope: "inventory:read",
    run: async (raw) => {
      const input = z.object({
        status: z.enum(["DRAFT", "DISPATCHED"]).optional(),
        channelId: z.string().trim().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(30),
        offset: z.coerce.number().int().min(0).default(0),
      }).parse(raw);
      const rows = await prisma.shipment.findMany({
        where: { ...(input.status ? { status: input.status } : {}), ...(input.channelId ? { channelId: input.channelId } : {}) },
        include: shipmentInclude, orderBy: { createdAt: "desc" }, take: input.limit, skip: input.offset,
      });
      const claimed = await claimedKeys(rows.map((row) => row.id));
      return { shipments: rows.map((row) => shipmentView(row, claimed.has(groupKey(row.id)), false)), limit: input.limit, offset: input.offset };
    },
  }),
  tool({
    name: "get_shipment",
    description: "取得單一出貨單的完整內容與品項價格快照。",
    inputSchema: { type: "object", required: ["shipment"], properties: { shipment: shipmentProperty } },
    annotations: readOnly,
    scope: "inventory:read",
    run: async (raw) => {
      const { shipment: id } = z.object({ shipment: shipmentIdSchema }).parse(raw);
      const shipment = await findShipment(id);
      const claimed = await claimedKeys([id]);
      return shipmentView(shipment, claimed.has(groupKey(id)));
    },
  }),
  tool({
    name: "save_shipment_draft",
    description: "建立或更新出貨草稿（不扣庫存）。傳 shipment 表示更新既有草稿，會整批取代品項。寄賣價依通路結算比例、首批買斷為售價五折；通路與交易方式不變時保留原價格快照。第一次只回傳 preview 與 confirmationToken；使用者確認後以相同參數加 confirmationToken 再呼叫才會寫入。",
    inputSchema: { type: "object", required: ["channelId", "items"], properties: {
      shipment: { ...shipmentProperty, description: "要更新的草稿 ID；省略表示新增草稿" },
      channelId: { type: "string", description: "寄賣或買斷通路 ID（list_channels）" },
      kind: { type: "string", enum: ["CONSIGNMENT", "BUYOUT"], description: "寄賣或首批買斷；省略時依通路類型" },
      plannedDate: { type: "string", format: "date", description: "預計出貨日 YYYY-MM-DD" },
      recipient: { type: "string" }, contactPhone: { type: "string" }, address: { type: "string" },
      shippingMethod: { type: "string", description: "物流方式，例如 黑貓宅急便" },
      note: { type: "string" },
      ...freightProperties,
      items: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", required: ["quantity"], properties: { productId: { type: "string" }, sku: { type: "string" }, quantity: { type: "integer", minimum: 1 } } } },
      confirmationToken: confirmationProperty,
    } },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
    scope: "inventory:write",
    run: async (raw, auth) => {
      const draft = draftSchema.parse(raw);
      const channel = await prisma.channel.findUnique({ where: { id: draft.channelId }, select: { type: true } });
      const input: ShipmentInput = shipmentInputSchema.parse({
        channelId: draft.channelId,
        kind: draft.kind ?? (channel?.type === "BUYOUT" ? "BUYOUT" : "CONSIGNMENT"),
        plannedDate: draft.plannedDate ?? "",
        recipient: draft.recipient, contactPhone: draft.contactPhone, address: draft.address, note: draft.note, shippingMethod: draft.shippingMethod,
        freightActual: draft.freightActual ?? null, freightPaid: draft.freightPaid ?? null, freightRecoverable: draft.freightRecoverable ?? null,
        lines: await resolveItems(draft.items),
      });
      const resolved = await resolveShipmentDraft(prisma, input, draft.shipment);
      // Any change to the draft, prices or deal terms after the preview invalidates the token.
      const payload = jsonValue({ shipmentId: draft.shipment ?? null, updatedAt: resolved.existing?.updatedAt ?? null, data: resolved.data, lines: resolved.lines });
      if (!draft.confirmationToken) {
        const warehouse = await warehouseByProduct(resolved.lines.map((line) => line.productId));
        return prepareMcpAction("save_shipment_draft", payload, auth, {
          action: draft.shipment ? "更新出貨草稿（不扣庫存）" : "建立出貨草稿（不扣庫存）",
          channel: { id: resolved.channel.id, name: resolved.channel.name, type: resolved.channel.type },
          kind: input.kind,
          rate: resolved.rate,
          plannedDate: input.plannedDate || null,
          recipient: resolved.data.recipient, contactPhone: resolved.data.contactPhone, address: resolved.data.address, shippingMethod: resolved.data.shippingMethod, note: resolved.data.note,
          lines: resolved.lines.map((line) => ({ ...line, lineTotal: round(line.tradePrice * line.quantity), warehouse: warehouse.get(line.productId) ?? 0, warehouseShort: line.quantity > (warehouse.get(line.productId) ?? 0) })),
          totals: { skuCount: resolved.lines.length, quantity: resolved.lines.reduce((sum, line) => sum + line.quantity, 0), tradeTotal: round(resolved.lines.reduce((sum, line) => sum + line.tradePrice * line.quantity, 0)) },
          freight: freightPreview(resolved.freight),
          hint: draft.shipment && resolved.existing?.sheetUrl ? "已有出貨表；更新草稿後請再呼叫 render_shipment_sheet 同步試算表。" : "草稿不占用庫存，確認出貨時才會檢查總倉並扣庫。",
        });
      }
      await consumeMcpAction("save_shipment_draft", draft.confirmationToken, payload, auth);
      const saved = await saveShipment(input, actor(auth), draft.shipment);
      await writeAudit(auth, draft.shipment ? "MCP_SHIPMENT_DRAFT_UPDATED" : "MCP_SHIPMENT_DRAFT_CREATED", saved.id);
      return { committed: true, shipment: shipmentView(await findShipment(saved.id), false) };
    },
  }),
  tool({
    name: "dispatch_shipment",
    description: "確認出貨草稿已實際寄出：從總倉扣庫並建立寄賣出貨或買斷異動，有運費時同步一筆財務物流支出。第一次只回傳 preview（含總倉是否足夠）；使用者確認後帶 confirmationToken 再呼叫才會執行。",
    inputSchema: { type: "object", required: ["shipment"], properties: { shipment: shipmentProperty, confirmationToken: confirmationProperty } },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
    scope: "inventory:write",
    run: async (raw, auth) => {
      const input = z.object({ shipment: shipmentIdSchema, confirmationToken: z.string().optional() }).parse(raw);
      const shipment = await findShipment(input.shipment);
      if (shipment.status !== "DRAFT") throw new Error("這張出貨單已出貨");
      if (!shipment.lines.length) throw new Error("出貨單沒有品項");
      const payload = jsonValue({ shipmentId: shipment.id, updatedAt: shipment.updatedAt });
      if (!input.confirmationToken) {
        const warehouse = await warehouseByProduct(shipment.lines.map((line) => line.productId));
        const lines = shipment.lines.map((line) => ({ sku: line.sku, name: line.name, size: line.size, quantity: line.quantity, warehouse: warehouse.get(line.productId) ?? 0, warehouseAfter: (warehouse.get(line.productId) ?? 0) - line.quantity }));
        return prepareMcpAction("dispatch_shipment", payload, auth, {
          action: `確認出貨並建立${shipment.kind === "BUYOUT" ? "買斷" : "寄賣出貨"}異動`,
          shipment: shipmentView(shipment, false, false),
          lines,
          canDispatch: lines.every((line) => line.warehouseAfter >= 0),
          freight: freightPreview(freightView(shipment)),
          note: "確認後無法回到草稿；若需更正請沖銷產生的庫存異動。",
        });
      }
      await consumeMcpAction("dispatch_shipment", input.confirmationToken, payload, auth);
      const dispatched = await dispatchShipment(shipment.id, actor(auth));
      await writeAudit(auth, "MCP_SHIPMENT_DISPATCHED", shipment.id);
      return { committed: true, shipment: shipmentView(await findShipment(dispatched.id), false) };
    },
  }),
  tool({
    name: "update_shipment_freight",
    description: "補登或修改出貨單運費。草稿只更新欄位；已出貨會同步物流群組、庫存異動運費欄位與財務物流支出，已列入請款單的運費不可修改。三個運費欄位要一起填（草稿可全部省略表示待確認）。第一次只回傳 preview；確認後帶 confirmationToken 再呼叫。",
    inputSchema: { type: "object", required: ["shipment"], properties: { shipment: shipmentProperty, ...freightProperties, confirmationToken: confirmationProperty } },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
    scope: "inventory:write",
    run: async (raw, auth) => {
      const input = freightSchema.parse(raw);
      const freightInput = { freightActual: input.freightActual ?? null, freightPaid: input.freightPaid ?? null, freightRecoverable: input.freightRecoverable ?? null };
      const freight = freightFromInput(freightInput);
      const shipment = await findShipment(input.shipment);
      if (shipment.status === "DISPATCHED" && !freight) throw new Error("已出貨的出貨單請填寫完整運費");
      if ((await claimedKeys([shipment.id])).size) throw new Error("這筆運費已列入請款單，請先作廢請款單再修改");
      const payload = jsonValue({ shipmentId: shipment.id, updatedAt: shipment.updatedAt, freight });
      if (!input.confirmationToken) {
        return prepareMcpAction("update_shipment_freight", payload, auth, {
          action: shipment.status === "DRAFT" ? "更新草稿運費" : "補登／修改已出貨運費並同步財務支出",
          shipment: shipmentView(shipment, false, false),
          current: freightView(shipment),
          next: freightPreview(freight),
        });
      }
      await consumeMcpAction("update_shipment_freight", input.confirmationToken, payload, auth);
      await updateShipmentFreight(shipment.id, freightInput, actor(auth));
      await writeAudit(auth, "MCP_SHIPMENT_FREIGHT_UPDATED", shipment.id, { freight: freight ? jsonValue(freight) : null });
      return { committed: true, shipment: shipmentView(await findShipment(shipment.id), false) };
    },
  }),
  tool({
    name: "delete_shipment_draft",
    description: "刪除出貨草稿（已出貨的不可刪）。已產生的 Google 試算表頁籤不會自動刪除。第一次只回傳 preview；確認後帶 confirmationToken 再呼叫才會刪除。",
    inputSchema: { type: "object", required: ["shipment"], properties: { shipment: shipmentProperty, confirmationToken: confirmationProperty } },
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true },
    scope: "inventory:write",
    run: async (raw, auth) => {
      const input = z.object({ shipment: shipmentIdSchema, confirmationToken: z.string().optional() }).parse(raw);
      const shipment = await findShipment(input.shipment);
      if (shipment.status !== "DRAFT") throw new Error("已出貨的出貨單不可刪除");
      const payload = jsonValue({ shipmentId: shipment.id, updatedAt: shipment.updatedAt });
      if (!input.confirmationToken) {
        return prepareMcpAction("delete_shipment_draft", payload, auth, {
          action: "刪除出貨草稿",
          shipment: shipmentView(shipment, false),
          note: shipment.sheetUrl ? "已產生的 Google 試算表頁籤不會自動刪除，請自行移除。" : null,
        });
      }
      await consumeMcpAction("delete_shipment_draft", input.confirmationToken, payload, auth);
      const result = await deleteShipmentDraft(shipment.id, actor(auth));
      await writeAudit(auth, "MCP_SHIPMENT_DRAFT_DELETED", shipment.id);
      return { committed: true, ...result };
    },
  }),
  tool({
    name: "render_shipment_sheet",
    description: "為出貨單建立或更新 Google 試算表出貨表頁籤（依管理員設定的出貨公版）。第一次只回傳 preview；確認後排入背景任務並回傳 jobId/status，不代表已完成。用 get_shipment 查詢 sheetJob 與連結。",
    inputSchema: { type: "object", required: ["shipment"], properties: { shipment: shipmentProperty, confirmationToken: confirmationProperty } },
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
    scope: "inventory:write",
    run: async (raw, auth) => {
      const input = z.object({ shipment: shipmentIdSchema, confirmationToken: z.string().optional() }).parse(raw);
      const shipment = await findShipment(input.shipment);
      if (!shipment.sheetUrl && !(await getDocumentSheetSetting("shipment"))) throw new Error("請由管理員到「試算表公版」設定出貨單");
      const payload = jsonValue({ shipmentId: shipment.id, updatedAt: shipment.updatedAt });
      if (!input.confirmationToken) {
        return prepareMcpAction("render_shipment_sheet", payload, auth, {
          action: shipment.sheetUrl ? "以目前出貨單內容更新既有出貨表頁籤" : "依出貨公版建立新的出貨表頁籤",
          shipment: shipmentView(shipment, false, false),
          sheetUrl: shipment.sheetUrl,
        });
      }
      await consumeMcpAction("render_shipment_sheet", input.confirmationToken, payload, auth);
      const result = await enqueueShipmentSheet(shipment.id, auth.userId, shipment.updatedAt);
      await writeAudit(auth, "MCP_SHIPMENT_SHEET_QUEUED", shipment.id, { jobId: result.jobId });
      return { committed: true, queued: true, ...result };
    },
  }),
];

function roleAllowsTool(definition: Tool, role: McpAuth["role"]) {
  if (role === "ADMIN" || role === "STAFF") return true;
  return definition.annotations.readOnlyHint === true;
}

export function hasShipmentMcpTool(name: string) {
  return shipmentTools.some((definition) => definition.name === name);
}

export function listShipmentMcpTools(auth?: McpAuth) {
  return shipmentTools
    .filter((definition) => !auth || (auth.scopes.includes(definition.scope) && roleAllowsTool(definition, auth.role)))
    .map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
}

export async function callShipmentMcpTool(name: string, input: unknown, auth: McpAuth) {
  const definition = shipmentTools.find((candidate) => candidate.name === name);
  if (!definition) throw new Error("找不到 Shipment MCP tool");
  if (!auth.scopes.includes(definition.scope)) throw new Error("OAuth scope 不足");
  if (!roleAllowsTool(definition, auth.role)) throw new Error("ERP 角色權限不足");
  return json(await definition.run(input ?? {}, auth));
}
