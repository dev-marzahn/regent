import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { measureLimits } from "./helpers/limitLayout.js";
import { findTapFaults } from "./helpers/tapFaults.js";
import { findTextFaults } from "./helpers/textFaults.js";
import {
  bundleHarness,
  embeddedFont,
  ICON_FOOTPRINT_CSS,
  launchUiBrowser,
  tokenOf,
} from "./helpers/uiBrowser.js";

const SRC = path.resolve(import.meta.dirname, "../../src");
const HARNESS = `
  import React from "react";
  import { flushSync } from "react-dom";
  import { createRoot } from "react-dom/client";
  import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
  import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
  import { QuotaWorkbench } from "${SRC}/app/(dashboard)/dashboard/quota/workbench/QuotaWorkbench.tsx";
  import { FrameSlotsProvider } from "${SRC}/ui/frame/slots.tsx";

  window.showQuota = ({ accounts, search }) =>
    flushSync(() =>
      createRoot(document.getElementById("root")).render(
        <AppRouterContext.Provider value={{ replace() {} }}>
          <SearchParamsContext.Provider value={new URLSearchParams(search)}>
            <FrameSlotsProvider>
              <QuotaWorkbench
                accounts={accounts}
                actions={{ autoPingFor: () => ({}) }}
                onRefreshAll={async () => {}}
                listFailed={false}
                listing={false}
                onRetryList={() => {}}
              />
            </FrameSlotsProvider>
          </SearchParamsContext.Provider>
        </AppRouterContext.Provider>,
      ),
    );
`;

const HOUR = 3_600_000;
const inHours = (hours) => new Date(Date.now() + hours * HOUR).toISOString();

const headingFont = `
  ${embeddedFont("Embedded Literata", "literata/Literata-Regular.woff2")}
  h1 { font-family: "Embedded Literata" !important; }
`;

const account = (provider, limits, label = `Demo ${provider}`) => {
  const windows = limits.map(([name, remaining]) => ({ key: name, name, remaining }));
  return {
    id: provider,
    provider,
    label,
    authType: "apikey",
    isActive: true,
    windows,
    hidden: [],
    loading: false,
    unread: false,
    worst: Math.min(...windows.map((w) => w.remaining)),
    status: "ok",
    sortStatus: "ok",
    nextReset: inHours(9.5),
  };
};

const accounts = [
  account("groq", [
    ["Requests / day", 84],
    ["Tokens / day", 58],
  ]),
  account("claude", [
    ["session (5h)", 72],
    ["weekly (7d)", 64],
    ["weekly opus (7d)", 41],
  ]),
];

const shownLimits = [
  ["a:groq", "Requests / day", "84%"],
  ["a:groq", "Tokens / day", "58%"],
  ["a:claude", "5h", "72%"],
  ["a:claude", "7d", "64%"],
  ["a:claude", "opus 7d", "41%"],
];

const longAccount = (id, label, facts) => ({
  ...account("claude", [], label),
  id,
  plan: "Claude Max 20x",
  status: "error",
  windows: [
    { key: "session (5h)", name: "session (5h)", remaining: 2, resetAt: inHours(3) },
    { key: "weekly (7d)", name: "weekly (7d)", remaining: 40, resetAt: inHours(20) },
  ],
  worst: 2,
  nextReset: inHours(3),
  ...facts,
});

const longAccounts = [
  longAccount("exhausted", "ada.lovelace.demo@example.com"),
  longAccount("off", "margaret.demo.off@example.com", { isActive: false, status: "paused" }),
  longAccount("unreadable", "linus.unreadable@example.com", {
    windows: [],
    worst: null,
    nextReset: null,
    error: "Couldn't read this account's limits",
  }),
  longAccount("no-plan", "katherine.noplan@example.com", { plan: undefined }),
  longAccount("longer-than-a-row", "grace.hopper.and.the.whole.compiler.team@eng.example.com"),
];

const LIST_ROWS = ".ui-list-row";
const PANELS = ".rounded-brand-lg.shadow-soft, .rounded-2xl.shadow-soft";
const textFaults = (page) => page.evaluate(findTextFaults, `${LIST_ROWS}, ${PANELS}`);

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

const openQuota = async (
  shownAccounts,
  width,
  { search = "", height = 800, extraCss = headingFont } = {},
) => {
  const page = await ui.openPage('<div id="root"></div>', {
    bodyClass: "text-body-large",
    extraCss,
    contextOptions: { viewport: { width, height }, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  await page.evaluate((view) => window.showQuota(view), { accounts: shownAccounts, search });
  return page;
};

const openLongQuota = (shownAccounts, width, search) =>
  openQuota(shownAccounts, width, {
    search,
    height: 3000,
    extraCss: `${headingFont} ${ICON_FOOTPRINT_CSS}`,
  });

describe("Quota's account list in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([375, 1440])("shows every limit's name and percentage whole at %i", async (width) => {
    const page = await openQuota(accounts, width);
    const limits = await page.evaluate(
      (expected) =>
        expected.map(([rowId, name, percentage]) => {
          const row = document.querySelector(`[data-id="${rowId}"]`);
          const showing = (text) =>
            [...row.querySelectorAll("span")].find(
              (el) => !el.children.length && el.textContent === text,
            );
          const nameEl = showing(name);
          const value = showing(percentage).getBoundingClientRect();
          const line = showing(percentage).closest("div").getBoundingClientRect();
          return {
            name,
            visible: nameEl.clientWidth > 0,
            nameCut: nameEl.scrollWidth > nameEl.clientWidth,
            percentageInside:
              value.left >= line.left &&
              value.right <= line.right &&
              value.top >= line.top &&
              value.bottom <= line.bottom,
          };
        }),
      shownLimits,
    );
    expect(limits).toEqual(
      shownLimits.map(([, name]) => ({
        name,
        visible: true,
        nameCut: false,
        percentageInside: true,
      })),
    );
    await page.context().close();
  });

  it.each([375, 1440])(
    "gives a row that reads limits the height of one line of bars at %i",
    async (width) => {
      const read = { ...account("groq", [["Requests / day", 84]]), plan: "Pro" };
      const reading = { ...read, id: "reading", windows: [], loading: true, nextReset: null };
      const page = await openQuota([read, reading], width);
      const heightOf = (id) =>
        page.locator(`[data-id="a:${id}"]`).evaluate((row) => row.getBoundingClientRect().height);
      expect(await heightOf("reading")).toBe(await heightOf("groq"));
      expect(await page.getByRole("button", { name: "Reading limits…" }).count()).toBe(1);
      await page.context().close();
    },
  );

  it.each([
    ["grace@example.com", false],
    ["grace.hopper.and.the.whole.compiler.team@engineering.example.com", true],
  ])("keeps the account heading %s on the screen of a phone", async (label, wraps) => {
    const page = await openQuota([account("groq", [["Requests / day", 84]], label)], 375, {
      search: "account=groq",
    });
    const heading = await page.evaluate(async (text) => {
      const [font] = await document.fonts.load('24px "Embedded Literata"');
      const el = [...document.querySelectorAll("h1")].find((h1) => h1.textContent === text);
      const box = el.getBoundingClientRect();
      return {
        font: font.status,
        wraps: Math.round(box.height / Number.parseFloat(getComputedStyle(el).lineHeight)) > 1,
        insideScreen: box.right <= document.documentElement.clientWidth,
        overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    }, label);
    expect(heading).toEqual({ font: "loaded", wraps, insideScreen: true, overflows: false });
    await page.context().close();
  });

  describe.each([
    ["the account list", "", "Running low", 2],
    ["the overview", "view=overview", "Capacity left", 2],
    ["an open provider", "provider=claude", "Accounts", 3],
    ["an exhausted account", "account=exhausted", "Other Claude Code accounts", 3],
    ["an unreadable account", "account=unreadable", "Other Claude Code accounts", 2],
  ])("%s with long names and plans", (_, search, landmark, panels) => {
    it.each([320, 375, 768, 1440])(
      "keeps text inside its panel and off other text and buttons at %i",
      async (width) => {
        const page = await openLongQuota(longAccounts, width, search);
        expect(await page.getByText(landmark, { exact: true }).first().isVisible()).toBe(true);
        expect(await page.locator(LIST_ROWS).count()).toBe(longAccounts.length + 2);
        expect(await page.locator(PANELS).count()).toBe(panels);
        expect(await textFaults(page)).toEqual([]);
        await page.context().close();
      },
    );
  });

  it.each([320, 375, 768])(
    "keeps the message beside an account's buttons off its name, plan and status at %i",
    async (width) => {
      const noResetsLeft = longAccount("no-resets", "ada.lovelace.demo@example.com", {
        authType: "oauth",
        resetsLeft: 0,
      });
      const page = await openLongQuota([noResetsLeft], width, "provider=claude");
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Reset limit…" }).click();
      const message = page.getByText("No resets left on this account");
      await message.waitFor();
      const faults = await textFaults(page);
      expect(await message.isVisible()).toBe(true);
      expect(faults).toEqual([]);
      await page.context().close();
    },
  );

  it.each([
    ["an open provider", "provider=claude", "Accounts"],
    ["an open account", "account=exhausted", "Other Claude Code accounts"],
  ])("gives the accounts of %s whole tap areas on a phone", async (_, search, title) => {
    const page = await openLongQuota(longAccounts, 375, search);
    const heading = page.getByRole("heading", { name: title, exact: true });
    await page.locator("section", { has: heading }).evaluate((el) => (el.id = "accounts"));
    expect(await findTapFaults(page, "#accounts")).toEqual([]);
    await page.context().close();
  });

  it.each([768, 800])("shows every limit's name whole in the detail at %i", async (width) => {
    for (const search of ["provider=claude", "account=claude"]) {
      const page = await openQuota(accounts, width, { search });
      const names = page.locator("main").getByText("Weekly opus · 7d", { exact: true });
      const cut = await names.evaluateAll((els) =>
        els.map((el) => el.scrollWidth > el.clientWidth),
      );
      expect(cut.length).toBeGreaterThan(0);
      expect(cut).not.toContain(true);
      await page.context().close();
    }
  });
});

const LONGER_THAN_ITS_COLUMN =
  "Gemini 4 Argon for the whole compiler team and everyone else who works with it on weekdays and weekends";
const usedAndResetting = { used: 30, total: 100, resetAt: inHours(30) };
const antigravityAccount = {
  ...account("antigravity", []),
  worst: 70,
  windows: [
    { name: "Gemini 4 Argon (Weekly)", ...usedAndResetting },
    { name: "Gemini (Weekly)", ...usedAndResetting },
    { name: LONGER_THAN_ITS_COLUMN, ...usedAndResetting },
    { name: "Claude & GPT (Weekly)" },
  ].map((limit) => ({ key: limit.name, remaining: 70, ...limit })),
};
const antigravityNames = [
  "Gemini 4 Argon · Weekly",
  "Gemini · Weekly",
  LONGER_THAN_ITS_COLUMN,
  "Claude & GPT · Weekly",
];

const listedNames = [
  "Gemini Flash-Lite Latest · requests",
  "Gemini Flash-Lite Latest · tokens",
  LONGER_THAN_ITS_COLUMN,
];
const listedAccount = account("gemini", [
  ["Gemini Flash-Lite Latest (requests)", 70],
  ["Gemini Flash-Lite Latest (tokens)", 100],
  [LONGER_THAN_ITS_COLUMN, 40],
]);

const limitNameFont = `
  ${embeddedFont("Embedded Inter", "inter/Inter-Regular.woff2")}
  :root { --type-body-medium-family: "Embedded Inter"; }
`;
const loadLimitNameFont = (page) =>
  page.evaluate(async () => {
    const [font] = await document.fonts.load('10px "Embedded Inter"');
    return font.status;
  });

const accountsSection = (page) =>
  page.locator("section", { has: page.getByRole("heading", { name: "Accounts", exact: true }) });
const limitsPanel = (page) =>
  page
    .getByRole("button", { name: /^Hide this limit/ })
    .first()
    .locator("../..");

const expectWholeAndLevel = (limits, spacing) => {
  for (const limit of limits) {
    expect(limit.isCut, limit.text).toBe(false);
    expect(limit.gap, limit.text).toBeGreaterThanOrEqual(spacing - 0.5);
    expect(limit.figuresFromEnd, limit.text).toBeLessThan(1);
    expect(limit.figuresFromFirstLine, limit.text).toBeLessThan(1);
    expect(limit.hideButtonOffCentre, limit.text).toBeLessThan(1);
    expect(limit.offLevel, limit.text).toBeLessThan(1);
  }
};

describe("Quota's limit names in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([375, 800, 1024, 1440])(
    "wrap beside whole figures in the account list at %i",
    async (width) => {
      const page = await openQuota([listedAccount], width, {
        height: 3000,
        extraCss: `${limitNameFont} ${ICON_FOOTPRINT_CSS}`,
      });
      expect(await loadLimitNameFont(page)).toBe("loaded");
      const spacing = await tokenOf(page, "--space-4");
      const row = page.locator('[data-id="a:gemini"]');
      const limits = await row.evaluate(measureLimits, listedNames);
      expectWholeAndLevel(limits, spacing);
      const wrapping = width >= 800 ? limits : limits.slice(2);
      for (const limit of wrapping) expect(limit.lineCount, limit.text).toBeGreaterThan(1);
      expect(await textFaults(page)).toEqual([]);
      await page.context().close();
    },
  );

  describe.each([
    ["an open provider", "provider=antigravity", accountsSection],
    ["an open account", "account=antigravity", limitsPanel],
  ])("on %s", (_, search, sectionOf) => {
    it.each([768, 1024])(
      "wrap beside whole figures, level with their row, at %i",
      async (width) => {
        const page = await openLongQuota([antigravityAccount], width, search);
        const spacing = await tokenOf(page, "--space-12");
        const limits = await sectionOf(page).evaluate(measureLimits, antigravityNames);
        expect(limits.map(({ text }) => text)).toEqual(antigravityNames);
        expectWholeAndLevel(limits, spacing);
        expect(limits[2].lineCount).toBeGreaterThan(1);
        await page.context().close();
      },
    );
  });
});

const resettingAccount = (index) => ({
  ...account("claude", [], `demo.${index}@example.com`),
  id: `resetting-${index}`,
  worst: 50,
  windows: [
    { key: "session (5h)", name: "session (5h)", remaining: 50, resetAt: inHours(1 + index / 20) },
    { key: "weekly (7d)", name: "weekly (7d)", remaining: 50, resetAt: inHours(2 + index) },
  ],
});

const ACCOUNTS_TARGET = "main button[aria-describedby]";

const measureTargets = (page) =>
  page.evaluate((selector) => {
    const isBeside = (a, b) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) < 0.5 ||
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < 0.5;
    const boxes = [...document.querySelectorAll("main button")].map((el) => ({
      isAccountsTarget: el.matches(selector),
      box: el.getBoundingClientRect(),
    }));
    const measured = boxes.filter(({ isAccountsTarget }) => isAccountsTarget);
    return {
      count: measured.length,
      smallestSide: Math.min(...measured.flatMap(({ box }) => [box.width, box.height])),
      overlaps: measured.filter((target) =>
        boxes.some((other) => other !== target && !isBeside(target.box, other.box)),
      ).length,
      scrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  }, ACCOUNTS_TARGET);

describe("Quota's timeline and limit bars in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  describe.each([1, 12])("with %i accounts", (count) => {
    it.each([
      [375, "--target-touch"],
      [800, "--target-touch"],
      [1440, "--target-dense"],
    ])("have whole, separate tap areas at %i", async (width, targetToken) => {
      const shown = Array.from({ length: count }, (_, index) => resettingAccount(index));
      for (const search of ["view=overview", "provider=claude"]) {
        const page = await openLongQuota(shown, width, search);
        const { smallestSide, ...measured } = await measureTargets(page);
        expect(measured).toEqual({ count: 3, overlaps: 0, scrollsSideways: false });
        expect(smallestSide).toBeGreaterThanOrEqual(await tokenOf(page, targetToken));
        await page.context().close();
      }
    });
  });

  it("list a long account name whole, below the bar and no wider than it", async () => {
    const page = await openLongQuota(longAccounts, 375, "view=overview");
    const bar = page.locator(ACCOUNTS_TARGET, { hasText: "Claude Code, Weekly · 7d" });
    await bar.click();
    const list = page.getByRole("menu", { name: "Claude Code, Weekly · 7d" });
    const name = list.getByText("grace.hopper.and.the.whole.compiler.team@eng.example.com");
    const shown = await name.evaluate((el) => ({
      cut: el.scrollWidth > el.clientWidth,
      lines: Math.round(el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight)),
    }));
    expect(shown.cut).toBe(false);
    expect(shown.lines).toBeGreaterThan(1);
    const [barBox, listBox] = [await bar.boundingBox(), await list.boundingBox()];
    expect(listBox.width).toBeLessThanOrEqual(barBox.width);
    expect(listBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height);
    await page.context().close();
  });
});
