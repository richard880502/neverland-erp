import assert from "node:assert/strict";
import test from "node:test";
import { databasePoolConfig, sheetSyncMode } from "../lib/runtime-config";

test("embedded scheduling remains the default; external is explicit", () => {
  assert.equal(sheetSyncMode({}), "embedded");
  assert.equal(sheetSyncMode({ ERP_SHEET_SYNC_MODE: "external" }), "external");
  assert.throws(() => sheetSyncMode({ ERP_SHEET_SYNC_MODE: "typo" }), /ERP_SHEET_SYNC_MODE/);
});

test("web and worker have bounded independent pool defaults and identifiable connections", () => {
  assert.deepEqual(databasePoolConfig({}), { max: 10, application_name: "neverland-erp-web", connectionTimeoutMillis: 15000 });
  assert.deepEqual(databasePoolConfig({ ERP_PROCESS_ROLE: "worker" }), { max: 3, application_name: "neverland-erp-worker", connectionTimeoutMillis: 15000 });
  assert.equal(databasePoolConfig({ ERP_DB_POOL_MAX: "7" }).max, 7);
  for (const value of ["0", "-1", "1.5", "101", "invalid", ""]) {
    assert.throws(() => databasePoolConfig({ ERP_DB_POOL_MAX: value }), /ERP_DB_POOL_MAX/);
  }
});
