import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { QuotaWorkbench } from "@/app/(dashboard)/dashboard/quota/workbench/QuotaWorkbench";
import { FrameSlotsProvider } from "@/ui/frame/slots";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const h = React.createElement;
const HOUR = 3_600_000;

const account = (provider, limits) => {
  const windows = limits.map(([name, remaining]) => ({ key: name, name, remaining }));
  return {
    id: provider,
    provider,
    label: `Demo ${provider}`,
    authType: "apikey",
    isActive: true,
    windows,
    hidden: [],
    loading: false,
    worst: Math.min(...windows.map((w) => w.remaining)),
    status: "ok",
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

describe("Quota's account list in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([375, 1440])("shows every limit's name and percentage whole at %i", async (width) => {
    const page = await ui.openPage(
      renderToStaticMarkup(
        h(
          FrameSlotsProvider,
          null,
          h(QuotaWorkbench, { accounts, actions: {}, onRefreshAll: async () => {} }),
        ),
      ),
      { contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" } },
    );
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
});
