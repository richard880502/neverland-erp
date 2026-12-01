import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";
import { acquireOrExplain, isLockTimeoutError, lockShipment, SHIPMENT_BUSY_MESSAGE } from "../lib/services/shipment-lock";

test("lock timeouts are recognised in every shape Prisma reports them", () => {
  assert.equal(isLockTimeoutError({ code: "P2010", meta: { code: "55P03" } }), true);
  assert.equal(isLockTimeoutError({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "55P03" } } } }), true);
  assert.equal(isLockTimeoutError({ cause: { originalCode: "55P03" } }), true);
  assert.equal(isLockTimeoutError(new Error("canceling statement due to lock timeout")), true);
  assert.equal(isLockTimeoutError({ code: "P2010", meta: { code: "40001" } }), false);
  assert.equal(isLockTimeoutError(new Error("找不到出貨單")), false);
  assert.equal(isLockTimeoutError(null), false);
});

test("a lock that times out becomes a retry-later message; other errors pass through", async () => {
  await assert.rejects(acquireOrExplain(Promise.reject({ code: "P2010", meta: { code: "55P03" } }), "busy"), { message: "busy" });
  const other = new Error("connection lost");
  await assert.rejects(acquireOrExplain(Promise.reject(other), "busy"), (error) => error === other);
  await acquireOrExplain(Promise.resolve([]), "busy");
});

test("lockShipment bounds the wait before taking the advisory lock", async () => {
  const statements: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $queryRaw: async (query: Prisma.Sql) => {
      statements.push({ sql: query.sql, values: query.values });
      if (query.sql.includes("pg_advisory_xact_lock")) throw { code: "P2010", meta: { code: "55P03" } };
      return [];
    },
  } as unknown as Prisma.TransactionClient;

  await assert.rejects(lockShipment(tx, "ship_1", "5s"), { message: SHIPMENT_BUSY_MESSAGE });
  assert.equal(statements.length, 2);
  assert.match(statements[0].sql, /set_config\('lock_timeout', \?, true\)/);
  assert.deepEqual(statements[0].values, ["5s"]);
  assert.match(statements[1].sql, /pg_advisory_xact_lock/);
  assert.deepEqual(statements[1].values, ["shipment-sheet:ship_1"]);
});
