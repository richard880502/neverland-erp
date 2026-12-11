import assert from "node:assert/strict";
import test from "node:test";
import { createMedusaNotification, signMedusaNotification } from "@/lib/medusa-notify";

test("Medusa 通知會去重、排序並以 timestamp.body 簽章", () => {
  const notification = createMedusaNotification([" B ", "A", "B", ""], new Date("2026-12-11T00:00:00Z"));
  assert.deepEqual(notification.skus, ["A", "B"]);
  assert.equal(notification.body, '{"skus":["A","B"]}');
  assert.equal(notification.timestamp, 1796947200);
  assert.equal(
    signMedusaNotification(notification.timestamp, notification.body, "secret"),
    "c17620b1d32208e2db152197f86025c2ed959178debe0afdfcdf66344cb691a6",
  );
});
