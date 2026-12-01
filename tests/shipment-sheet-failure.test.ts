import assert from "node:assert/strict";
import test from "node:test";
import { describeRenderFailure, isStaleSheetJob, SHEET_JOB_STALE_MS, SHEET_RENDER_FAILED } from "../lib/shipment-sheet-failure";

test("our own validation messages reach the shipment page unchanged", () => {
  assert.equal(describeRenderFailure(new Error("出貨頁籤識別資訊不符，已停止更新")), "出貨頁籤識別資訊不符，已停止更新");
  assert.equal(describeRenderFailure(new Error("請由管理員到「試算表公版」設定出貨單")), "請由管理員到「試算表公版」設定出貨單");
});

test("Google failures are explained by status and network code", () => {
  const google = (fields: Record<string, unknown>) => Object.assign(new (class GaxiosError extends Error {})("Request failed"), fields);
  assert.match(describeRenderFailure(google({ status: 403 })), /拒絕存取/);
  assert.match(describeRenderFailure(google({ response: { status: 404 } })), /找不到 Google 試算表/);
  assert.match(describeRenderFailure(google({ code: 429 })), /過於頻繁/);
  assert.match(describeRenderFailure(google({ status: 503 })), /暫時無法使用/);
  assert.match(describeRenderFailure(google({ code: "ETIMEDOUT" })), /逾時/);
  assert.match(describeRenderFailure(google({ code: "ECONNRESET" })), /無法連線/);
});

test("unknown and English internal errors fall back to the generic message", () => {
  assert.equal(describeRenderFailure(new Error("Cannot read properties of undefined")), SHEET_RENDER_FAILED);
  assert.equal(describeRenderFailure(new TypeError("壞掉")), SHEET_RENDER_FAILED);
  assert.equal(describeRenderFailure("boom"), SHEET_RENDER_FAILED);
  assert.equal(describeRenderFailure(null), SHEET_RENDER_FAILED);
});

test("only a queued job older than the threshold is stale", () => {
  const now = Date.parse("2026-12-02T00:10:00Z");
  const at = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(isStaleSheetJob({ status: "PENDING", requestedAt: at(SHEET_JOB_STALE_MS + 1) }, now), true);
  assert.equal(isStaleSheetJob({ status: "PENDING", requestedAt: at(SHEET_JOB_STALE_MS - 1) }, now), false);
  assert.equal(isStaleSheetJob({ status: "PROCESSING", requestedAt: at(SHEET_JOB_STALE_MS * 10) }, now), false);
  assert.equal(isStaleSheetJob({ status: "PENDING", requestedAt: null }, now), false);
  assert.equal(isStaleSheetJob(null, now), false);
});
