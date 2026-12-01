// Turns a failed background render into a message the shipment page can show.
// Kept free of Prisma imports so it can be unit tested without a database.

export const SHEET_RENDER_FAILED = "Google 出貨表更新未完成；請確認試算表後再試。";
export const SHEET_RENDER_EXPIRED = "出貨表處理程序中斷或逾時；請確認試算表後重新產生。";
/** A queued render that no worker has picked up for this long is reported as stuck. */
export const SHEET_JOB_STALE_MS = 2 * 60_000;

const MAX_MESSAGE_LENGTH = 300;
const CJK = /[㐀-鿿]/;

function googleStatus(error: Record<string, unknown>) {
  const status = error.status ?? (error.response as { status?: unknown } | undefined)?.status;
  if (typeof status === "number") return status;
  return typeof error.code === "number" ? error.code : null;
}

export function describeRenderFailure(error: unknown): string {
  if (typeof error !== "object" || error === null) return SHEET_RENDER_FAILED;
  const failure = error as Record<string, unknown> & { message?: unknown; name?: unknown; code?: unknown };
  const message = typeof failure.message === "string" ? failure.message.trim() : "";
  // Our own validation errors are already written for the user.
  if (error.constructor === Error && CJK.test(message)) return message.slice(0, MAX_MESSAGE_LENGTH);

  const status = googleStatus(failure);
  if (status === 401 || status === 403) return "Google 試算表拒絕存取；請確認服務帳號仍是這份試算表的編輯者。";
  if (status === 404) return "找不到 Google 試算表或出貨頁籤；請確認試算表公版設定或頁籤是否被刪除。";
  if (status === 429) return "Google 試算表請求過於頻繁；請稍後再按一次。";
  if (typeof status === "number" && status >= 500) return "Google 試算表服務暫時無法使用；請稍後再試。";
  if (failure.name === "TimeoutError" || failure.code === "ETIMEDOUT" || failure.code === "ECONNABORTED" || /timeout/i.test(message)) {
    return "Google 試算表回應逾時；請確認試算表內容後再試，避免重複建立頁籤。";
  }
  if (failure.code === "ENOTFOUND" || failure.code === "ECONNRESET" || failure.code === "ECONNREFUSED") {
    return "無法連線到 Google 試算表；請稍後再試。";
  }
  return SHEET_RENDER_FAILED;
}

/** True when a queued job has waited longer than a worker normally takes to claim it. */
export function isStaleSheetJob(job: { status: string; requestedAt: string | Date | null } | null | undefined, now: number) {
  if (!job || job.status !== "PENDING" || !job.requestedAt) return false;
  return now - new Date(job.requestedAt).getTime() > SHEET_JOB_STALE_MS;
}
