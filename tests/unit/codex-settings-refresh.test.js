import { describe, expect, it } from "vite-plus/test";
import { sourceOf } from "./helpers/sourceFiles.js";

describe("Codex settings refresh", () => {
  it("bypasses cached status after applying a selected endpoint", () => {
    const routeSource = sourceOf(
      import.meta.glob("../../src/app/api/cli-tools/codex-settings/route.js", { query: "?raw" }),
    );
    const panelSource = sourceOf(
      import.meta.glob("../../src/app/*/dashboard/cli-tools/connect/ConnectPanel.tsx", {
        query: "?raw",
      }),
    );

    // Route Handlers already run on the server; a Server Action directive would reject this export.
    expect(routeSource).not.toContain('"use server";');
    expect(routeSource).toContain('export const dynamic = "force-dynamic";');
    // The shared panel re-reads the settings uncached after every write.
    expect(panelSource).toContain('fetch(settingsUrl(toolId, scope), { cache: "no-store" })');
  });
});
