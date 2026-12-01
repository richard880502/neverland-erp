import { getGoogleSheetConnectionSetting, getGoogleSheetSyncConfig } from "@/lib/google-sheet-source";
import { processGoogleSheetMovementQueue } from "@/lib/google-sheet-movement-queue";
import { enqueueGoogleSheetProductBackfill } from "@/lib/google-sheet-product-queue";
import { processShipmentSheetQueue } from "@/lib/shipment-sheet-queue";

type StopScheduler = () => Promise<void>;
const globalScheduler = globalThis as unknown as { googleSheetSchedulerStop?: StopScheduler };

async function flushGoogleSheetQueues() {
  const backfilledProducts = await enqueueGoogleSheetProductBackfill();
  // The movement processor already runs the product queue first.
  const movementQueue = await processGoogleSheetMovementQueue();
  return { backfilledProducts, productQueue: movementQueue.productQueue, movementQueue };
}

export async function runGoogleSheetSyncIfDue() {
  const config = getGoogleSheetSyncConfig();
  const connection = await getGoogleSheetConnectionSetting();
  if (!connection.automaticSyncEnabled) return { ran: false, reason: "disabled" };
  if (!config.hasCredentials && process.env.NODE_ENV === "production") return { ran: false, reason: "credentials_missing" };

  // ERP is the product source of truth. The scheduler only flushes ERP outbound
  // queues; it never imports Sheet rows into product master data.
  const result = await flushGoogleSheetQueues();
  return { ran: true, reason: "erp_outbound", ...result };
}

/** Embedded timers do not keep Next.js alive; a dedicated worker owns
 * referenced timers and can drain outstanding work on shutdown.
 */
export function startGoogleSheetSyncScheduler({ keepAlive = false } = {}): StopScheduler {
  if (globalScheduler.googleSheetSchedulerStop) return globalScheduler.googleSheetSchedulerStop;
  let stopped = false;
  let syncing: Promise<void> | undefined;
  let rendering: Promise<void> | undefined;
  const check = () => {
    if (stopped || syncing) return;
    syncing = runGoogleSheetSyncIfDue()
      .then(() => undefined)
      .catch((error) => { console.error("[google-sheet-sync] scheduled run failed", error); })
      .finally(() => { syncing = undefined; });
  };
  const checkShipment = () => {
    if (stopped || rendering) return;
    rendering = processShipmentSheetQueue()
      .then(() => undefined)
      .catch((error) => { console.error("[shipment-sheet-queue] scheduler failed", error); })
      .finally(() => { rendering = undefined; });
  };
  const shipmentTimer = setInterval(checkShipment, 5000);
  const initial = setTimeout(check, 10_000);
  const timer = setInterval(check, 60_000);
  if (!keepAlive) {
    shipmentTimer.unref();
    initial.unref();
    timer.unref();
  }
  let draining: Promise<void> | undefined;
  const stop = () => {
    if (draining) return draining;
    stopped = true;
    clearInterval(shipmentTimer);
    clearTimeout(initial);
    clearInterval(timer);
    draining = Promise.allSettled([syncing, rendering]).then(() => {
      if (globalScheduler.googleSheetSchedulerStop === stop) delete globalScheduler.googleSheetSchedulerStop;
    });
    return draining;
  };
  globalScheduler.googleSheetSchedulerStop = stop;
  return stop;
}
