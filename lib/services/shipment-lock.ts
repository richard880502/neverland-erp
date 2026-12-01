import { Prisma } from "@prisma/client";

/** How long a shipment write waits for another request working on the same shipment. */
export const SHIPMENT_LOCK_TIMEOUT = "5s";
/** Sheet rendering can queue briefly behind another render of the same workbook. */
export const SHIPMENT_SHEET_LOCK_TIMEOUT = "15s";

export const SHIPMENT_BUSY_MESSAGE = "這張出貨單正在處理中（可能正在更新出貨表），請稍候幾秒再試";
export const SHIPMENT_WORKBOOK_BUSY_MESSAGE = "其他出貨表正在建立中，請稍候幾秒再試";

type AdapterCause = { originalCode?: unknown; originalMessage?: unknown };
type PostgresFailure = {
  code?: unknown;
  message?: unknown;
  meta?: { code?: unknown; driverAdapterError?: { cause?: AdapterCause } };
  cause?: AdapterCause;
};

/** SQLSTATE 55P03: the statement gave up waiting for a lock (lock_timeout). Prisma wraps it in several shapes. */
export function isLockTimeoutError(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  const failure = error as PostgresFailure;
  const cause = failure.cause ?? failure.meta?.driverAdapterError?.cause;
  return failure.code === "55P03"
    || failure.meta?.code === "55P03"
    || cause?.originalCode === "55P03"
    || (typeof failure.message === "string" && failure.message.includes("lock timeout"));
}

/**
 * Bounds every lock wait in the current transaction. Without it a blocked
 * `pg_advisory_xact_lock` waits forever, and Prisma's transaction timeout
 * cannot interrupt it because its ROLLBACK queues behind the blocked query.
 */
export async function setTransactionLockTimeout(tx: Prisma.TransactionClient, timeout: string) {
  await tx.$queryRaw(Prisma.sql`SELECT set_config('lock_timeout', ${timeout}, true)`);
}

/** Runs a lock statement, turning a lock timeout into a message the user can act on. */
export async function acquireOrExplain(lock: Promise<unknown>, busyMessage: string) {
  try {
    await lock;
  } catch (error) {
    if (isLockTimeoutError(error)) throw new Error(busyMessage);
    throw error;
  }
}

/** Serializes writes to one shipment, including its Google Sheet tab. */
export async function lockShipment(tx: Prisma.TransactionClient, id: string, timeout = SHIPMENT_LOCK_TIMEOUT) {
  await setTransactionLockTimeout(tx, timeout);
  await acquireOrExplain(
    tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`shipment-sheet:${id}`}))::text`),
    SHIPMENT_BUSY_MESSAGE,
  );
}
