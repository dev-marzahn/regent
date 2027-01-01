// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { act, createElement as h, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { QuotaWorkbench } from "@/app/(dashboard)/dashboard/quota/workbench/QuotaWorkbench";
import { FrameSlotsProvider } from "@/ui/frame/slots";

const NOW = new Date("2026-12-29T12:00:00Z").getTime();
const MINUTE = 60_000;
const inMinutes = (minutes) => new Date(NOW + minutes * MINUTE).toISOString();

const limit = (name, remaining, minutes, facts) => ({
  key: name,
  name,
  remaining,
  resetAt: minutes === undefined ? null : inMinutes(minutes),
  ...facts,
});

const account = (id, provider, label, windows, facts) => ({
  id,
  provider,
  label,
  authType: "oauth",
  isActive: true,
  windows,
  hidden: [],
  loading: false,
  unread: false,
  worst: 50,
  status: "ok",
  sortStatus: "ok",
  nextReset: null,
  ...facts,
});

const ada = account("ada", "claude", "ada@example.com", [
  limit("session (5h)", 36, 125),
  limit("weekly (7d)", 59, 600),
]);
const grace = account("grace", "claude", "grace@example.com", [limit("session (5h)", 3, 126)]);
const solo = account("solo", "groq", "Demo Groq", [limit("Requests / day", 84, 500)]);
const demoAccounts = [ada, grace, solo];

let host;
let root;
let showAccounts;
let goTo;

function Quota({ search, firstAccounts }) {
  const [params, setParams] = useState(() => new URLSearchParams(search));
  const [accounts, setAccounts] = useState(firstAccounts);
  useEffect(() => {
    showAccounts = setAccounts;
    goTo = (next) => setParams(new URLSearchParams(next));
  }, []);
  const [router] = useState(() => {
    const go = (href) => setParams(new URLSearchParams(href.split("?")[1]));
    return { push: go, replace: go };
  });
  return h(
    AppRouterContext.Provider,
    { value: router },
    h(
      SearchParamsContext.Provider,
      { value: params },
      h(
        FrameSlotsProvider,
        null,
        h(QuotaWorkbench, {
          accounts,
          actions: { autoPingFor: () => ({}) },
          onRefreshAll: async () => {},
          listFailed: false,
          listing: false,
          onRetryList: () => {},
        }),
      ),
    ),
  );
}

const show = (search, firstAccounts = demoAccounts) =>
  act(async () => root.render(h(Quota, { search, firstAccounts })));

const textOf = (id) => document.getElementById(id).textContent;
const nameOf = (button) => textOf(button.getAttribute("aria-labelledby"));
const targets = () => [...document.querySelectorAll("main button[aria-describedby]")];
const target = (name) => targets().find((button) => nameOf(button) === name);
const rows = () => [...document.querySelectorAll("[role=menuitem]")];
const rowTexts = () =>
  rows().map((row) =>
    [...row.querySelectorAll("span, bdi")]
      .filter((el) => !el.children.length)
      .map((el) => el.textContent),
  );
const press = (element) => act(async () => element.click());
const pressKey = (key) =>
  act(async () =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    ),
  );
const openedAccount = () => document.querySelector("main h1").textContent;
const expectOpenedWithFocus = (label) => {
  expect(document.activeElement.tagName).toBe("H1");
  expect(document.activeElement.textContent).toBe(label);
};

const TIMELINE = "Resets in the next 24 hours";
const SESSION_BAR = "Claude Code, Session · 5h";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Quota's reset timeline", () => {
  it("lists every reset on the overview, those that share a dot too, soonest first", async () => {
    await show("");
    await press(target(TIMELINE));
    expect(rowTexts()).toEqual([
      ["ada@example.com", "Claude Code · Session · 5h · 36% left", "↻ 2h 5m"],
      ["grace@example.com", "Claude Code · Session · 5h · 3% left", "↻ 2h 6m"],
      ["Demo Groq", "Groq · Requests / day · 84% left", "↻ 8h 20m"],
      ["ada@example.com", "Claude Code · Weekly · 7d · 59% left", "↻ 10h 0m"],
    ]);
    await press(rows()[1]);
    expect(rows()).toEqual([]);
    expectOpenedWithFocus("grace@example.com");
  });

  it("leaves the provider out of the rows on an open provider", async () => {
    await show("provider=claude");
    await press(target(TIMELINE));
    expect(rowTexts()[1]).toEqual(["grace@example.com", "Session · 5h · 3% left", "↻ 2h 6m"]);
    await press(rows()[1]);
    expectOpenedWithFocus("grace@example.com");
  });

  it("opens the account at once when every reset is that account's", async () => {
    await show("", [ada]);
    const strip = target(`${TIMELINE}: open ada@example.com`);
    expect(strip.hasAttribute("aria-haspopup")).toBe(false);
    await press(strip);
    expect(rows()).toEqual([]);
    expectOpenedWithFocus("ada@example.com");
  });

  it.each([
    ["the account is already open", "account=ada", [ada]],
    ["nothing resets", "", [{ ...ada, windows: [] }]],
  ])("is no target when %s", async (_, search, accounts) => {
    await show(search, accounts);
    expect(targets()).toEqual([]);
  });

  it("is described by the line under its title", async () => {
    await show("");
    expect(textOf(target(TIMELINE).getAttribute("aria-describedby"))).toBe(
      "4 resets in the next 24 hours · next: ada@example.com session · 5h in 2h 5m",
    );
  });
});

describe("Quota's limit bars", () => {
  it.each(["", "provider=claude"])("open an account from their list at ?%s", async (search) => {
    await show(search);
    const bar = target(SESSION_BAR);
    expect(bar.getAttribute("aria-haspopup")).toBe("menu");
    expect(textOf(bar.getAttribute("aria-describedby"))).toBe(
      "1 of 2 usable · 0.4 accounts’ worth · ↻ 2h 5m",
    );
    await press(bar);
    expect(rowTexts()).toEqual([
      ["ada@example.com", "36% left", "↻ 2h 5m"],
      ["grace@example.com", "3% left", "↻ 2h 6m"],
    ]);
    await press(rows()[0]);
    expectOpenedWithFocus("ada@example.com");
  });

  it("open their only account at once", async () => {
    await show("");
    const bar = target("Groq, Requests / day: open Demo Groq, 84% left");
    expect(bar.hasAttribute("aria-haspopup")).toBe(false);
    await press(bar);
    expectOpenedWithFocus("Demo Groq");
  });

  it("leave the provider to the card's header", async () => {
    await show("");
    const header = [...document.querySelectorAll("main button")].find((button) =>
      button.textContent.startsWith("Claude Code2"),
    );
    await press(header);
    expect(openedAccount()).toBe("Claude Code");
  });

  it("say an amount is left, but not that no limit or an unknown one is", async () => {
    const credits = (id, facts) =>
      account(id, "deepseek", id, [limit("Balance", null, undefined, facts)]);
    await show("", [
      credits("paid", { credit: { amount: 4.5, currency: "USD" } }),
      credits("free", { unlimited: true }),
      credits("unknown"),
    ]);
    await press(target("DeepSeek, Balance"));
    expect(rowTexts()).toEqual([
      ["free", "Unlimited"],
      ["paid", "$4.50 left"],
      ["unknown", "—"],
    ]);
  });
});

describe("an open list of Quota's accounts", () => {
  it("keeps its rows while only the times count on, and is up to date when opened again", async () => {
    await show("");
    await press(target(SESSION_BAR));
    const spent = { ...ada, windows: [limit("session (5h)", 1, 125)] };
    await act(async () => showAccounts([{ ...grace, worst: 3 }, spent, solo]));
    await act(async () => vi.advanceTimersByTime(5 * MINUTE));
    expect(rowTexts()).toEqual([
      ["ada@example.com", "36% left", "↻ 2h 0m"],
      ["grace@example.com", "3% left", "↻ 2h 1m"],
    ]);
    await press(target(SESSION_BAR));
    expect(rows()).toEqual([]);
    await press(target(SESSION_BAR));
    expect(rowTexts()).toEqual([
      ["grace@example.com", "3% left", "↻ 2h 1m"],
      ["ada@example.com", "1% left", "↻ 2h 0m"],
    ]);
  });

  const everyClaudeAccount = (facts) => [{ ...ada, ...facts }, { ...grace, ...facts }, solo];
  const refreshesThatDropTheBar = [
    ["every account fails", everyClaudeAccount({ error: "Couldn't read quota (500)" })],
    ["no account reports the limit", everyClaudeAccount({ windows: [ada.windows[1]] })],
    ["no account reports any limit", everyClaudeAccount({ windows: [], loading: true })],
    ["every account is turned off", everyClaudeAccount({ isActive: false })],
    ["the provider is gone", [solo]],
  ];
  describe.each(["", "provider=claude"])("at ?%s", (search) => {
    it.each(refreshesThatDropTheBar)("stays with its focus when %s", async (_, refreshed) => {
      await show(search);
      await press(target(SESSION_BAR));
      const listed = rowTexts();
      await act(async () => showAccounts(refreshed));
      expect(rowTexts()).toEqual(listed);
      expect(document.activeElement).toBe(rows()[0]);
      await pressKey("Escape");
      expect(rows()).toEqual([]);
      expect(target(SESSION_BAR)).toBeUndefined();
    });
  });

  it("no longer holds the page back once another view replaces it", async () => {
    await show("");
    await press(target(SESSION_BAR));
    await act(async () => goTo("account=ada"));
    await act(async () => showAccounts([{ ...ada, label: "renamed@example.com" }, grace, solo]));
    expect(openedAccount()).toBe("renamed@example.com");
  });

  it("keeps the row of a limit that has reset", async () => {
    await show("");
    await press(target(TIMELINE));
    vi.setSystemTime(NOW + 130 * MINUTE);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(rows()).toHaveLength(4);
  });

  it("stays when its other accounts go, and the closed bar then stops being a menu button", async () => {
    await show("");
    const bar = target(SESSION_BAR);
    await press(bar);
    await act(async () => showAccounts([ada, solo]));
    expect(rows()).toHaveLength(2);
    await pressKey("Escape");
    expect(document.activeElement).toBe(bar);
    expect(nameOf(bar)).toBe(`${SESSION_BAR}: open ada@example.com, 36% left`);
    expect(bar.hasAttribute("aria-haspopup")).toBe(false);
    expect(bar.hasAttribute("aria-expanded")).toBe(false);
  });

  it.each([
    ["ArrowDown", "ada@example.com"],
    ["ArrowUp", "grace@example.com"],
  ])("opens with %s on %s and leaves the selection alone", async (key, label) => {
    await show("");
    target(SESSION_BAR).focus();
    await pressKey(key);
    expect(document.activeElement.textContent).toContain(label);
    expect(openedAccount()).toBe("Quota");
  });
});

describe("the arrow keys on a target without a list", () => {
  it("move the selection in the account list", async () => {
    await show("");
    target("Groq, Requests / day: open Demo Groq, 84% left").focus();
    await pressKey("ArrowDown");
    expect(openedAccount()).toBe("Claude Code");
  });
});

describe("a pointer over a piece of a limit bar", () => {
  const looks = () =>
    [...target(SESSION_BAR).querySelectorAll("[title]")].map((piece) => piece.className);
  const enterPiece = (pointerType) =>
    act(async () =>
      target(SESSION_BAR)
        .querySelector("[title^='ada']")
        .dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType })),
    );

  it("marks its account for a mouse, and leaves no mark behind for a finger", async () => {
    await show("");
    const [adaAtRest, graceAtRest] = looks();
    await enterPiece("touch");
    expect(looks()).toEqual([adaAtRest, graceAtRest]);
    await enterPiece("mouse");
    const [adaMarked, graceBesideIt] = looks();
    expect(adaMarked).toBe(adaAtRest);
    expect(graceBesideIt).not.toBe(graceAtRest);
  });
});
