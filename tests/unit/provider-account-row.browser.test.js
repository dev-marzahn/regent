import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { runPageChecks } from "../../scripts/ui-smoke/page-checks.mjs";
import { bundleHarness, ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const DASHBOARD = path.resolve(import.meta.dirname, "../../src/app/(dashboard)/dashboard");
const HARNESS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
  import { ProviderDetail } from "${DASHBOARD}/providers/workbench/ProviderDetail.tsx";

  const connections = [
    { id: "first", provider: "claude", authType: "oauth", name: "First account", priority: 1, isActive: true },
    { id: "second", provider: "claude", authType: "oauth", name: "Second account", priority: 2, isActive: true },
  ];
  const replies = {
    "/api/providers": { connections },
    "/api/proxy-pools?isActive=true": { proxyPools: [{ id: "demo", name: "Demo pool" }] },
  };
  window.fetch = async (url) => Response.json(replies[url] ?? {});
  const claude = {
    id: "claude",
    name: "Claude Code",
    kind: "oauth",
    iconSrc: null,
    noAuth: false,
    authTypes: ["oauth"],
    connections,
    stats: { total: 2, connected: 2, error: 0, allDisabled: false },
    status: "ok",
  };
  createRoot(document.getElementById("root")).render(
    <AppRouterContext.Provider value={{ push() {}, replace() {} }}>
      <ProviderDetail p={claude} testing={null} liveVersion={0} />
    </AppRouterContext.Provider>,
  );
`;
const ACTIONS = ["Move up", "Move down", "Proxy", /^Auto-/, "Edit account", "Delete account"];

let ui;
let harness;

beforeAll(async () => {
  harness = bundleHarness(HARNESS);
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

describe("A provider's account row in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([360, 375])("keeps the tap areas of all six actions apart at %i", async (width) => {
    const page = await ui.openPage('<div id="root"></div>', {
      extraCss: ICON_FOOTPRINT_CSS,
      contextOptions: {
        viewport: { width, height: 800 },
        hasTouch: true,
        reducedMotion: "reduce",
      },
    });
    await page.addScriptTag({ content: harness });
    for (const name of ACTIONS) {
      await page.getByRole("button", { name, exact: true }).first().waitFor();
    }
    expect(await page.evaluate(() => innerWidth)).toBe(width);
    expect(await page.getByRole("button", { name: "Move down" }).first().isEnabled()).toBe(true);
    const findings = await page.evaluate(runPageChecks, { minTap: 48 });
    expect(findings.filter(({ check }) => check === "tap-overlap")).toEqual([]);
    await page.context().close();
  });
});
