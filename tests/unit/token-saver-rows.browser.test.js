import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

let ui;
let harness;

beforeAll(async () => {
  harness = bundleHarness(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { TokenSaver } from "${ROOT}/src/app/(dashboard)/dashboard/token-saver/TokenSaver.tsx";

    window.saved = [];
    window.fetch = async (_url, { method, body } = {}) => {
      if (method === "PATCH") window.saved.push(JSON.parse(body));
      return { ok: true, json: async () => ({ rtkEnabled: false }) };
    };
    createRoot(document.getElementById("root")).render(<TokenSaver />);
  `);
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

describe("Token Saver's rows in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([375, 1440])("toggles from the hint right under a source link at %i", async (width) => {
    const page = await ui.openPage('<div id="root" style="padding: 16px"></div>', {
      contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" },
    });
    await page.addScriptTag({ content: harness });
    const link = await page.getByRole("link", { name: "RTK" }).boundingBox();
    const hint = await page.getByText("Trims long command output").boundingBox();
    await page.mouse.click(link.x + link.width / 2, hint.y + 2);
    expect(await page.evaluate(() => window.saved)).toEqual([{ rtkEnabled: true }]);
    await page.context().close();
  });
});
