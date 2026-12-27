import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleFrameWithNextScrolling } from "./helpers/routedFrame.js";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

let ui;
let harness;

beforeAll(async () => {
  [ui, harness] = await Promise.all([launchUiBrowser(), bundleFrameWithNextScrolling()]);
});

afterAll(async () => {
  await ui?.close();
});

const scrollPage = (page, to) =>
  page.evaluate((top) => {
    document.querySelector("main").scrollTop = top;
  }, to);
const scrolledBy = (page) => page.evaluate(() => document.querySelector("main").scrollTop);

async function openUsage(width) {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { viewport: { width, height: 900 }, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  await page.getByText("/dashboard/usage").waitFor();
  return page;
}

async function go(page, pathname, how) {
  await page.evaluate(([to, options]) => window.go(to, options), [pathname, how]);
  await page.getByText(pathname).waitFor();
}

describe("Where a page opens in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    [375, 20],
    [375, 1200],
    [1440, 20],
    [1440, 1200],
  ])("opens a page at its top at %i from one scrolled by %i", async (width, scrolled) => {
    const page = await openUsage(width);
    await scrollPage(page, scrolled);
    await go(page, "/dashboard/pxpipe", { scrolls: true });
    expect(await scrolledBy(page)).toBe(0);
    await page.context().close();
  });

  it.each([375, 1440])("leaves Back and a link to a section alone at %i", async (width) => {
    const page = await openUsage(width);
    await scrollPage(page, 300);
    await go(page, "/dashboard/pxpipe");
    expect(await scrolledBy(page)).toBe(300);

    await go(page, "/dashboard/profile", { scrolls: true, section: "section" });
    const sectionTop = await page.evaluate(
      () =>
        document.querySelector("#section").getBoundingClientRect().top -
        document.querySelector("main").getBoundingClientRect().top,
    );
    expect(sectionTop).toBeCloseTo(0, 0);
    await page.context().close();
  });
});
