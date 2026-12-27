import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  bundleHarness,
  finishMotions,
  ICON_FOOTPRINT_CSS,
  launchUiBrowser,
} from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const NAMES = ["anthropic", "claude", "codex", "cohere", "copilot", "gemini", "groq"];
const HARNESS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { ListAddRow, ListGroup, ListRow } from "${ROOT}/src/ui/ListRow.tsx";
  import { NoMatches } from "${ROOT}/src/ui/Panel.tsx";
  import { WorkbenchList } from "${ROOT}/src/ui/Workbench.tsx";

  const NAMES = ${JSON.stringify(NAMES)};
  function List() {
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState(null);
    const shown = NAMES.filter((name) => name.includes(query));
    return (
      <WorkbenchList label="Providers" selected={selected} loading={false}
        header={<input value={query} onChange={(e) => setQuery(e.target.value)} />}>
        <ListGroup title="Live">
          {shown.map((name) => (
            <ListRow key={name} id={name} title={name} onClick={() => setSelected(name)} />
          ))}
        </ListGroup>
        {shown.length === 0 && <NoMatches query={query} />}
        {!query && <ListAddRow onClick={() => {}}>Add provider</ListAddRow>}
      </WorkbenchList>
    );
  }
  createRoot(document.getElementById("root")).render(<List />);
`;

let ui;
let harness;
let page;

beforeAll(async () => {
  const launching = launchUiBrowser();
  harness = bundleHarness(HARNESS);
  ui = await launching;
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await ui?.close();
});

async function openList(dir = "ltr") {
  page = await ui.openPage('<div id="root" class="flex h-dvh"></div>', {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: {
      viewport: { width: 1440, height: 900 },
      reducedMotion: "no-preference",
    },
  });
  await page.evaluate((to) => (document.documentElement.dir = to), dir);
  await page.addScriptTag({ content: harness });
  await page.locator("[data-id]").first().waitFor();
}

const search = (text) => page.locator("input").fill(text);
const holdMotions = () =>
  page.evaluate(() =>
    document.getAnimations().forEach((motion) => {
      motion.pause();
      motion.currentTime = 0;
    }),
  );
const boxesOf = (selector) =>
  page.locator(selector).evaluateAll((all) =>
    all.map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const [left, top, wide, high] = [x, y, width, height].map(Math.round);
      return { name: el.textContent, left, top, wide, high };
    }),
  );
const SLOW_SLIDE_MS = 60_000;
const slowSlides = () =>
  page.evaluate(
    (ms) =>
      document.documentElement.style.setProperty("--motion-spatial-default-duration", `${ms}ms`),
    SLOW_SLIDE_MS,
  );
async function cutLastRowOff() {
  const height = await page.locator(".ui-workbench-rows").evaluate((list) => {
    const [first, second] = list.querySelectorAll("[data-id]");
    const pitch = second.offsetTop - first.offsetTop;
    const rowsInView = list.querySelectorAll("[data-id]").length - 1;
    return innerHeight - list.clientHeight + rowsInView * pitch;
  });
  await page.setViewportSize({ width: 1440, height });
}
const slideTimeOf = (row) =>
  row.evaluate((el) => {
    const isSlide = (motion) => motion.effect.getKeyframes().some(({ translate }) => translate);
    return el.getAnimations().find(isSlide)?.currentTime;
  });
const leavingRows = ".ui-list-leaving > .ui-list-row";

describe("A changing workbench list in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(["ltr", "rtl"])("fades leaving rows where they stood, in %s", async (dir) => {
    await openList(dir);
    const stood = await boxesOf("[data-id]");
    await search("co");
    await holdMotions();
    expect(await boxesOf(leavingRows)).toEqual(stood.filter(({ name }) => !name.includes("co")));
    expect(await boxesOf("[data-id]")).toEqual(stood.filter(({ name }) => name.includes("co")));
  });

  it("keeps leaving parts from the pointer and focus", async () => {
    await openList();
    await search("zz");
    await holdMotions();
    const reached = await page.locator(".ui-list-leaving > button").evaluateAll((buttons) =>
      buttons.filter((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        button.focus();
        return (
          document.activeElement === button ||
          button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        );
      }),
    );
    expect(await page.locator(".ui-list-leaving > button").count()).toBe(NAMES.length + 1);
    expect(reached).toHaveLength(0);
  });

  it("scrolls to the new place of a row selected while it slides, which slides on", async () => {
    await openList();
    await cutLastRowOff();
    await search("g");
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await slowSlides();
    await search("");
    const row = page.locator('[data-id="groq"]');
    const before = await slideTimeOf(row);
    await row.dispatchEvent("click");
    const after = await slideTimeOf(row);
    expect(after).toBeGreaterThanOrEqual(before);
    expect(after).toBeLessThan(SLOW_SLIDE_MS / 2);

    await finishMotions(page);
    const place = () =>
      row.evaluate((el) => {
        const list = el.closest(".ui-workbench-rows");
        const [box, view] = [el, list].map((part) => part.getBoundingClientRect());
        return {
          scrolled: list.scrollTop > 0,
          inView: Math.round(box.top - view.top) >= 0 && Math.round(view.bottom - box.bottom) >= 0,
        };
      });
    await expect.poll(place).toEqual({ scrolled: true, inView: true });
  });

  it("ends fast typing with the last search's rows in place and nothing left over", async () => {
    await openList();
    await search("co");
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const settled = await boxesOf("[data-id]");
    for (const text of ["cod", "zz", "", "g", "co"]) await search(text);
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await expect.poll(() => page.locator(".ui-list-leaving > *").count()).toBe(0);
    expect(await boxesOf("[data-id]")).toEqual(settled);
  });
});
