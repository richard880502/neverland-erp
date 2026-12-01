type Env = Record<string, string | undefined>;

export function sheetSyncMode(env: Env = process.env): "embedded" | "external" {
  const mode = env.ERP_SHEET_SYNC_MODE ?? "embedded";
  if (mode !== "embedded" && mode !== "external") {
    throw new Error("ERP_SHEET_SYNC_MODE must be embedded or external");
  }
  return mode;
}

export function databasePoolConfig(env: Env = process.env) {
  const worker = env.ERP_PROCESS_ROLE === "worker";
  const raw = env.ERP_DB_POOL_MAX ?? (worker ? "3" : "10");
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 100) {
    throw new Error("ERP_DB_POOL_MAX must be an integer between 1 and 100");
  }
  return {
    max: Number(raw),
    application_name: worker ? "neverland-erp-worker" : "neverland-erp-web",
    connectionTimeoutMillis: 15_000,
  };
}
