/** Browser-side JSON requests that always settle, so a form's loading state can never stick. */

export const REQUEST_TIMEOUT_MS = 30_000;
export const REQUEST_TIMEOUT_MESSAGE = "伺服器太久沒有回應，請稍後重試；結果可能已儲存，請先重新整理確認。";
export const REQUEST_NETWORK_MESSAGE = "無法連線到伺服器，請確認網路後再試。";

export type JsonResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; timedOut: boolean };

/**
 * Sends a request and reads its JSON body without ever throwing:
 * - aborts after `timeoutMs`, since a request that never answers would otherwise hang forever;
 * - tolerates non-JSON bodies such as a proxy's 502/504 page;
 * - turns network failures into a message.
 */
export async function requestJson<T = Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
  { timeoutMs = REQUEST_TIMEOUT_MS, fallbackError = "操作失敗" }: { timeoutMs?: number; fallbackError?: string } = {},
): Promise<JsonResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = init.body === undefined ? init.headers : { "content-type": "application/json", ...init.headers };
    const response = await fetch(url, { ...init, headers, signal: controller.signal });
    const data = await response.json().catch(() => null) as (T & { error?: unknown }) | null;
    if (!response.ok) {
      const error = typeof data?.error === "string" && data.error ? data.error : `${fallbackError}（伺服器回應 ${response.status}）`;
      return { ok: false, error, timedOut: false };
    }
    return { ok: true, data: (data ?? {}) as T };
  } catch {
    if (controller.signal.aborted) return { ok: false, error: REQUEST_TIMEOUT_MESSAGE, timedOut: true };
    return { ok: false, error: REQUEST_NETWORK_MESSAGE, timedOut: false };
  } finally {
    clearTimeout(timer);
  }
}
