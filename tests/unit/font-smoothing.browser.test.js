import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

function readBodyClassName() {
  const layout = fs.readFileSync(path.join(ROOT, "src/app/layout.js"), "utf8");
  const bodyTag = layout.match(/<body\b[^>]*>/);
  expect(bodyTag).not.toBeNull();
  return bodyTag[0].match(/\bclassName="([^"]*)"/)?.[1] ?? "";
}

describe("font smoothing in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  let ui;

  beforeAll(async () => {
    ui = await launchUiBrowser();
  });

  afterAll(async () => {
    await ui?.close();
  });

  it("leaves body with browser default font smoothing", async () => {
    const page = await ui.openPage("Regent", { bodyClass: readBodyClassName() });
    try {
      const smoothing = await page.evaluate(() =>
        getComputedStyle(document.body).getPropertyValue("-webkit-font-smoothing").trim(),
      );
      expect(smoothing).toBe("auto");
    } finally {
      await page.context().close();
    }
  });
});
