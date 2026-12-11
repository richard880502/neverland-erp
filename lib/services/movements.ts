import { inventoryMovementTotals } from "@/lib/inventory-balance";
import { randomUUID } from "node:crypto";
import { Prisma, type UserRole } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { deltas, isSale, sumInventory } from "@/lib/inventory";
import { enqueueGoogleSheetMovement } from "@/lib/google-sheet-movement-queue";
import { notifyMedusa } from "@/lib/medusa-notify";

export const movementTypeSchema = z.enum(["RECEIVE", "SHIP", "SALES_RETURN", "PURCHASE_RETURN", "CONSIGN_OUT", "CONSIGN_RETURN", "CONSIGN_SOLD", "BUYOUT", "DEFECT", "ADJUSTMENT"]);
const shippingPayerSchema = z.enum(["COMPANY", "REIMBURSABLE", "CUSTOMER", "CHANNEL", "SUPPLIER"]);

export const movementInputSchema = z.object({
  occurredAt: z.coerce.date().optional(),
  type: movementTypeSchema,
  productId: z.string().min(1),
  channelId: z.string().optional(),
  quantity: z.coerce.number().int().positive(),
  unitPrice: z.union([z.literal(""), z.coerce.number().min(0)]).optional(),
  referenceNo: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
  shippingMethod: z.string().trim().max(120).optional(),
  shippingFee: z.union([z.literal(""), z.coerce.number().min(0).max(1_000_000)]).optional(),
  shippingPayer: z.union([z.literal(""), shippingPayerSchema]).optional(),
  shippingGroupKey: z.string().trim().max(120).optional(),
  shippingActual: z.coerce.number().min(0).max(1000000).optional(),
  shippingPaid: z.coerce.number().min(0).max(1000000).optional(),
  shippingRecoverable: z.coerce.number().min(0).max(1000000).optional(),
});

export const consignmentDirectFulfillmentSchema = z.object({
  occurredAt: z.coerce.date().optional(),
  productId: z.string().min(1),
  sourceChannelId: z.string().min(1),
  salesChannelId: z.string().min(1),
  quantity: z.coerce.number().int().positive(),
  unitPrice: z.coerce.number().min(0),
  referenceNo: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
});

export type MovementInput = z.infer<typeof movementInputSchema>;
export type ConsignmentDirectFulfillmentInput = z.infer<typeof consignmentDirectFulfillmentSchema>;
export type MovementActor = { userId: string; role: UserRole; ipAddress?: string | null; source?: "WEB" | "MCP"; connectionId?: string; clientId?: string };

type ShippingDefaultsRow = {
  defaultShippingMethod: string | null;
  defaultShippingFee: Prisma.Decimal | null;
  defaultShippingPayer: string | null;
};

type ShippingMovementRow = {
  shippingGroupKey: string | null;
};

const SERIALIZABLE_RETRY_LIMIT = 4;
const SHIPPING_MOVEMENT_TYPES = new Set<z.infer<typeof movementTypeSchema>>(["RECEIVE", "SHIP", "SALES_RETURN", "PURCHASE_RETURN", "CONSIGN_OUT", "CONSIGN_RETURN", "BUYOUT"]);
const movementFinanceLabels: Record<z.infer<typeof movementTypeSchema>, string> = {
  RECEIVE: "進貨",
  SHIP: "出貨",
  SALES_RETURN: "銷貨退回",
  PURCHASE_RETURN: "進貨退出",
  CONSIGN_OUT: "寄賣出貨",
  CONSIGN_RETURN: "寄賣退回",
  CONSIGN_SOLD: "寄賣售出",
  BUYOUT: "買斷",
  DEFECT: "瑕疵",
  ADJUSTMENT: "庫存調整",
};

function assertCanWrite(actor: MovementActor) {
  if (actor.role !== "ADMIN" && actor.role !== "STAFF") throw new Error("FORBIDDEN");
}

/** Prisma can wrap SQLSTATE 40001 as P2010 for raw queries or expose it directly through the driver adapter. */
function isRetryableSerializableError(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  type AdapterCause = { originalCode?: unknown; kind?: unknown };
  const failure = error as {
    code?: unknown;
    kind?: unknown;
    meta?: { code?: unknown; driverAdapterError?: { cause?: AdapterCause } };
    cause?: AdapterCause;
  };
  const cause = failure.cause ?? failure.meta?.driverAdapterError?.cause;
  return failure.code === "P2034"
    || (failure.code === "P2010" && failure.meta?.code === "40001")
    || failure.code === "40001"
    || failure.kind === "TransactionWriteConflict"
    || cause?.originalCode === "40001"
    || cause?.kind === "TransactionWriteConflict";
}

export async function serializableTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= SERIALIZABLE_RETRY_LIMIT; attempt += 1) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (!isRetryableSerializableError(error) || attempt === SERIALIZABLE_RETRY_LIMIT) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (2 ** (attempt - 1))));
    }
  }
  throw new Error("庫存交易重試失敗");
}

function hasExplicitShipping(input: MovementInput) {
  return Boolean(
    input.shippingMethod?.trim()
      || (input.shippingFee !== undefined && input.shippingFee !== "")
      || (input.shippingPayer !== undefined && input.shippingPayer !== "")
  );
}

type ShippingOptions = { skipShippingDefaults?: boolean };
export type ExplicitFreight = { actual: number; paid: number; recoverable: number };

/** Explicit freight splits one shipment's cost into what the carrier charged,
 * what Neverland paid, and how much of that payment the dealer owes back. */
export function explicitFreightOf(input: Pick<MovementInput, "shippingActual" | "shippingPaid" | "shippingRecoverable" | "shippingFee" | "shippingPayer">): ExplicitFreight | null {
  const values = [input.shippingActual, input.shippingPaid, input.shippingRecoverable];
  if (values.every((value) => value === undefined)) return null;
  if (values.some((value) => value === undefined)) throw new Error("明細運費需同時填寫實際運費、我方支付與向通路回收金額");
  if ((input.shippingFee !== undefined && input.shippingFee !== "") || (input.shippingPayer !== undefined && input.shippingPayer !== "")) throw new Error("明細運費不可與舊版運費 / 運費處理欄位同時使用");
  const freight = { actual: input.shippingActual!, paid: input.shippingPaid!, recoverable: input.shippingRecoverable! };
  assertFreight(freight);
  return freight;
}

export function assertFreight(freight: ExplicitFreight) {
  if (freight.paid > freight.actual) throw new Error("我方支付的運費不可超過實際運費");
  if (freight.recoverable > freight.paid) throw new Error("向通路回收的運費不可超過我方支付金額");
}

/** Legacy movement columns keep the amount Neverland paid so the existing
 * Finance expense sync and reports stay correct; recoverable amounts are only
 * billed through ShippingGroup to avoid double counting. */
function freightAdjustedInput(input: MovementInput, freight: ExplicitFreight): MovementInput {
  return { ...input, shippingFee: freight.paid, shippingPayer: freight.paid > 0 ? "COMPANY" : "CHANNEL", shippingActual: undefined, shippingPaid: undefined, shippingRecoverable: undefined };
}

export async function upsertShippingGroup(tx: Prisma.TransactionClient, key: string, channelId: string, freight: ExplicitFreight, { allowUpdate }: { allowUpdate: boolean }) {
  const current = await tx.shippingGroup.findUnique({ where: { key }, include: { claim: true } });
  if (!current) return tx.shippingGroup.create({ data: { key, channelId, actualAmount: freight.actual, paidAmount: freight.paid, recoverableAmount: freight.recoverable } });
  if (current.channelId !== channelId) throw new Error("同一物流群組不可跨通路");
  const same = Number(current.actualAmount) === freight.actual && Number(current.paidAmount) === freight.paid && Number(current.recoverableAmount) === freight.recoverable;
  if (same) return current;
  if (!allowUpdate) throw new Error("同一物流群組的運費資料不一致");
  if (current.claim) throw new Error("這筆運費已列入請款單，請先作廢請款單再修改");
  return tx.shippingGroup.update({ where: { key }, data: { actualAmount: freight.actual, paidAmount: freight.paid, recoverableAmount: freight.recoverable } });
}

async function resolveMovementShipping(tx: Prisma.TransactionClient, input: MovementInput, options: ShippingOptions = {}) {
  const supportsShipping = SHIPPING_MOVEMENT_TYPES.has(input.type);
  if (!supportsShipping && hasExplicitShipping(input)) throw new Error("這個庫存事件不會產生收送貨物流，請清除物流欄位");
  if (!supportsShipping) return null;

  const defaults = input.channelId && !options.skipShippingDefaults
    ? (await tx.$queryRaw<ShippingDefaultsRow[]>(Prisma.sql`
        SELECT "defaultShippingMethod", "defaultShippingFee", "defaultShippingPayer"
        FROM "Channel"
        WHERE "id" = ${input.channelId}
        LIMIT 1
      `))[0]
    : undefined;

  const explicitFee = input.shippingFee === undefined || input.shippingFee === "" ? undefined : Number(input.shippingFee);
  const defaultFee = defaults?.defaultShippingFee == null ? undefined : Number(defaults.defaultShippingFee);
  const fee = explicitFee ?? defaultFee ?? 0;
  const method = input.shippingMethod?.trim() || defaults?.defaultShippingMethod?.trim() || null;
  const payer = input.shippingPayer
    ? input.shippingPayer
    : defaults?.defaultShippingPayer || (fee > 0 ? "COMPANY" : null);
  const hasShipping = Boolean(method || fee > 0 || payer);
  if (!hasShipping) return null;

  return {
    method,
    fee,
    payer,
    groupKey: input.shippingGroupKey?.trim() || randomUUID(),
  };
}

export async function syncShippingExpense(tx: Prisma.TransactionClient, input: MovementInput, actor: MovementActor, movement: { id: string; occurredAt: Date; channelId: string | null }, productName: string, channelName: string | null, shipping: NonNullable<Awaited<ReturnType<typeof resolveMovementShipping>>>) {
  if (shipping.fee <= 0 || !["COMPANY", "REIMBURSABLE"].includes(shipping.payer ?? "")) return null;
  const sourceRef = `MOVEMENT_SHIPPING:${shipping.groupKey}`;
  const existing = await tx.financeTransaction.findFirst({ where: { sourceRef }, select: { id: true } });
  if (existing) return existing.id;

  const categoryCode = input.type === "RECEIVE" || input.type === "PURCHASE_RETURN" ? "inbound_shipping" : "shipping";
  const category = await tx.financeCategory.findUnique({ where: { code: categoryCode }, select: { id: true } });
  if (!category) throw new Error(`找不到財務運費分類 ${categoryCode}`);

  const financeId = randomUUID();
  await tx.financeTransaction.create({ data: {
    id: financeId,
    occurredAt: movement.occurredAt,
    direction: "EXPENSE",
    amount: shipping.fee,
    categoryId: category.id,
    counterparty: shipping.method ?? "物流費",
    relatedParty: channelName,
    salesChannel: null,
    summary: `${channelName ? `${channelName} · ` : ""}${movementFinanceLabels[input.type]}運費`,
    channelId: movement.channelId,
    source: "OTHER",
    sourceRef,
    paymentStatus: "PAID",
    reconciliationStatus: "UNMATCHED",
    invoiceStatus: "MISSING",
    note: [
      `由庫存異動自動建立`,
      shipping.payer === "REIMBURSABLE" ? "公司代墊，後續列入通路請款" : null,
      `商品：${productName}`,
      input.referenceNo ? `單號：${input.referenceNo}` : null,
    ].filter(Boolean).join("；"),
    createdById: actor.userId,
  } });
  await tx.auditLog.create({ data: {
    userId: actor.userId,
    action: "MOVEMENT_SHIPPING_FINANCE_CREATED",
    entityType: "FinanceTransaction",
    entityId: financeId,
    metadata: { movementId: movement.id, shippingGroupKey: shipping.groupKey, shippingMethod: shipping.method, shippingFee: shipping.fee, shippingPayer: shipping.payer, channelId: movement.channelId },
    ipAddress: actor.ipAddress ?? null,
  }});
  return financeId;
}

/** Per type and channel quantity totals for one product. Inventory deltas are linear in quantity,
 * so these sums give the same balances as reading every historical movement, without loading them all. */
async function productMovementTotals(tx: Prisma.TransactionClient, productId: string) {
  return inventoryMovementTotals(tx, { productId });
}

export async function createInventoryMovementInTransaction(tx: Prisma.TransactionClient, input: MovementInput, actor: MovementActor, options: ShippingOptions = {}) {
  const requiresChannel = ["SHIP", "SALES_RETURN", "CONSIGN_OUT", "CONSIGN_RETURN", "CONSIGN_SOLD", "BUYOUT"].includes(input.type);
  if (requiresChannel && !input.channelId) throw new Error("此事件必須選擇通路");
  if (isSale(input.type) && (input.unitPrice === "" || input.unitPrice == null)) throw new Error("銷售事件請填入銷售單價，才能正確分析營收");

  const [product, channel, existing] = await Promise.all([
      tx.product.findUnique({ where: { id: input.productId } }),
      input.channelId ? tx.channel.findUnique({ where: { id: input.channelId } }) : null,
      productMovementTotals(tx, input.productId),
    ]);
    if (!product) throw new Error("找不到商品");
    if (input.channelId && !channel) throw new Error("找不到通路");
    if (["CONSIGN_OUT", "CONSIGN_RETURN", "CONSIGN_SOLD"].includes(input.type) && channel?.type !== "CONSIGNMENT") throw new Error("寄賣事件只能選擇寄賣通路");
    const configuredShippingPayer = input.shippingPayer || channel?.defaultShippingPayer;
    if (configuredShippingPayer === "REIMBURSABLE" && !channel) throw new Error("公司代墊運費必須指定後續請款通路");
    if (configuredShippingPayer === "REIMBURSABLE" && channel && !["CONSIGNMENT", "BUYOUT"].includes(channel.type)) throw new Error("公司代墊運費目前只適用寄賣與買斷通路");
    const total = sumInventory(existing);
    if (["SHIP", "PURCHASE_RETURN", "CONSIGN_OUT", "BUYOUT", "DEFECT"].includes(input.type) && total.warehouse < input.quantity) throw new Error(`倉庫庫存不足，目前只有 ${total.warehouse} 件`);
    if (input.type === "SALES_RETURN") {
      const soldAtChannel = existing.filter((m) => m.channelId === input.channelId).reduce((sum, m) => sum + deltas(m.type, m.quantity).sold, 0);
      if (soldAtChannel < input.quantity) throw new Error(`${channel?.name ?? "此通路"} 可退回的已售數量不足，目前只有 ${soldAtChannel} 件`);
    }
    if (["CONSIGN_RETURN", "CONSIGN_SOLD"].includes(input.type)) {
      const atChannel = existing.filter((m) => m.channelId === input.channelId).reduce((sum, m) => sum + deltas(m.type, m.quantity).consignment, 0);
      if (atChannel < input.quantity) throw new Error(`${channel?.name} 的寄賣庫存不足，目前只有 ${atChannel} 件`);
    }

    const freight = explicitFreightOf(input);
    let freightInput = input;
    if (freight) {
      if (!SHIPPING_MOVEMENT_TYPES.has(input.type)) throw new Error("這個庫存事件不會產生收送貨物流，請清除物流欄位");
      if (!channel) throw new Error("明細運費必須指定通路");
      if (freight.recoverable > 0 && !["CONSIGNMENT", "BUYOUT"].includes(channel.type)) throw new Error("向通路回收運費目前只適用寄賣與買斷通路");
      const groupKey = input.shippingGroupKey?.trim() || randomUUID();
      await upsertShippingGroup(tx, groupKey, channel.id, freight, { allowUpdate: false });
      freightInput = { ...freightAdjustedInput(input, freight), shippingGroupKey: groupKey };
    }
    const shipping = await resolveMovementShipping(tx, freightInput, options);
    const created = await tx.stockMovement.create({ data: {
      occurredAt: input.occurredAt ?? new Date(), type: input.type, productId: input.productId, channelId: input.channelId || null,
      quantity: input.quantity, unitPrice: input.unitPrice === "" ? null : input.unitPrice, referenceNo: input.referenceNo || null,
      note: input.note || null, createdById: actor.userId,
    } });

    if (shipping) {
      await tx.$executeRaw(Prisma.sql`
        UPDATE "StockMovement"
        SET
          "shippingMethod" = ${shipping.method},
          "shippingFee" = ${shipping.fee},
          "shippingPayer" = ${shipping.payer},
          "shippingGroupKey" = ${shipping.groupKey}
        WHERE "id" = ${created.id}
      `);
      await syncShippingExpense(tx, input, actor, created, product.name, channel?.name ?? null, shipping);
    }

    await enqueueGoogleSheetMovement(tx, created.id);
    await tx.auditLog.create({ data: { userId: actor.userId, action: "MOVEMENT_CREATED", entityType: "StockMovement", entityId: created.id,
      metadata: {
        type: created.type,
        quantity: created.quantity,
        productId: created.productId,
        source: actor.source ?? "WEB",
        connectionId: actor.connectionId,
        clientId: actor.clientId,
        shipping: shipping ? { method: shipping.method, fee: shipping.fee, payer: shipping.payer, groupKey: shipping.groupKey } : null,
      }, ipAddress: actor.ipAddress ?? null } });
    return created;
}

export async function createInventoryMovement(input: MovementInput, actor: MovementActor) {
  assertCanWrite(actor);
  const movement = await serializableTransaction((tx) => createInventoryMovementInTransaction(tx, input, actor));
  const product = await prisma.product.findUnique({ where: { id: movement.productId }, select: { sku: true } });
  if (product) void notifyMedusa([product.sku]);
  return movement;
}

/** A single serializable transaction makes multi-SKU shipment and its one
 * shared shipping expense all-or-nothing. A server-owned group key prevents
 * accidental reuse of a key from a different shipment. */
export async function createInventoryMovementsBatch(inputs: MovementInput[], actor: MovementActor) {
  assertCanWrite(actor);
  if (inputs.length < 1 || inputs.length > 100) throw new Error("批次庫存異動必須包含 1–100 件品項");
  const groupKey = randomUUID();
  const movements = await serializableTransaction(async (tx) => {
    const created = [];
    for (const [index, input] of inputs.entries()) {
      try {
        created.push(await createInventoryMovementInTransaction(tx, { ...input, shippingGroupKey: groupKey }, actor));
      } catch (error) {
        // Name the failing row for validation errors; database errors pass through so conflicts still retry.
        if (inputs.length > 1 && error instanceof Error && error.constructor === Error) {
          throw new Error(`第 ${index + 1} 筆：${error.message}`, { cause: error });
        }
        throw error;
      }
    }
    return created;
  });
  const products = await prisma.product.findMany({
    where: { id: { in: [...new Set(movements.map((movement) => movement.productId))] } },
    select: { sku: true },
  });
  void notifyMedusa(products.map((product) => product.sku));
  return { movements, shippingGroupKey: groupKey };
}

/** Read-only preview uses the same fallback rules as the browser's domain
 * service; the MCP confirmation payload includes this snapshot, so changing
 * channel defaults between preview and commit invalidates the old token. */
export async function previewMovementShipping(input: MovementInput) {
  const freight = explicitFreightOf(input);
  const shipping = await prisma.$transaction((tx) => resolveMovementShipping(tx, freight ? freightAdjustedInput(input, freight) : input));
  const expenseCandidate = Boolean(shipping && shipping.fee > 0 && ["COMPANY", "REIMBURSABLE"].includes(shipping.payer ?? ""));
  const existingExpense = expenseCandidate && input.shippingGroupKey
    ? await prisma.financeTransaction.findFirst({
        where: { sourceRef: `MOVEMENT_SHIPPING:${input.shippingGroupKey}` },
        select: { id: true },
      })
    : null;
  return {
    method: shipping?.method ?? null,
    fee: shipping?.fee ?? 0,
    payer: shipping?.payer ?? null,
    freight,
    willCreateExpense: expenseCandidate && !existingExpense,
    expenseAmount: expenseCandidate && !existingExpense ? shipping!.fee : 0,
    existingExpenseId: existingExpense?.id ?? null,
  };
}

export async function createConsignmentDirectFulfillment(input: ConsignmentDirectFulfillmentInput, actor: MovementActor) {
  assertCanWrite(actor);
  if (input.sourceChannelId === input.salesChannelId) throw new Error("寄賣來源與銷售通路不可相同");

  const result = await serializableTransaction(async (tx) => {
    const [product, sourceChannel, salesChannel, existing] = await Promise.all([
      tx.product.findUnique({ where: { id: input.productId } }),
      tx.channel.findUnique({ where: { id: input.sourceChannelId } }),
      tx.channel.findUnique({ where: { id: input.salesChannelId } }),
      productMovementTotals(tx, input.productId),
    ]);
    if (!product) throw new Error("找不到商品");
    if (!sourceChannel || sourceChannel.type !== "CONSIGNMENT") throw new Error("寄賣代發來源必須是寄賣通路");
    if (!salesChannel || salesChannel.type !== "DIRECT") throw new Error("寄賣代發銷售歸屬必須是直營通路");

    const atSource = existing.filter((m) => m.channelId === input.sourceChannelId).reduce((sum, m) => sum + deltas(m.type, m.quantity).consignment, 0);
    if (atSource < input.quantity) throw new Error(`${sourceChannel.name} 的寄賣庫存不足，目前只有 ${atSource} 件`);

    const occurredAt = input.occurredAt ?? new Date();
    const commonNote = ["寄賣代發", input.note].filter(Boolean).join("；");
    const returned = await tx.stockMovement.create({ data: {
      occurredAt, type: "CONSIGN_RETURN", productId: input.productId, channelId: input.sourceChannelId,
      quantity: input.quantity, unitPrice: null, referenceNo: input.referenceNo || null,
      note: commonNote, createdById: actor.userId,
    } });
    const shipped = await tx.stockMovement.create({ data: {
      occurredAt, type: "SHIP", productId: input.productId, channelId: input.salesChannelId,
      quantity: input.quantity, unitPrice: input.unitPrice, referenceNo: input.referenceNo || null,
      note: commonNote, createdById: actor.userId,
    } });
    await enqueueGoogleSheetMovement(tx, returned.id);
    await enqueueGoogleSheetMovement(tx, shipped.id);
    await tx.auditLog.create({ data: {
      userId: actor.userId, action: "CONSIGNMENT_DIRECT_FULFILLMENT_CREATED", entityType: "StockMovement", entityId: shipped.id,
      metadata: { returnedMovementId: returned.id, shippedMovementId: shipped.id, productId: input.productId, quantity: input.quantity, sourceChannelId: input.sourceChannelId, salesChannelId: input.salesChannelId, source: actor.source ?? "WEB", connectionId: actor.connectionId, clientId: actor.clientId },
      ipAddress: actor.ipAddress ?? null,
    } });
    return { returned, shipped };
  });
  const product = await prisma.product.findUnique({ where: { id: input.productId }, select: { sku: true } });
  if (product) void notifyMedusa([product.sku]);
  return result;
}

export async function reverseInventoryMovement(id: string, actor: MovementActor) {
  assertCanWrite(actor);
  const reversal = await serializableTransaction(async (tx) => {
    const original = await tx.stockMovement.findUnique({ where: { id }, include: { reversal: true, channel: true } });
    if (!original) throw new Error("找不到這筆異動");
    const shipmentLine = await tx.shipmentLine.findUnique({ where: { movementId: id } });
    if (shipmentLine) throw new Error("出貨單的庫存異動不可單獨沖銷，請先處理整張出貨單的修正流程");
    if (original.reversal || original.reversedAt || original.reversalOfId) throw new Error("這筆異動已沖銷或不可再次沖銷");

    const [billingLock, directLock] = await Promise.all([
      tx.billingStatementSource.findUnique({ where: { movementId: id }, select: { statementId: true } }),
      tx.directSettlementSource.findUnique({ where: { movementId: id }, select: { settlementId: true } }),
    ]);
    if (billingLock) throw new Error("這筆銷貨已納入請款結算，請先作廢結算後再修正庫存異動");
    if (directLock) throw new Error("這筆銷貨已納入直營撥款結算，請先作廢該結算後再修正庫存異動");

    const shippingRow = (await tx.$queryRaw<ShippingMovementRow[]>(Prisma.sql`
      SELECT "shippingGroupKey" FROM "StockMovement" WHERE "id" = ${id} LIMIT 1
    `))[0];
    const existing = await productMovementTotals(tx, original.productId);
    const current = sumInventory(existing); const reverseDelta = deltas(original.type, -original.quantity);
    if (current.warehouse + reverseDelta.warehouse < 0) throw new Error("沖銷後倉庫會出現負庫存，請先處理後續交易");
    if (current.sold + reverseDelta.sold < 0) throw new Error("沖銷後已售數量會出現負數，請先處理後續交易");
    if (reverseDelta.consignment < 0) {
      const atChannel = existing.filter((m) => m.channelId === original.channelId).reduce((sum, m) => sum + deltas(m.type, m.quantity).consignment, 0);
      if (atChannel + reverseDelta.consignment < 0) throw new Error("沖銷後通路會出現負庫存，請先處理後續交易");
    }
    const now = new Date();
    await tx.stockMovement.update({ where: { id }, data: { reversedAt: now } });
    const reversal = await tx.stockMovement.create({ data: { occurredAt: now, type: original.type, quantity: -original.quantity, unitPrice: original.unitPrice,
      referenceNo: original.referenceNo, note: `沖銷：${original.note ?? original.id}`, productId: original.productId, channelId: original.channelId,
      createdById: actor.userId, reversalOfId: original.id } });

    let shippingFinanceVoided = false;
    if (shippingRow?.shippingGroupKey) {
      const remaining = (await tx.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS "count"
        FROM "StockMovement"
        WHERE "shippingGroupKey" = ${shippingRow.shippingGroupKey}
          AND "reversalOfId" IS NULL
          AND "reversedAt" IS NULL
      `))[0];
      if (Number(remaining?.count ?? 0) === 0) {
        const result = await tx.financeTransaction.updateMany({
          where: { sourceRef: `MOVEMENT_SHIPPING:${shippingRow.shippingGroupKey}`, paymentStatus: { not: "VOID" } },
          data: { paymentStatus: "VOID" },
        });
        shippingFinanceVoided = result.count > 0;
      }
    }

    await enqueueGoogleSheetMovement(tx, reversal.id);
    await tx.auditLog.create({ data: { userId: actor.userId, action: "MOVEMENT_REVERSED", entityType: "StockMovement", entityId: original.id,
      metadata: { type: original.type, quantity: original.quantity, shippingFinanceVoided, source: actor.source ?? "WEB", connectionId: actor.connectionId, clientId: actor.clientId }, ipAddress: actor.ipAddress ?? null } });
    return reversal;
  });
  const product = await prisma.product.findUnique({ where: { id: reversal.productId }, select: { sku: true } });
  if (product) void notifyMedusa([product.sku]);
  return reversal;
}
