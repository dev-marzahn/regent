import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { pressableSize } from "./helpers/tapFaults.js";
import { bundleHarness, finishMotions, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
  import { AppFrame } from "${ROOT}/src/ui/frame/AppFrame.tsx";
  import { TopBarActions, TopBarContent } from "${ROOT}/src/ui/frame/slots.tsx";
  import { ProviderLogo } from "${ROOT}/src/ui/ProviderLogo.tsx";
  import { ListAddRow, ListGroup, ListRow } from "${ROOT}/src/ui/ListRow.tsx";
  import { ListSkeleton } from "${ROOT}/src/ui/Skeleton.tsx";
  import { InlineStat } from "${ROOT}/src/ui/Stat.tsx";
  import { useListKeyboard } from "${ROOT}/src/ui/useListKeyboard.ts";
  import { WorkbenchDetail, WorkbenchList, WorkbenchOverviewRow } from "${ROOT}/src/ui/Workbench.tsx";

  window.settings = Promise.withResolvers();
  Object.defineProperty(document, "cookie", { value: "" });
  window.fetch = async (url) =>
    Response.json(String(url).includes("settings") ? await window.settings.promise : {});
  const NAMES = { alpha: "Alpha", beta: "Beta", gamma: "Gamma" };

  function Workbench() {
    const [selected, setSelected] = useState(null);
    const [overview, setOverview] = useState(false);
    const [loading, setLoading] = useState(false);
    window.setLoading = setLoading;
    const select = (id) => { setSelected(id); setOverview(false); };
    useListKeyboard({ order: Object.keys(NAMES), selected, onSelect: select });
    const row = (id) => (
      <ListRow key={id} id={id} title={NAMES[id]} subtitle="2 accounts" active={selected === id}
        disabled={id === "gamma"} leading={<ProviderLogo name={NAMES[id]} size="row" />} onClick={() => select(id)} />
    );
    const open = !!selected || overview;
    return (
      <div className="flex min-h-0 flex-1">
        <WorkbenchList selected={selected} detailOpen={open} header={<span>Search</span>}>
          <WorkbenchOverviewRow icon="dns" subtitle="All of them" onClick={() => setOverview(true)} />
          {loading ? <ListSkeleton rows={2} /> : (
            <>
              <ListGroup title="Needs attention" count={1} tone="danger">{row("alpha")}</ListGroup>
              <ListGroup title="Nothing here">{[]}</ListGroup>
              <ListGroup title="Working" count={2}>{row("beta")}{row("gamma")}</ListGroup>
              <ListAddRow onClick={() => select("beta")}>Add provider</ListAddRow>
            </>
          )}
        </WorkbenchList>
        <WorkbenchDetail detailOpen={open} backLabel="All providers" onBack={() => select(null)}>
          <h2 id="detail" key={selected}>{selected ? NAMES[selected] + " detail" : "Overview"}</h2>
        </WorkbenchDetail>
      </div>
    );
  }

  function App() {
    const [pathname, setPathname] = useState(window.startAt);
    window.go = setPathname;
    return (
      <PathnameContext.Provider value={pathname}>
        <AppFrame>
          <TopBarContent>
            <span>10 live</span>
            <InlineStat value={1} label="failing" tone="danger" onClick={() => {}} />
          </TopBarContent>
          <TopBarActions><button>Check health</button></TopBarActions>
          {pathname === "/dashboard/providers" && <Workbench />}
        </AppFrame>
      </PathnameContext.Provider>
    );
  }
  createRoot(document.getElementById("root")).render(<App />);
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

async function openFrame({ width = 1440, at = "/dashboard/providers", theme = "", motion } = {}) {
  page = await ui.openPage('<div id="root"></div>', {
    rootClass: theme,
    contextOptions: { viewport: { width, height: 900 }, reducedMotion: motion ?? "reduce" },
  });
  await page.evaluate((startAt) => (window.startAt = startAt), at);
  await page.addScriptTag({ content: harness });
  await page.locator("h1").waitFor();
}

const go = (pathname) => page.evaluate((to) => window.go(to), pathname);
const listRow = (name) => page.locator("[data-id]", { hasText: name });
const boxOf = (locator) => locator.boundingBox();
const styleOf = (locator, properties, pseudo) =>
  locator.evaluate(
    (el, [names, part]) => {
      const style = getComputedStyle(el, part);
      return Object.fromEntries(names.map((name) => [name, style[name]]));
    },
    [properties, pseudo],
  );
const colourOf = (token) =>
  page.evaluate((name) => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = `var(${name})`;
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }, token);
const resolvedTarget = (locator) =>
  locator.evaluate((el) => {
    const probe = el.appendChild(document.createElement("i"));
    probe.style.cssText = "position: absolute; inline-size: var(--ui-target)";
    const { width } = probe.getBoundingClientRect();
    probe.remove();
    return width;
  });
const visibleAreaOf = (locator) =>
  locator.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const layer = getComputedStyle(el, "::before");
    const [top, right, bottom, left] = [layer.top, layer.right, layer.bottom, layer.left].map(
      parseFloat,
    );
    return { x: x + left, y: y + top, width: width - left - right, height: height - top - bottom };
  });
const textAreaOf = (locator) =>
  locator.evaluate((el) => {
    const { x, y, height } = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const [top, bottom, start] = [
      style.paddingTop,
      style.paddingBottom,
      style.paddingInlineStart,
    ].map(parseFloat);
    return { x: x + start, y: y + top, height: height - top - bottom };
  });
const bottomOf = ({ y, height }) => y + height;
const pill = () => page.locator("nav .ui-rail-pill");
const currentRailItem = () => page.locator("nav a[aria-current=page]");
const changePanesBy = (selector) =>
  page.evaluate((clicked) => {
    document.querySelector(clicked).click();
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        const slides = document
          .getAnimations()
          .filter(({ effect }) => effect.getKeyframes().some((frame) => "translate" in frame));
        const poses = slides.map((slide) => {
          const { target } = slide.effect;
          const leaving = target.closest("[inert]") !== null;
          slide.pause();
          slide.currentTime = leaving ? slide.effect.getTiming().duration - 0.01 : 0;
          const pane = target.innerText.match(/(Alpha|Beta) detail|Search|Overview/)[0];
          const [x, y = 0] = getComputedStyle(target).translate.split(" ").map(parseFloat);
          const side = (x && (x > 0 ? "right" : "left")) || (y && (y > 0 ? "below" : "above"));
          return [leaving ? "leaving" : "entering", { pane, side, diagonal: !!(x && y) }];
        });
        resolve(Object.fromEntries(poses));
      });
    });
  }, selector);
const letPanesSettle = async () => {
  await finishMotions(page);
  await expect.poll(() => page.locator("[inert]:not(:empty)").count()).toBe(0);
};

describe("Lists, workbench and frame in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(["", "dark"])("marks the selected row in every way at once (%s)", async (theme) => {
    await openFrame({ theme });
    const row = listRow("Alpha");
    const mark = row.locator(".ui-list-mark");
    expect((await styleOf(mark, ["opacity"])).opacity).toBe("0");
    await row.click();
    const selected = await styleOf(row, ["backgroundColor", "color", "boxShadow"]);
    expect(selected.backgroundColor).toBe(await colourOf("--accent-soft"));
    expect(selected.color).toBe(await colourOf("--accent-text"));
    expect(selected.boxShadow).toContain(await colourOf("--accent-ring"));
    expect(selected.boxShadow).toContain("inset");
    expect((await styleOf(mark, ["opacity"])).opacity).toBe("1");
    expect((await boxOf(mark)).x).toBe((await boxOf(row)).x);
  });

  it("shows danger groups in danger, leaves out empty ones and blocks a disabled row", async () => {
    await openFrame();
    const danger = page.getByRole("heading", { name: "Needs attention" });
    expect((await styleOf(danger, ["color"])).color).toBe(await colourOf("--danger-text"));
    expect(await page.getByText("Nothing here").count()).toBe(0);
    await listRow("Gamma").click({ force: true });
    expect(await page.locator("#detail").textContent()).toBe("Overview");
    await page.getByRole("button", { name: "Add provider" }).click();
    expect(await page.locator("#detail").textContent()).toBe("Beta detail");
  });

  it.each([375, 1440])("keeps label and rows in place when the list loads at %i", async (width) => {
    await openFrame({ width });
    await page.evaluate(() => window.setLoading(true));
    const placeholder = page.locator(".ui-list-row:not(button)").first();
    await placeholder.waitFor();
    const before = await boxOf(placeholder);
    const logoBefore = await boxOf(placeholder.locator(".skeleton").first());
    const labelBefore = await textAreaOf(page.locator(".ui-list-group > .skeleton"));
    await page.evaluate(() => window.setLoading(false));
    await listRow("Alpha").waitFor();
    expect(await textAreaOf(page.getByRole("heading", { name: "Needs attention" }))).toEqual(
      labelBefore,
    );
    expect(await boxOf(listRow("Alpha"))).toEqual(before);
    expect(await boxOf(listRow("Alpha").getByRole("img"))).toEqual(logoBefore);
  });

  it("spaces groups and the add row alike", async () => {
    await openFrame();
    const alpha = bottomOf(await boxOf(listRow("Alpha")));
    const working = (await boxOf(page.getByRole("heading", { name: "Working" }))).y;
    const gamma = bottomOf(await boxOf(listRow("Gamma")));
    const add = (await boxOf(page.getByRole("button", { name: "Add provider" }))).y;
    expect(working).toBeGreaterThan(alpha);
    expect(add - gamma).toBe(working - alpha);
  });

  it("shows list and detail together on desktop, one at a time on a phone", async () => {
    await openFrame();
    const overviewRow = page.getByRole("button", { name: /Overview/ });
    expect(await overviewRow.isVisible()).toBe(false);
    await page.keyboard.press("ArrowDown");
    expect(await page.locator("#detail").textContent()).toBe("Alpha detail");
    expect(await listRow("Alpha").isVisible()).toBe(true);

    await page.setViewportSize({ width: 375, height: 900 });
    expect(await listRow("Alpha").isVisible()).toBe(false);
    await page.getByRole("button", { name: "Back to All providers" }).click();
    expect(await listRow("Alpha").isVisible()).toBe(true);
    expect(await page.locator("#detail").isVisible()).toBe(false);
    const list = page.locator("section", { has: overviewRow }).first();
    expect((await styleOf(list, ["borderInlineEndWidth"])).borderInlineEndWidth).toBe("0px");
    await overviewRow.click();
    expect(await page.locator("#detail").textContent()).toBe("Overview");
  });

  it("moves the detail in list order beside the list", async () => {
    await openFrame({ motion: "no-preference" });
    expect(await changePanesBy("[data-id=beta]")).toEqual({
      entering: { pane: "Beta detail", side: "below", diagonal: false },
      leaving: { pane: "Overview", side: "above", diagonal: false },
    });
    await letPanesSettle();
    expect(await changePanesBy("[data-id=alpha]")).toEqual({
      entering: { pane: "Alpha detail", side: "above", diagonal: false },
      leaving: { pane: "Beta detail", side: "below", diagonal: false },
    });
  });

  it("slides sideways into the detail and back on a phone, without widening the page", async () => {
    await openFrame({ width: 375, motion: "no-preference" });
    expect(await changePanesBy("[data-id=alpha]")).toEqual({
      entering: { pane: "Alpha detail", side: "right", diagonal: false },
      leaving: { pane: "Search", side: "left", diagonal: false },
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    await letPanesSettle();
    expect(await changePanesBy("[aria-label='Back to All providers']")).toEqual({
      entering: { pane: "Search", side: "left", diagonal: false },
      leaving: { pane: "Alpha detail", side: "right", diagonal: false },
    });
  });

  it("fills the top bar's title, breadcrumb and slots", async () => {
    await openFrame();
    expect(await page.locator("header h1").textContent()).toBe("Providers");
    expect(await page.locator("header").getByText("10 live").isVisible()).toBe(true);
    expect(await page.locator("header").getByText("Check health").isVisible()).toBe(true);
    await go("/dashboard/cli-tools/claude");
    const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
    expect(await crumbs.getByRole("link").textContent()).toBe("CLI Tools");
    expect(await crumbs.locator("[aria-current=page]").textContent()).toBe("claude");
  });

  it.each([
    [375, false],
    [640, true],
  ])("at %i, shows the parent crumb and its chevron: %s", async (width, shown) => {
    await openFrame({ width, at: "/dashboard/cli-tools/claude" });
    const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
    const parent = crumbs.locator("a", { hasText: "CLI Tools" });
    expect(await parent.isVisible()).toBe(shown);
    expect(await crumbs.getByText("chevron_right").isVisible()).toBe(shown);
    expect(await crumbs.getByRole("heading", { name: "claude" }).isVisible()).toBe(true);
  });

  it("fades the old title out before the new one", async () => {
    await openFrame({ motion: "no-preference" });
    await go("/dashboard/combos");
    await page.evaluate(() =>
      document.getAnimations().forEach((motion) => {
        motion.pause();
        motion.currentTime = 0;
      }),
    );
    const leaving = page.locator("header [inert]");
    expect(await leaving.textContent()).toBe("Providers");
    const title = page.locator("header h1", { hasText: "Combos" });
    expect((await styleOf(title.locator(".."), ["opacity"])).opacity).toBe("0");
    await finishMotions(page);
    await expect.poll(() => leaving.count()).toBe(0);
    expect((await styleOf(title.locator(".."), ["opacity"])).opacity).toBe("1");
  });

  it("keeps the rail pill on the current page when a destination appears above it", async () => {
    await openFrame({ at: "/dashboard/cli-tools", motion: "no-preference" });
    const beforeSettings = await boxOf(pill());
    await page.evaluate(() => window.settings.resolve({ enableTranslator: true }));
    await page.getByRole("link", { name: "Translator" }).waitFor();
    expect(await pill().evaluate((el) => el.getAnimations().length)).toBe(0);
    const before = await boxOf(pill());
    expect(before.y).toBeGreaterThan(beforeSettings.y);
    expect(before).toEqual(await boxOf(currentRailItem()));
    await go("/dashboard/token-saver");
    const start = await pill().evaluate((el) => {
      const [slide] = el.getAnimations();
      slide.pause();
      slide.currentTime = 0;
      return el.getBoundingClientRect().top;
    });
    expect(start).toBeCloseTo(before.y, 1);
    await finishMotions(page);
    const { x, y, width, height } = await boxOf(pill());
    expect({ x, y, width, height }).toEqual(await boxOf(currentRailItem()));
  });

  it("has the rail pill in place without motion when the page loads on a destination shown later", async () => {
    await openFrame({ at: "/dashboard/translator", motion: "no-preference" });
    expect(await pill().count()).toBe(0);
    await page.evaluate(() => window.settings.resolve({ enableTranslator: true }));
    await pill().waitFor();
    expect(await pill().evaluate((el) => el.getAnimations().length)).toBe(0);
  });

  it("fades the rail pill out in place for Settings and back in at its destination", async () => {
    await openFrame({ motion: "no-preference" });
    const before = await boxOf(pill());
    await go("/dashboard/profile");
    const leaving = page.locator("nav [inert]");
    await page.evaluate(() => document.getAnimations().forEach((motion) => motion.pause()));
    expect(await boxOf(leaving)).toEqual(before);
    await finishMotions(page);
    await expect.poll(() => leaving.count()).toBe(0);
    await go("/dashboard/combos");
    const animated = await page
      .locator("nav a .ui-rail-pill")
      .evaluate((el) => el.getAnimations().map((m) => Object.keys(m.effect.getKeyframes()[0])));
    expect(animated).toHaveLength(1);
    expect(animated[0]).toContain("opacity");
    expect(animated[0]).not.toContain("translate");
  });

  it.each([768, 1440])("gives rail and title targets their size at %i", async (width) => {
    await openFrame({ width });
    const target = await resolvedTarget(page.locator("header h1 a"));
    expect(target).toBeGreaterThan(0);
    const targets = await page
      .locator("nav[aria-label=Main] :is(a, button), header h1 a")
      .evaluateAll((els) =>
        els.map((el) => {
          const { top, bottom, width, height } = el.getBoundingClientRect();
          return { top, bottom, width, height, rail: !!el.closest("nav") };
        }),
      );
    for (const box of targets) {
      expect(box.width).toBeGreaterThanOrEqual(target);
      expect(box.height).toBeGreaterThanOrEqual(target);
    }
    const rail = targets.filter((box) => box.rail);
    rail.slice(1).forEach((box, i) => expect(box.top).toBeGreaterThanOrEqual(rail[i].bottom));
    await go("/dashboard/cli-tools/claude");
    const crumb = await boxOf(page.getByRole("link", { name: "CLI Tools" }).last());
    expect(Math.min(crumb.width, crumb.height)).toBeGreaterThanOrEqual(target);
  });

  it.each([800, 1440])(
    "takes a press all over a top bar figure's tap area at %i",
    async (width) => {
      await openFrame({ width });
      const figure = page.locator("header").getByRole("button", { name: /failing/ });
      const target = await resolvedTarget(figure);
      const pressable = await pressableSize(figure);
      expect(pressable.width).toBeGreaterThanOrEqual(target);
      expect(pressable.height).toBeGreaterThanOrEqual(target);
    },
  );

  it.each([768, 1440])("centres a group line between the pills around it at %i", async (width) => {
    await openFrame({ width });
    const line = page.locator("nav[aria-label=Main] .h-px").first();
    const [above, below] = await line.evaluate((el) =>
      [el.previousElementSibling, el.nextElementSibling].map((side) =>
        (side.matches("a") ? side : side.querySelector("a")).getAttribute("href"),
      ),
    );
    await go(above);
    expect(await boxOf(pill())).toEqual(await visibleAreaOf(currentRailItem()));
    const lineBox = await boxOf(line);
    const roomAbove = lineBox.y - bottomOf(await boxOf(pill()));
    await go(below);
    expect(roomAbove).toBeGreaterThan(0);
    expect((await boxOf(pill())).y - bottomOf(lineBox)).toBe(roomAbove);
  });

  it.each([1440, 768])("shows the whole focus ring on the first item at %i", async (width) => {
    await openFrame({ width });
    const ringRoom = (locator) =>
      locator.evaluate((el) => {
        let scroller = el.parentElement;
        while (getComputedStyle(scroller).overflowY !== "auto") scroller = scroller.parentElement;
        const ring = getComputedStyle(el, "::before");
        const reach = parseFloat(ring.outlineWidth) + parseFloat(ring.outlineOffset);
        const ringTop = el.getBoundingClientRect().top + parseFloat(ring.top) - reach;
        return { reach, above: ringTop - scroller.getBoundingClientRect().top };
      });
    for (const first of [
      page.locator("nav .ui-rail-item").first(),
      page.locator("section .ui-list-row:visible").first(),
    ]) {
      const { reach, above } = await ringRoom(first);
      expect(reach).toBeGreaterThan(0);
      expect(above).toBeGreaterThanOrEqual(0);
    }
  });

  describe("drawer", () => {
    const drawer = () => page.getByRole("dialog", { name: "Elizabeth’s Proxy" });
    const menuButton = () => page.getByRole("button", { name: "Open menu" });
    const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement);

    it.each([
      { width: 375, spansViewport: false },
      { width: 300, spansViewport: true },
    ])("opens full height over a full-screen scrim: %o", async ({ width, spansViewport }) => {
      await openFrame({ width });
      await menuButton().click();
      const screen = { x: 0, y: 0, ...page.viewportSize() };
      expect(await boxOf(page.locator(".dialog-scrim"))).toEqual(screen);
      const panel = await boxOf(drawer());
      expect(panel).toEqual({ ...screen, width: panel.width });
      expect(panel.width).toBeLessThanOrEqual(width);
      expect(panel.width === width).toBe(spansViewport);
    });

    it("keeps Tab inside and gives focus back to the menu button on Escape, scrim and Close", async () => {
      await openFrame({ width: 375 });
      const closings = [
        () => page.keyboard.press("Escape"),
        () => page.mouse.click(360, 400),
        () => page.getByRole("button", { name: "Close", exact: true }).click(),
      ];
      for (const close of closings) {
        await menuButton().click();
        await page.keyboard.press("Shift+Tab");
        expect(await isFocused(page.getByRole("button", { name: "Log out" }))).toBe(true);
        await page.keyboard.press("Tab");
        expect(await isFocused(page.getByRole("button", { name: "Close", exact: true }))).toBe(
          true,
        );
        await close();
        await expect.poll(() => drawer().count()).toBe(0);
        expect(await isFocused(menuButton())).toBe(true);
      }
    });

    it("closes for good when the window reaches the rail's width", async () => {
      await openFrame({ width: 375 });
      await menuButton().click();
      await page.setViewportSize({ width: 812, height: 375 });
      await expect.poll(() => page.locator(".ui-drawer").count()).toBe(0);
      await page.keyboard.press("ArrowDown");
      await expect.poll(() => page.locator("#detail").textContent()).toBe("Alpha detail");
      await page.setViewportSize({ width: 375, height: 812 });
      expect(await drawer().count()).toBe(0);
    });

    it("lines the logo up with the rows' icons and shows Log out in danger", async () => {
      await openFrame({ width: 375 });
      await menuButton().click();
      const icon = drawer().locator("nav a .material-symbols-outlined").first();
      expect((await boxOf(drawer().locator("svg, img").first())).x).toBe((await boxOf(icon)).x);
      const logOut = page.getByRole("button", { name: "Log out" });
      expect((await styleOf(logOut, ["color"])).color).toBe(await colourOf("--danger-text"));
    });
  });

  it("switches everything at once under reduced motion", async () => {
    await openFrame();
    const running = () => page.evaluate(() => document.getAnimations().length);
    await listRow("Alpha").click();
    expect(await running()).toBe(0);
    await go("/dashboard/combos");
    expect(await page.locator("[inert]:not(:empty)").count()).toBe(0);
    expect(await running()).toBe(0);
    await page.setViewportSize({ width: 375, height: 900 });
    await page.getByRole("button", { name: "Open menu" }).click();
    expect(await running()).toBe(0);
    await page.keyboard.press("Escape");
    expect(await page.locator(".ui-drawer").count()).toBe(0);
  });
});
