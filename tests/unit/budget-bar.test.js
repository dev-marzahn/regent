// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { BudgetMeter } from "@/ui/budget/Budget";
import { CustomerView } from "@/ui/customer/CustomerView";

const ANNOUNCEMENT_MS = 4000;
const RESETS_AT = "2027-01-01T00:00:00Z";
const SPEND_OF_50 = { spendLimit: 50, tokenLimit: null, requestLimit: null };
const ALL_LIMITS = { spendLimit: 10, tokenLimit: 1000, requestLimit: 10 };
const NO_USE = { spend: 0, tokens: 0, requests: 0 };
const ON_TRACK = { state: "ok", blocked: false };
const NEAR_LIMIT = { state: "warning", blocked: false };
const OVER = { state: "over", blocked: false };
const BLOCKED = { state: "over", blocked: true };

let host;
let root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.documentElement.style.setProperty("--motion-snackbar-timeout", `${ANNOUNCEMENT_MS}ms`);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.documentElement.removeAttribute("style");
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const showMeter = ({ budget, use, standing = ON_TRACK, unpricedModels, keyName }) =>
  act(async () =>
    root.render(
      h(BudgetMeter, {
        keyName,
        entry: {
          budget: { enabled: true, period: "month", ...SPEND_OF_50, ...budget },
          status: { ...NO_USE, ...use, ...standing, resetsAt: RESETS_AT, unpricedModels },
        },
      }),
    ),
  );

async function showCustomerPage({ budget, use, standing = ON_TRACK }) {
  sessionStorage.setItem("regent.customerKey", "sk-demo");
  vi.stubGlobal("fetch", async () =>
    Response.json({
      key: { name: "Acme" },
      period: { period: "month", ...NO_USE, ...use, resetsAt: RESETS_AT },
      budget: { enabled: true, period: "month", ...SPEND_OF_50, ...budget, ...standing },
      daily: [],
      byModel: [],
      recent: [],
    }),
  );
  await act(async () => root.render(h(CustomerView)));
  await act(async () => vi.runAllTimersAsync());
}

const bar = () => host.querySelector("[role=progressbar]");
const visibleWords = () => bar().parentElement.querySelector("[aria-hidden]").textContent;
const spokenValue = () => bar().getAttribute("aria-valuetext");
const spokenName = () =>
  bar()
    .getAttribute("aria-labelledby")
    .split(" ")
    .map((id) => document.getElementById(id).textContent)
    .join(" ");
const announced = () => host.querySelector("[aria-live=polite]").textContent;

describe.each([
  ["the dashboard", showMeter],
  ["the customer's page", showCustomerPage],
])("a budget's bar on %s", (_place, show) => {
  it.each([
    { spend: 0.1, standing: ON_TRACK, percentage: "Under 1%", word: "On track" },
    { spend: 21, standing: ON_TRACK, percentage: "42%", word: "On track" },
    { spend: 41, standing: NEAR_LIMIT, percentage: "82%", word: "Near the limit" },
    { spend: 49.8, standing: NEAR_LIMIT, percentage: "99%", word: "Near the limit" },
    { spend: 50, standing: OVER, percentage: "100%", word: "Limit reached" },
    { spend: 62, standing: OVER, percentage: "124%", word: "Over the limit" },
    { spend: 50, standing: BLOCKED, percentage: "100%", word: "Blocked" },
    { spend: 52, standing: BLOCKED, percentage: "104%", word: "Blocked" },
  ])("shows and speaks $percentage, $word", async ({ spend, standing, percentage, word }) => {
    await show({ use: { spend }, standing });
    expect(visibleWords()).toBe(`Spend this month${percentage} · ${word}`);
    expect(spokenValue()).toBe(`${percentage}, ${word}`);
  });
});

describe("the limit a budget's bar names", () => {
  it.each([
    ["the one furthest along", ALL_LIMITS, { spend: 1, tokens: 900, requests: 2 }, "Tokens"],
    ["the first on a tie", ALL_LIMITS, { spend: 1, tokens: 500, requests: 5 }, "Tokens"],
    [
      "the only one set, before any use",
      { spendLimit: null, tokenLimit: null, requestLimit: 10 },
      NO_USE,
      "Requests",
    ],
  ])("is %s", async (_, limits, use, name) => {
    await showMeter({ budget: { ...limits, period: "day" }, use });
    expect(spokenName()).toBe(`${name} today`);
  });

  it("is the one whose amounts stand below the bar", async () => {
    await showMeter({ budget: ALL_LIMITS, use: { spend: 1, tokens: 900, requests: 2 } });
    expect(host.textContent).toContain("900 of 1,000 tokens");
    expect(host.textContent).not.toContain("$");
  });

  it.each([
    [900, "Tokens this month90% · Near the limit"],
    [1000, "Tokens this month100% · Limit reached"],
    [1100, "Tokens this month110% · Over the limit"],
  ])("gives the customer's bar its share at %d tokens", async (tokens, words) => {
    await showCustomerPage({
      budget: ALL_LIMITS,
      use: { spend: 4, tokens, requests: 2 },
      standing: { ...NEAR_LIMIT, ratio: 0.4 },
    });
    expect(visibleWords()).toBe(words);
  });
});

it("names the key to a screen reader only", async () => {
  await showMeter({ keyName: "Acme", use: { spend: 21 } });
  expect(spokenName()).toBe("Acme, Spend this month");
  expect(visibleWords()).toBe("Spend this month42% · On track");

  await showMeter({ keyName: "Acme", use: { spend: 41 }, standing: NEAR_LIMIT });
  expect(announced()).toBe("Acme, Spend this month, Near the limit");
});

it("keeps the bar's word and the unpriced models of a paused budget", async () => {
  await showMeter({
    budget: { enabled: false },
    use: { spend: 41 },
    standing: NEAR_LIMIT,
    unpricedModels: ["demo/model-a"],
  });
  expect(visibleWords()).toContain("82% · Near the limit");
  expect(host.textContent).toContain("Paused: not enforced");
  expect(host.textContent).not.toContain("Resets");
  expect(host.querySelector("[role=status]").textContent).toContain("demo/model-a");
});

it("lists only the token and request limits below the customer's bar", async () => {
  await showCustomerPage({
    budget: { tokenLimit: 2000, requestLimit: 10 },
    use: { spend: 52, tokens: 900, requests: 2 },
    standing: BLOCKED,
  });
  const belowBar = bar().parentElement.nextElementSibling.textContent;
  expect(belowBar).toBe("900 of 2,000 tokens · 2 of 10 requestsResets 1 Jan, 00:00 UTC");
  expect(host.textContent).toContain("New requests are refused until the budget resets.");
});
