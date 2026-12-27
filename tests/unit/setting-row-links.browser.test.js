import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  bundleHarness,
  ICON_FOOTPRINT_CSS,
  launchUiBrowser,
  tokenOf,
} from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DASHBOARD = `${ROOT}/src/app/(dashboard)/dashboard`;

let ui;
let harness;

beforeAll(async () => {
  harness = bundleHarness(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { CoworkPlugins } from "${DASHBOARD}/cli-tools/connect/extras.tsx";
    import { TokenSaver } from "${DASHBOARD}/token-saver/TokenSaver.tsx";
    import { LOCAL_STDIO_PLUGINS } from "${ROOT}/src/shared/constants/coworkPlugins.js";

    window.fetch = async () => Response.json({ cavemanEnabled: true });
    createRoot(document.getElementById("root")).render(
      <>
        <TokenSaver />
        <CoworkPlugins status={{ localStdioPlugins: LOCAL_STDIO_PLUGINS }} extra={{}} setExtra={() => {}} />
      </>,
    );
  `);
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

const overlaps = (a, b) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 &&
  Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;

describe("a switch row's link in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    ["RTK", "Shrink tool output"],
    ["Caveman", "Terse answers"],
    ["Install the Chrome extension", "Browser MCP"],
  ])("gives %s a whole tap area clear of its switch and any tabs", async (linkName, title) => {
    const page = await ui.openPage('<div id="root" style="padding: 16px"></div>', {
      extraCss: ICON_FOOTPRINT_CSS,
      contextOptions: { viewport: { width: 375, height: 800 }, reducedMotion: "reduce" },
    });
    await page.addScriptTag({ content: harness });
    const link = await page.getByRole("link", { name: linkName }).boundingBox();
    const toggle = await page.getByRole("switch", { name: title }).boundingBox();
    const tabAreas = page.locator("[role=radio] > [data-hit-area]");
    const tabs = await Promise.all((await tabAreas.all()).map((tab) => tab.boundingBox()));

    const target = await tokenOf(page, "--target-touch");
    expect(link.width).toBeGreaterThanOrEqual(target);
    expect(link.height).toBeGreaterThanOrEqual(target);
    expect(tabs.length).toBeGreaterThan(1);
    expect([toggle, ...tabs].filter((area) => overlaps(link, area))).toEqual([]);
    await page.context().close();
  });
});
