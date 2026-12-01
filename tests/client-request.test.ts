import assert from "node:assert/strict";
import test from "node:test";
import { REQUEST_NETWORK_MESSAGE, REQUEST_TIMEOUT_MESSAGE, requestJson } from "../lib/client-request";

function withFetch(fake: typeof fetch, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  return run().finally(() => { globalThis.fetch = original; });
}

test("successful JSON responses are returned as data, with a JSON content type when there is a body", () => withFetch(async (_url, init) => {
  assert.equal((init?.headers as Record<string, string>)["content-type"], "application/json");
  return new Response(JSON.stringify({ created: 2 }), { status: 201 });
}, async () => {
  assert.deepEqual(await requestJson("/x", { method: "POST", body: "{}" }), { ok: true, data: { created: 2 } });
}));

test("server errors use the API message, or the status when the body is not JSON", () => withFetch(async (url) => (
  url === "/json"
    ? new Response(JSON.stringify({ error: "倉庫庫存不足" }), { status: 409 })
    : new Response("<html>Bad Gateway</html>", { status: 502 })
), async () => {
  assert.deepEqual(await requestJson("/json"), { ok: false, error: "倉庫庫存不足", timedOut: false });
  assert.deepEqual(await requestJson("/html", {}, { fallbackError: "沖銷失敗" }), { ok: false, error: "沖銷失敗（伺服器回應 502）", timedOut: false });
}));

test("a request that never answers is aborted instead of hanging", () => withFetch((_url, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
}), async () => {
  assert.deepEqual(await requestJson("/slow", {}, { timeoutMs: 20 }), { ok: false, error: REQUEST_TIMEOUT_MESSAGE, timedOut: true });
}));

test("network failures become a message", () => withFetch(async () => { throw new TypeError("Failed to fetch"); }, async () => {
  assert.deepEqual(await requestJson("/down"), { ok: false, error: REQUEST_NETWORK_MESSAGE, timedOut: false });
}));
