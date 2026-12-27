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
const request = (id, fields) => ({
  id,
  model: `${id}-model`,
  provider: "openai",
  providerName: "OpenAI",
  status: "ok",
  timestamp: "2026-01-01T12:00:00.000Z",
  traceId: id,
  ...fields,
});
const UNBROKEN_NAME = "a-provider-name-without-a-single-space-in-it";
const ANSWERS = {
  "/api/usage/stats": {},
  "/api/usage/breakdown": {},
  "/api/usage/request-details": {
    details: [request("short"), request("unbroken", { providerName: UNBROKEN_NAME })],
  },
  "/api/usage/request-details/short": {
    request: { model: "asked", regentHeaders: { "x-regent-demo": "sent" } },
    response: { thinking: "Three lines of sample thought" },
  },
  "/api/usage/traces/short": {
    requestedModel: "combo-model",
    combo: { models: ["first-step", "second-step"] },
    truncatedAttempts: 2,
    attempts: [
      {
        index: 0,
        providerName: "Demo provider",
        upstreamModel: "upstream-model",
        requestedModel: "step-model",
        connectionLabel: "demo account",
        sourceFormat: "claude",
        targetFormat: "openai",
        stream: true,
        status: "error",
        statusCode: 429,
        reason: "rate_limit",
        error: "Too many requests",
        fallback: "model",
        ttftMs: 120,
        latencyMs: 412,
      },
      { index: 1, providerName: "Next provider", status: "error", skipped: true },
    ],
    outcome: { status: "error" },
  },
};
const LIST_HARNESS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { FrameSlotsProvider } from "${ROOT}/src/ui/frame/slots.tsx";
  import { LiveTraffic } from "${ROOT}/src/app/(dashboard)/dashboard/usage/live/LiveTraffic.tsx";

  const answers = ${JSON.stringify(ANSWERS)};
  window.fetch = async (url) => {
    const answer = answers[url.split("?")[0]];
    return answer ? Response.json(answer) : Response.json({ error: "Not found" }, { status: 404 });
  };
  window.EventSource = class { close() {} };
  createRoot(document.getElementById("root")).render(
    <FrameSlotsProvider><LiveTraffic /></FrameSlotsProvider>,
  );
`;
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1440, height: 900 };
const TOUCH_TARGET = 48;
const DESKTOP_FOOTER = ["j", "k", "step", "esc", "close", "Live feed paused while open"];

let ui;
let harness;
let listHarness;

beforeAll(async () => {
  const launching = launchUiBrowser();
  harness = bundleHarness(HARNESS);
  listHarness = bundleHarness(LIST_HARNESS);
  ui = await launching;
});

async function openRequest(id, viewport) {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { viewport, reducedMotion: "reduce" },
    extraCss: ICON_FOOTPRINT_CSS,
  });
  await page.addScriptTag({ content: listHarness });
  await page.locator(`[data-req="${id}"]`).click();
  await page.getByRole("dialog").waitFor();
  return page;
}

const outlineOf = (row) =>
  row.evaluate((el) => {
    const { opacity, top, right, bottom, left, outlineWidth, outlineOffset } = getComputedStyle(
      el,
      "::before",
    );
    const reach = parseFloat(outlineWidth) + parseFloat(outlineOffset);
    return {
      shown: opacity === "1",
      insideTheRow: [top, right, bottom, left].every((inset) => parseFloat(inset) >= reach),
    };
  });

const wordsInOrder = (page) =>
  page.getByRole("dialog").evaluate((dialog) => {
    const walker = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT);
    const words = [];
    while (walker.nextNode()) {
      const text = walker.currentNode.data.trim();
      const element = walker.currentNode.parentElement;
      const isIcon = element.matches(".material-symbols-outlined");
      if (/\p{L}/u.test(text) && !isIcon)
        words.push({
          text,
          size: parseFloat(getComputedStyle(element).fontSize),
          visible: element.checkVisibility(),
        });
    }
    return words;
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

  it.each([DESKTOP, PHONE])(
    "outlines the row whole after Escape and not after the mouse at $width",
    async (viewport) => {
      const page = await openRequest("short", viewport);
      const row = page.locator('[data-req="short"]');
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect(await outlineOf(row)).toEqual({ shown: true, insideTheRow: true });

      await row.click();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect((await outlineOf(row)).shown).toBe(false);
    },
  );

  it("grows every text on a phone, except the title, stat figures and block titles", async () => {
    const [onDesktop, onPhone] = await Promise.all(
      [DESKTOP, PHONE].map(async (viewport) => {
        const page = await openRequest("short", viewport);
        await page.getByText("Three lines of sample thought", { exact: true }).waitFor();
        await page.getByText("Demo provider").waitFor();
        return wordsInOrder(page);
      }),
    );
    const texts = (words) => words.map(({ text }) => text);
    expect(texts(onDesktop)).toEqual([...texts(onPhone), ...DESKTOP_FOOTER]);
    const notGrown = onPhone.filter(
      ({ size, visible }, index) => visible && size <= onDesktop[index].size,
    );
    const pxpipeFigure = "off";
    expect(texts(notGrown)).toEqual([
      "Request details",
      pxpipeFigure,
      "Route",
      "Thinking",
      "Regent headers",
      "Client request",
      "Provider request",
      "Provider response",
      "Client response",
    ]);
  });

  it.each(["short", "unbroken"])(
    "keeps the %s provider name, status and time inside the request row on a phone",
    async (id) => {
      const page = await openRequest(id, PHONE);
      const row = page.getByRole("dialog").getByText("Completed").locator("xpath=..");
      expect(await row.innerText()).not.toContain("·");
      const overflow = await row.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBe(0);
    },
  );
});
