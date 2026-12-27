import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { Button } from "${ROOT}/src/ui/Button.tsx";
  import { ResultNote } from "${ROOT}/src/ui/SettingRow.tsx";

  const below = <p id="below">Below</p>;
  const PLACES = {
    column: (note) => <><div className="flex flex-col gap-2"><Button>Test</Button>{note}</div>{below}</>,
    stack: (note) => <div className="space-y-8"><Button>Test</Button>{note}{below}</div>,
    row: (note) => (
      <>
        <div className="flex flex-wrap items-center gap-x-2 *:my-1"><Button>Test</Button>{note}</div>
        {below}
      </>
    ),
    floating: (note) => <><div className="relative flex"><Button>Test</Button>{note}</div>{below}</>,
  };
  function Page({ place }) {
    const [text, setText] = useState(null);
    window.showResult = (next) => flushSync(() => setText(next));
    const className = place === "floating" ? "absolute top-full" : undefined;
    const result = text && { tone: "danger", text };
    return PLACES[place](<ResultNote className={className} result={result} />);
  }
  window.showPage = (place) =>
    createRoot(document.getElementById("root")).render(<Page place={place} />);
`;
const LONG = "The provider didn't answer in time, so nothing was saved. Check the address.";
const FRAME_MS = 16;
const FRAMES = 60;

let ui;
let harness;
let page;

beforeAll(async () => {
  const launching = launchUiBrowser({ utilities: "*:my-1 space-y-8 top-full" });
  harness = bundleHarness(HARNESS);
  ui = await launching;
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await ui?.close();
});

async function openPlace(place, reducedMotion = "no-preference") {
  page = await ui.openPage('<div id="root"></div>', {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: { viewport: { width: 375, height: 800 }, reducedMotion },
  });
  await page.addScriptTag({ content: harness });
  await page.evaluate((name) => window.showPage(name), place);
  await page.locator("#below").waitFor();
}

const topBelow = () => page.locator("#below").evaluate((el) => el.getBoundingClientRect().top);
const topsWhile = (text) =>
  page.evaluate(
    ([next, frames, ms]) => {
      const below = document.getElementById("below");
      const top = () => below.getBoundingClientRect().top;
      const before = top();
      window.showResult(next);
      const motions = document.getAnimations();
      motions.forEach((motion) => motion.pause());
      const tops = Array.from({ length: frames }, (_, frame) => {
        for (const motion of motions) motion.currentTime = frame * ms;
        return top();
      });
      motions.forEach((motion) => motion.finish());
      return [before, ...tops, top()];
    },
    [text, FRAMES, FRAME_MS],
  );
const biggestStep = (tops) =>
  Math.max(...tops.slice(1).map((top, frame) => Math.abs(top - tops[frame])));

describe("a note's space in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(["column", "stack", "row"])(
    "opens and closes without a jump, its gap included, in a %s",
    async (place) => {
      await openPlace(place);
      const closed = await topBelow();
      const opening = await topsWhile(LONG);
      const closing = await topsWhile(null);
      const space = opening.at(-1) - closed;
      expect(space).toBeGreaterThan(50);
      expect(closing.at(-1)).toBe(closed);
      expect(biggestStep(opening)).toBeLessThan(space / 4);
      expect(biggestStep(closing)).toBeLessThan(space / 4);
    },
  );

  it("moves nothing when the note floats", async () => {
    await openPlace("floating");
    const tops = [...(await topsWhile("Couldn't copy")), ...(await topsWhile(null))];
    expect(new Set(tops).size).toBe(1);
  });

  it("changes the space at once under reduced motion", async () => {
    await openPlace("column", "reduce");
    const closed = await topBelow();
    const [, firstFrame, ...rest] = await topsWhile(LONG);
    expect(firstFrame).toBeGreaterThan(closed);
    expect(new Set([firstFrame, ...rest]).size).toBe(1);
    expect((await topsWhile(null))[1]).toBe(closed);
  });
});
