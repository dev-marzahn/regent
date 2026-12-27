import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { findTapFaults, pressableSize } from "./helpers/tapFaults.js";
import {
  bundleHarness,
  ICON_FOOTPRINT_CSS,
  launchUiBrowser,
  tokenOf,
} from "./helpers/uiBrowser.js";

const WORKBENCH = path.resolve(
  import.meta.dirname,
  "../../src/app/(dashboard)/dashboard/media-providers/workbench",
);
const HARNESS = `
  import React from "react";
  import { flushSync } from "react-dom";
  import { createRoot } from "react-dom/client";
  import { TtsExample } from "${WORKBENCH}/examples/TtsExample.tsx";
  import { KindConfig } from "${WORKBENCH}/KindConfig.tsx";

  window.fetch = async () => new Response("{}", { status: 404 });
  const show = (part) =>
    flushSync(() => createRoot(document.getElementById("root")).render(part));
  window.showExample = (providerId) => show(<TtsExample providerId={providerId} />);
  window.showConfig = (config) => show(<KindConfig title="Speech config" config={config} />);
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

async function openHarness(width) {
  const page = await ui.openPage('<div id="root"></div>', {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  return page;
}

async function openExample(providerId) {
  const page = await openHarness(375);
  await page.evaluate((id) => window.showExample(id), providerId);
  return page;
}

describe("a provider's speech config in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    [375, "--target-touch"],
    [1440, "--target-dense"],
  ])(
    "takes a press all over the tap area of links in touching rows at %i",
    async (width, token) => {
      const page = await openHarness(width);
      await page.evaluate(() =>
        window.showConfig({
          baseUrl: "https://api.example.com/v1/audio/speech",
          pricingUrl: "https://example.com/pricing",
        }),
      );
      const target = await tokenOf(page, token);
      for (const name of [/audio\/speech/, "View pricing"]) {
        const pressable = await pressableSize(page.getByRole("link", { name }));
        expect(pressable.width).toBeGreaterThanOrEqual(target);
        expect(pressable.height).toBeGreaterThanOrEqual(target);
      }
      await page.context().close();
    },
  );
});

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
