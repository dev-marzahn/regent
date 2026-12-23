import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  bundleHarness,
  embeddedFont,
  ICON_FOOTPRINT_CSS,
  launchUiBrowser,
} from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DASHBOARD = `${ROOT}/src/app/(dashboard)/dashboard`;
const HARNESS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
  import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
  import { initRuntimeI18n } from "${ROOT}/src/i18n/runtime.js";
  import { AppFrame } from "${ROOT}/src/ui/frame/AppFrame.tsx";
  import { CombosWorkbench } from "${DASHBOARD}/combos/workbench/CombosWorkbench.tsx";
  import { MediaWorkbench } from "${DASHBOARD}/media-providers/workbench/MediaWorkbench.tsx";
  import { PipelinesWorkbench } from "${DASHBOARD}/request-pipelines/workbench/PipelinesWorkbench.tsx";
  import { ProvidersWorkbench } from "${DASHBOARD}/providers/workbench/ProvidersWorkbench.tsx";
  import { ProxyPoolsWorkbench } from "${DASHBOARD}/proxy-pools/workbench/ProxyPoolsWorkbench.tsx";
  import { QuotaWorkbench } from "${DASHBOARD}/quota/workbench/QuotaWorkbench.tsx";

  const never = () => new Promise(() => {});
  let cookie = "";
  Object.defineProperty(document, "cookie", { get: () => cookie });
  const forget = (replies, id) => {
    for (const reply of Object.values(replies))
      for (const [name, value] of Object.entries(reply))
        if (Array.isArray(value)) reply[name] = value.filter((item) => item.id !== id);
  };
  window.replyWith = (replies) => {
    window.fetch = async (url, init) => {
      if (init?.method === "DELETE") {
        forget(replies, url.split("/").at(-1));
        return Response.json({});
      }
      return url in replies ? Response.json(replies[url]) : never();
    };
  };
  window.translatePage = (locale, literals) => {
    cookie = "locale=" + locale;
    window.fetch = async (url) =>
      url === "/i18n/literals/" + locale + ".json" ? Response.json(literals) : never();
    return initRuntimeI18n();
  };
  window.EventSource = class extends EventTarget { close() {} };
  const PAGES = {
    "/dashboard/combos": <CombosWorkbench />,
    "/dashboard/providers": <ProvidersWorkbench />,
    "/dashboard/media-providers": <MediaWorkbench />,
    "/dashboard/request-pipelines": <PipelinesWorkbench />,
    "/dashboard/proxy-pools": <ProxyPoolsWorkbench />,
    "/dashboard/quota": (
      <QuotaWorkbench
        accounts={[]}
        loading
        listFailed={false}
        listing
        onRetryList={never}
        actions={{}}
        onRefreshAll={never}
      />
    ),
  };
  window.showPage = (route) => {
    const [pathname, query] = route.split("?");
    createRoot(document.getElementById("root")).render(
      <AppRouterContext.Provider value={{ push() {}, replace() {} }}>
        <PathnameContext.Provider value={pathname}>
          <SearchParamsContext.Provider value={new URLSearchParams(query)}>
            <AppFrame>{PAGES[pathname]}</AppFrame>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );
  };
`;

const APP_FONTS = `
  ${embeddedFont("Embedded Inter", "inter/Inter-Regular.woff2")}
  ${embeddedFont("Embedded Literata", "literata/Literata-Regular.woff2")}
  :root {
    --type-body-medium-family: "Embedded Inter";
    --type-title-large-family: "Embedded Literata";
    --elizabeth-font-display: "Embedded Literata";
  }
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

async function openPage(pathname, width, replies = {}) {
  page = await ui.openPage('<div id="root"></div>', {
    extraCss: `${APP_FONTS}${ICON_FOOTPRINT_CSS}`,
    contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  await page.evaluate((known) => window.replyWith(known), replies);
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
    [375, false],
    [640, true],
  ])(
    "at %i, unsaved pipelines leave the title whole, labels shown: %s",
    async (width, labelled) => {
      await openPage("/dashboard/request-pipelines", width, {
        "/api/settings": {},
        "/api/keys": {},
        "/api/combos": {},
      });
      await page.getByRole("button", { name: "Add pipeline", exact: true }).click();
      const topBar = page.getByRole("banner");
      await topBar.getByRole("button", { name: "Save", exact: true }).waitFor();
      const label = (name) =>
        topBar.getByRole("button", { name, exact: true }).getByText(name, { exact: true });
      expect(await label("Discard").isVisible()).toBe(labelled);
      expect(await label("Save").isVisible()).toBe(labelled);
      expect(await topBar.getByText("undo", { exact: true }).isVisible()).toBe(!labelled);
      expect(await topBar.getByText("check", { exact: true }).isVisible()).toBe(true);
      expect(await cutTexts(topBarTitle())).toEqual([]);

      await page.evaluate((literals) => window.translatePage("zh-CN", literals), {
        Discard: "放弃",
        Save: "保存",
      });
      expect(await topBar.getByRole("button", { name: "放弃", exact: true }).count()).toBe(1);
      expect(await topBar.getByRole("button", { name: "保存", exact: true }).count()).toBe(1);
    },
  );

  it("shows a provider's name whole beside its routing switch", async () => {
    const account = { id: "demo", provider: "ollama", authType: "apikey", isActive: true };
    await openPage("/dashboard/providers?p=ollama", 375, {
      "/api/providers": { connections: [{ ...account, testStatus: "active" }] },
      "/api/provider-nodes": { nodes: [] },
    });
    await page.getByRole("switch", { name: "Pause Ollama Cloud" }).waitFor();
    const name = page.getByRole("heading", { name: "Ollama Cloud", level: 1 });
    expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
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

describe("Focus after a delete in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  const ids = ["first", "second"];
  const KINDS = [
    [
      "/dashboard/combos?combo=second",
      {
        "/api/combos": { combos: ids.map((id) => ({ id, name: id, models: [] })) },
        "/api/settings": {},
      },
    ],
    [
      "/dashboard/proxy-pools?pool=second",
      {
        "/api/proxy-pools?includeUsage=true": {
          proxyPools: ids.map((id) => ({ id, name: id, proxyUrl: "http://proxy.test" })),
        },
      },
    ],
    [
      "/dashboard/request-pipelines?pipeline=second",
      {
        "/api/settings": { requestPipelines: ids.map((name) => ({ name, rules: [] })) },
        "/api/keys": {},
        "/api/combos": {},
      },
    ],
  ];
  const cases = KINDS.flatMap(([route, replies]) =>
    [375, 1440].map((width) => [route, width, replies]),
  );

  it.each(cases)("in %s at %i, is on the first row, in view", async (route, width, replies) => {
    await openPage(route, width, replies);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const confirm = page.getByRole("alertdialog");
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => page.locator("[data-id=first]:focus").count()).toBe(1);
    expect(await page.locator("[data-id=first]").isVisible()).toBe(true);
    expect(await page.locator("[data-id=second]").count()).toBe(0);
  });

  const MEDIA = [
    ["combo", "kind=webSearch&combo=second", "Delete combo", "c:second"],
    ["custom provider", "kind=embedding&provider=second", "Delete", "p:second"],
  ];
  it.each(MEDIA.flatMap((kind) => [375, 1440].map((width) => [width, ...kind])))(
    "at %i, is on the first row after a media %s, before the list has reloaded",
    async (width, _name, query, deleteLabel, rowId) => {
      await openPage(`/dashboard/media-providers?${query}`, width, {
        "/api/providers": { connections: [] },
        "/api/provider-nodes": {
          nodes: ids.map((id) => ({ id, name: id, type: "custom-embedding" })),
        },
        "/api/combos": {
          combos: ids.map((id) => ({ id, name: id, kind: "webSearch", models: [] })),
        },
      });
      const detail = page.locator("[data-detail-pane]");
      await detail.getByRole("button", { name: deleteLabel, exact: true }).click();
      await page.evaluate(() => window.replyWith({}));
      const confirm = page.getByRole("alertdialog");
      await confirm.getByRole("button", { name: "Delete", exact: true }).click();
      const firstRow = page.locator("section [data-id]").first();
      await expect
        .poll(() => firstRow.evaluate((row) => row === document.activeElement))
        .toBe(true);
      expect(await firstRow.isVisible()).toBe(true);
      expect(await page.locator(`[data-id="${rowId}"]`).count()).toBe(0);
    },
  );
});
