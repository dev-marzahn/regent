import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useRef } from "react";
  import { createRoot } from "react-dom/client";
  import { RequestDrawer } from "${ROOT}/src/app/(dashboard)/dashboard/usage/live/RequestDrawer.tsx";

  const item = {
    id: "demo",
    timestamp: "2026-01-01T12:00:00.000Z",
    model: "demo-model",
    provider: "demo",
    status: "ok",
    inTokens: 1200,
    outTokens: 300,
    cachedTokens: 0,
    credits: 0,
    cost: 0,
    logged: false,
  };

  function Demo() {
    const surfaceRef = useRef(null);
    return (
      <RequestDrawer
        item={item}
        surfaceRef={surfaceRef}
        findReturnTarget={() => null}
        onClose={() => {}}
        onStep={() => {}}
        position="2 of 9"
      />
    );
  }
  createRoot(document.getElementById("root")).render(<Demo />);
`;
const PHONE = { width: 375, height: 812 };
const TOUCH_TARGET = 48;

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

const deadSpots = (button) =>
  button.evaluate((el, target) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const justInside = target / 2 - 1;
    const offsets = [-justInside, 0, justInside];
    return offsets
      .flatMap((dx) => offsets.map((dy) => ({ dx, dy })))
      .filter(({ dx, dy }) => {
        const hit = document.elementFromPoint(left + width / 2 + dx, top + height / 2 + dy);
        return !el.contains(hit);
      });
  }, TOUCH_TARGET);

describe("Request details in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("lets each button react across its whole touch target on a phone", async () => {
    const page = await ui.openPage('<div id="root"></div>', {
      contextOptions: { viewport: PHONE, reducedMotion: "reduce" },
      extraCss: ICON_FOOTPRINT_CSS,
    });
    await page.addScriptTag({ content: harness });
    const button = (name) => page.getByRole("button", { name, exact: true });
    expect({
      previous: await deadSpots(button("Previous")),
      next: await deadSpots(button("Next")),
      close: await deadSpots(button("Close")),
    }).toEqual({ previous: [], next: [], close: [] });
  });
});
