export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { initConsoleLogCapture } = await import("@/lib/consoleLogBuffer");
    initConsoleLogCapture();

    const { installRefusalBeforeBody } = await import("@/lib/auth/refusalBeforeBody.js");
    installRefusalBeforeBody();

    // Server-only: lets capabilities.js read the synced catalog without pulling
    // node:fs into the dashboard's browser bundle.
    const { installCatalogSource } = await import("open-sse/providers/catalogOverride.js");
    await installCatalogSource();

    const { installCustomCapsSource } = await import("open-sse/providers/customCapsOverride.js");
    await installCustomCapsSource();

    const { isDemoMode } = await import("@/lib/demo/mode.js");
    if (isDemoMode()) {
      const { ensureDemoDatabase } = await import("@/lib/demo/seed.js");
      await ensureDemoDatabase();
      return;
    }

    const { startModelCatalogSync } = await import("@/lib/modelCatalog/sync.js");
    startModelCatalogSync();
  }
}
