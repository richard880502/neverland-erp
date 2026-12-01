// Set the role before loading Prisma or any modules that import it.
process.env.ERP_PROCESS_ROLE = "worker";

async function main() {
  const { databasePoolConfig } = await import("../lib/runtime-config");
  const { prisma } = await import("../lib/prisma");
  const { startGoogleSheetSyncScheduler } = await import("../lib/google-sheet-sync-scheduler");

  if (process.argv.includes("--check")) {
    // Verify production dependencies and alias resolution without touching a DB.
    await prisma.$disconnect();
    console.info("[sheet-worker] startup check passed");
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the sheet worker");
  const stop = startGoogleSheetSyncScheduler({ keepAlive: true });
  console.info("[sheet-worker] started", { poolMax: databasePoolConfig().max });
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.info("[sheet-worker] draining");
    try {
      await stop();
      await prisma.$disconnect();
      console.info("[sheet-worker] stopped");
    } catch (error) {
      console.error("[sheet-worker] shutdown failed", error);
      process.exitCode = 1;
    }
  };
  process.once("SIGTERM", () => { void shutdown(); });
  process.once("SIGINT", () => { void shutdown(); });
}

main().catch((error) => {
  console.error("[sheet-worker] startup failed", error);
  process.exitCode = 1;
});
