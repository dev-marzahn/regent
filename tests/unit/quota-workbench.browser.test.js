import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { QuotaWorkbench } from "@/app/(dashboard)/dashboard/quota/workbench/QuotaWorkbench";
import { FrameSlotsProvider } from "@/ui/frame/slots";
import { embeddedFont, launchUiBrowser } from "./helpers/uiBrowser.js";

const query = vi.hoisted(() => ({ current: "" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query.current),
}));

const h = React.createElement;
const HOUR = 3_600_000;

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
    nextReset: new Date(Date.now() + 9.5 * HOUR).toISOString(),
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

let ui;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

beforeEach(() => {
  query.current = "";
});

const openQuota = (shownAccounts, width) =>
  ui.openPage(
    renderToStaticMarkup(
      h(
        FrameSlotsProvider,
        null,
        h(QuotaWorkbench, {
          accounts: shownAccounts,
          actions: { autoPingFor: () => ({}) },
          onRefreshAll: async () => {},
          listFailed: false,
          listing: false,
          onRetryList: () => {},
        }),
      ),
    ),
    {
      extraCss: headingFont,
      contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" },
    },
  );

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
    query.current = "account=groq";
    const page = await openQuota([account("groq", [["Requests / day", 84]], label)], 375);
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
});
