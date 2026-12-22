import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, embeddedFont, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DASHBOARD = `${ROOT}/src/app/(dashboard)/dashboard`;
const HARNESS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
  import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
  import { initRuntimeI18n } from "${ROOT}/src/i18n/runtime.js";
  import { AppFrame } from "${ROOT}/src/ui/frame/AppFrame.tsx";
  import { MediaWorkbench } from "${DASHBOARD}/media-providers/workbench/MediaWorkbench.tsx";
  import { PipelinesWorkbench } from "${DASHBOARD}/request-pipelines/workbench/PipelinesWorkbench.tsx";
  import { ProvidersWorkbench } from "${DASHBOARD}/providers/workbench/ProvidersWorkbench.tsx";
  import { ProxyPoolsWorkbench } from "${DASHBOARD}/proxy-pools/workbench/ProxyPoolsWorkbench.tsx";
  import { QuotaWorkbench } from "${DASHBOARD}/quota/workbench/QuotaWorkbench.tsx";

  const never = () => new Promise(() => {});
  let cookie = "";
  Object.defineProperty(document, "cookie", { get: () => cookie });
  window.fetch = never;
  window.translatePage = (locale, literals) => {
    cookie = "locale=" + locale;
    window.fetch = async (url) =>
      url === "/i18n/literals/" + locale + ".json" ? Response.json(literals) : never();
    return initRuntimeI18n();
  };
  window.EventSource = class extends EventTarget { close() {} };
  const PAGES = {
    "/dashboard/providers": <ProvidersWorkbench />,
    "/dashboard/media-providers": <MediaWorkbench />,
    "/dashboard/request-pipelines": <PipelinesWorkbench />,
    "/dashboard/proxy-pools": <ProxyPoolsWorkbench />,
    "/dashboard/quota": <QuotaWorkbench accounts={[]} loading actions={{}} onRefreshAll={never} />,
  };
  window.showPage = (pathname) =>
    createRoot(document.getElementById("root")).render(
      <AppRouterContext.Provider value={{ push() {}, replace() {} }}>
        <PathnameContext.Provider value={pathname}>
          <SearchParamsContext.Provider value={new URLSearchParams()}>
            <AppFrame>{PAGES[pathname]}</AppFrame>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );
`;

const APP_FONTS = `
  ${embeddedFont("Embedded Inter", "inter/Inter-Regular.woff2")}
  ${embeddedFont("Embedded Literata", "literata/Literata-Regular.woff2")}
  :root {
    --type-body-medium-family: "Embedded Inter";
    --type-title-large-family: "Embedded Literata";
  }
  .material-symbols-outlined { width: 1em; overflow: hidden; }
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

const topBarTitle = () => page.getByRole("banner").locator("h1");

async function openPage(pathname, width) {
  page = await ui.openPage('<div id="root"></div>', {
    extraCss: APP_FONTS,
    contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  await page.evaluate((to) => window.showPage(to), pathname);
  await topBarTitle().waitFor();
  const fonts = await page.evaluate(async () => {
    const faces = ["Embedded Inter", "Embedded Literata"].map((family) =>
      document.fonts.load(`16px "${family}"`),
    );
    return (await Promise.all(faces)).flat().map((face) => face.status);
  });
  expect(fonts).toEqual(["loaded", "loaded"]);
}

const cutTexts = (locator) =>
  locator.evaluate((el) =>
    [...el.querySelectorAll(":not([aria-hidden])")]
      .filter((part) => !part.children.length && part.scrollWidth > part.clientWidth)
      .map((part) => part.textContent),
  );

describe("Workbench text on a phone in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    "/dashboard/providers",
    "/dashboard/media-providers",
    "/dashboard/request-pipelines",
    "/dashboard/quota",
  ])("shows the title and the Overview row whole in %s", async (pathname) => {
    await openPage(pathname, 375);
    expect(await cutTexts(topBarTitle())).toEqual([]);
    const overview = page.getByRole("button", { name: /^Overview/ });
    expect(await overview.isVisible()).toBe(true);
    expect(await cutTexts(overview)).toEqual([]);
  });

  it.each([
    [375, false],
    [640, true],
  ])("at %i, Quota's refresh button shows its label: %s", async (width, labelled) => {
    await openPage("/dashboard/quota", width);
    const refresh = page.getByRole("button", { name: "Refresh all", exact: true });
    const label = refresh.getByText("Refresh all", { exact: true });
    expect(await label.isVisible()).toBe(labelled);
    await refresh.click();
    expect(await refresh.getAttribute("aria-busy")).toBe("true");
    expect(await label.isVisible()).toBe(labelled);
    expect(await cutTexts(topBarTitle())).toEqual([]);
  });

  it.each([
    ["/dashboard/quota", "Refresh all", "全部刷新"],
    ["/dashboard/proxy-pools", "Deploy relay", "部署中继"],
    ["/dashboard/proxy-pools", "Batch import", "批量导入"],
  ])("in %s, %s is named in the reader's language", async (pathname, label, translated) => {
    await openPage(pathname, 375);
    const named = (name) => page.getByRole("button", { name, exact: true });
    expect(await named(label).count()).toBe(1);
    await page.evaluate((literals) => window.translatePage("zh-CN", literals), {
      [label]: translated,
    });
    expect(await named(translated).count()).toBe(1);
  });
});
