export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { sheetSyncMode } = await import("@/lib/runtime-config");
    if (sheetSyncMode() === "external") return;
    const { startGoogleSheetSyncScheduler } = await import("@/lib/google-sheet-sync-scheduler");
    startGoogleSheetSyncScheduler();
  }
}
