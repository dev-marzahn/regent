import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { findTapFaults } from "./helpers/tapFaults.js";
import { bundleHarness, ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const SRC = path.resolve(import.meta.dirname, "../../src");
const HARNESS = `
  import React from "react";
  import { flushSync } from "react-dom";
  import { createRoot } from "react-dom/client";
  import { TtsExample } from "${SRC}/app/(dashboard)/dashboard/media-providers/workbench/examples/TtsExample.tsx";

  window.fetch = async () => new Response("{}", { status: 404 });
  window.showExample = (providerId) =>
    flushSync(() =>
      createRoot(document.getElementById("root")).render(<TtsExample providerId={providerId} />),
    );
`;

let ui;
let harness;

beforeAll(async () => {
  const launching = launchUiBrowser();
  harness = bundleHarness(HARNESS);
  ui = await launching;
});

afterAll(async () => {
  await ui?.close();
});

async function openExample(providerId) {
  const page = await ui.openPage('<div id="root"></div>', {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: { viewport: { width: 375, height: 800 }, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  await page.evaluate((id) => window.showExample(id), providerId);
  return page;
}

describe("the speech example on a phone in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("gives each voice a whole tap area that overlaps no other", async () => {
    const page = await openExample("xiaomi-mimo");
    const voices = page.locator("div:has(> button[aria-pressed])");
    await voices.evaluate((el) => (el.id = "voices"));
    expect(await voices.getByRole("button").count()).toBeGreaterThan(1);
    expect(await findTapFaults(page, "#voices")).toEqual([]);
    await page.context().close();
  });

  it("gives each language behind Browse a whole tap area", async () => {
    const page = await openExample("google-tts");
    await page.getByRole("button", { name: /Browse$/ }).click();
    await page
      .getByRole("button", { name: /French/ })
      .first()
      .waitFor();
    expect(await findTapFaults(page, "[role=dialog]")).toEqual([]);
    await page.context().close();
  });
});
