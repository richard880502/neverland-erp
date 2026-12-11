import { createHmac } from "node:crypto";

const NOTIFY_TIMEOUT_MS = 2_000;

export function createMedusaNotification(skus: string[], now = new Date()) {
  const uniqueSkus = [...new Set(skus.map((sku) => sku.trim()).filter(Boolean))].sort();
  return {
    timestamp: Math.floor(now.getTime() / 1_000),
    body: JSON.stringify({ skus: uniqueSkus }),
    skus: uniqueSkus,
  };
}

export function signMedusaNotification(timestamp: number, body: string, secret: string) {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/** Notify Medusa after the caller's transaction commits. Failure never rolls back ERP writes. */
export async function notifyMedusa(skus: string[]) {
  const url = process.env.MEDUSA_NOTIFY_URL?.trim();
  const secret = process.env.MEDUSA_NOTIFY_SECRET?.trim();
  const notification = createMedusaNotification(skus);
  if (!url || !secret || notification.skus.length === 0) return;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Neverland-Timestamp": String(notification.timestamp),
        "X-Neverland-Signature": signMedusaNotification(notification.timestamp, notification.body, secret),
      },
      body: notification.body,
      signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
    });
    if (!response.ok) console.error(`[medusa-notify] HTTP ${response.status}`);
  } catch (error) {
    console.error("[medusa-notify] 通知失敗", error);
  }
}
