// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { ComboDetail } = await import("@/app/(dashboard)/dashboard/combos/workbench/ComboDetail");

const FAILED = "Couldn’t load your accounts, so only the free routers are listed.";
const FREE_ROUTER = "oc/jev-1.13-free";
const ACCOUNT_ROUTER = "ollama/clef";

const refused = async () => new Response("{}", { status: 500 });
const unreachable = async () => {
  throw new TypeError("Failed to fetch");
};
const accounts = (connections) => async () => Response.json({ connections });

const COMBO = { id: "c1", name: "demo", kind: "llm", models: ["openai/gpt-demo"] };

let fetchAccounts;
let setSettings;
let container;
let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fetchAccounts = vi.fn();
  vi.stubGlobal("fetch", fetchAccounts);
  setSettings = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const openCombo = (settings = {}, strategy = "smart") =>
  act(async () =>
    root.render(
      h(ComboDetail, {
        combo: COMBO,
        api: {
          strategyOf: () => strategy,
          settingsFor: () => settings,
          readiness: {},
          setSettings,
        },
        onBack: () => {},
        onRename: () => {},
      }),
    ),
  );

const note = () => container.querySelector('[role="alert"][data-open="true"]');
const picker = () => container.querySelector("[data-model-picker]");
const retry = () =>
  [...container.querySelectorAll("button")].find((b) => b.textContent.startsWith("Retry"));
const click = (el) => act(async () => el.click());
const options = () => [...document.querySelectorAll("[role=option]")];
const option = (id) => options().find((o) => o.textContent.includes(id));

describe("a smart combo's router choice", () => {
  it.each([
    ["answers with an error", refused],
    ["can't be reached", unreachable],
    ["answers without a list", async () => Response.json({})],
    ["answers with something other than a list", accounts({})],
  ])("says the accounts couldn't be loaded when the server %s", async (_case, answer) => {
    fetchAccounts.mockImplementation(answer);
    await openCombo();

    expect(note().textContent).toContain(FAILED);
    expect(picker().textContent).toContain("Choose");
    expect(container.textContent).not.toContain("No System One account");

    await click(picker());
    expect(option(ACCOUNT_ROUTER)).toBeUndefined();
    await click(option(FREE_ROUTER));
    expect(setSettings).toHaveBeenCalledWith(COMBO, { routerModel: FREE_ROUTER });
  });

  it("stays busy while Retry loads, and drops the note only once a load succeeds", async () => {
    fetchAccounts.mockImplementation(refused);
    await openCombo();

    fetchAccounts.mockImplementation(accounts(undefined));
    await click(retry());
    expect(note()).not.toBeNull();
    expect(retry().getAttribute("aria-busy")).toBeNull();

    const answer = Promise.withResolvers();
    fetchAccounts.mockReturnValue(answer.promise);
    await click(retry());
    expect(retry().getAttribute("aria-busy")).toBe("true");
    expect(note()).not.toBeNull();

    await act(async () =>
      answer.resolve(Response.json({ connections: [{ provider: "ollama", isActive: true }] })),
    );
    expect(note()).toBeNull();
    await click(picker());
    expect(option(ACCOUNT_ROUTER)).toBeDefined();
  });

  it("is busy while switching back to the smart strategy loads again", async () => {
    fetchAccounts.mockImplementation(refused);
    await openCombo();

    const answer = Promise.withResolvers();
    fetchAccounts.mockReturnValue(answer.promise);
    await openCombo({}, "fallback");
    await openCombo();
    expect(fetchAccounts).toHaveBeenCalledTimes(2);
    expect(retry().getAttribute("aria-busy")).toBe("true");

    await act(async () => answer.resolve(Response.json({ connections: [] })));
    expect(note()).toBeNull();
  });

  it("keeps a chosen router that a failed load no longer lists", async () => {
    fetchAccounts.mockImplementation(refused);
    await openCombo({ routerModel: ACCOUNT_ROUTER });

    expect(note()).not.toBeNull();
    expect(container.textContent).toContain(ACCOUNT_ROUTER);
    expect(setSettings).not.toHaveBeenCalled();
  });

  it("offers the free routers without a note when no account is connected", async () => {
    fetchAccounts.mockImplementation(accounts([]));
    await openCombo();

    expect(note()).toBeNull();
    expect(picker().textContent).toContain("Choose");
    await click(picker());
    expect(option(FREE_ROUTER)).toBeDefined();
    expect(option(ACCOUNT_ROUTER)).toBeUndefined();
  });
});
