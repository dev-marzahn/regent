import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, finishMotions, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
  import { AppFrame } from "${ROOT}/src/ui/frame/AppFrame.tsx";

  Object.defineProperty(document, "cookie", { value: "" });
  window.fetch = async () => Response.json({});
  function App() {
    const [pathname, setPathname] = useState("/dashboard/combos");
    window.go = setPathname;
    return (
      <PathnameContext.Provider value={pathname}>
        <AppFrame><div style={{ flex: 1 }}><p style={{ height: 3000 }}>{pathname}</p></div></AppFrame>
      </PathnameContext.Provider>
    );
  }
  createRoot(document.getElementById("root")).render(<App />);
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

const readFrame = () => {
  const boxOf = (el) => el.getBoundingClientRect().toJSON();
  const header = document.querySelector("header");
  const { width, bottom } = boxOf(header);
  const covered = document.elementFromPoint(width / 2, bottom - 2).closest("header") !== header;
  const screen = document.documentElement;
  return {
    pageTop: boxOf(document.querySelector("main")).top,
    still: {
      header: boxOf(header),
      rail: boxOf(document.querySelector("nav")),
      covered,
      overflow: [screen.scrollWidth - innerWidth, screen.scrollHeight - innerHeight],
    },
  };
};

describe("A page change in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([375, 1440])("moves only the page and overflows nothing at %i", async (width) => {
    const page = await ui.openPage('<div id="root"></div>', {
      contextOptions: { viewport: { width, height: 900 }, reducedMotion: "no-preference" },
    });
    await page.addScriptTag({ content: harness });
    await page.locator("h1").waitFor();
    const rest = await page.evaluate(readFrame);
    expect(rest.still).toMatchObject({ covered: false, overflow: [0, 0] });

    const frameAsPageEnters = async (pathname) => {
      await page.evaluate((to) => window.go(to), pathname);
      await page.getByText(pathname).waitFor();
      await page.evaluate(() =>
        document.getAnimations().forEach((motion) => {
          motion.pause();
          motion.currentTime = 0;
        }),
      );
      const entering = await page.evaluate(readFrame);
      const lastElement = page.locator("p");
      await lastElement.evaluate((el) => el.scrollIntoView({ block: "end" }));
      await finishMotions(page);
      expect(await page.evaluate(readFrame)).toEqual(rest);
      return entering;
    };

    const later = await frameAsPageEnters("/dashboard/skills");
    expect(later.pageTop).toBeGreaterThan(rest.pageTop);
    expect(later.still).toEqual(rest.still);
    const earlier = await frameAsPageEnters("/dashboard/providers");
    expect(earlier.pageTop).toBeLessThan(rest.pageTop);
    expect(earlier.still).toEqual(rest.still);
    await page.context().close();
  });
});
