// @vitest-environment happy-dom
// Per-key pricing UI: the plan editor (fields, rates, how rates resolve, save / delete /
// errors), the key card's plan picker, Settings → Customer pricing, the Usage "By key"
// panel and the budget meter wording. Rendered for real in happy-dom; fetch is mocked.
import { createElement as h } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/app/(dashboard)/dashboard/profile/settings/useSettings", () => ({
  notify: () => toast,
}));
vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));
// Legacy .js JSX the app frame pulls in through "@/ui"; not under test here.
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { PlanEditor, PlanDialog, planSummary, usePricePlans } = await import(
  "@/ui/pricing/PricePlan"
);
const { KeyCard } = await import("@/app/(dashboard)/dashboard/endpoint/gatehouse/KeyCard");
const { PricePlans } = await import("@/app/(dashboard)/dashboard/profile/settings/PricePlans");
const { ByKey } = await import("@/app/(dashboard)/dashboard/usage/live/LiveTraffic");
const { breakdownPart } = await import("@/app/(dashboard)/dashboard/usage/live/useUsage");
const { BudgetDialog, BudgetMeter } = await import("@/ui/budget/Budget");
const { GlobalBudget } = await import("@/app/(dashboard)/dashboard/profile/settings/Budget");

let container;
let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  toast.success.mockClear();
  toast.error.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const render = (el) => act(async () => root.render(el));
const wait = (fn) =>
  vi.waitFor(async () => {
    await act(async () => {});
    fn();
  });
const all = (sel) => [...document.body.querySelectorAll(sel)];
// Button labels are followed by their icon's ligature name ("Save plansave").
const labelIs = (b, text) => {
  const t = b.textContent.trim();
  return t === text || (t.startsWith(text) && /^[a-z_]+$/.test(t.slice(text.length)));
};
const button = (text, scope = "") => all(`${scope} button`).find((b) => labelIs(b, text));
const addButton = (text) => all("button").find((b) => b.textContent.trim() === `add${text}`);
const byLabel = (label) => document.body.querySelector(`[aria-label="${label}"]`);
const openAlert = () => container.querySelector("[role=alert][data-open=true]");
const fieldInput = (label) =>
  all("label").find((l) => l.textContent.startsWith(label))?.querySelector("input");

async function type(input, value) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(input),
    "value",
  ).set;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const click = (el) => act(async () => el.click());
async function select(el, value) {
  await click(el);
  await click(document.querySelector(`[role=option][data-value="${value}"]`));
}

const PRO = {
  name: "Pro",
  markupPercent: 15,
  minFee: 0.002,
  rates: [{ model: "real/fake-1", input: 1, output: 2, cached: null }],
};

describe("planSummary", () => {
  it("describes markup, minimum fee and rates", () => {
    expect(planSummary({ name: "D", markupPercent: 0, minFee: null, rates: [] })).toBe("At cost");
    expect(planSummary(PRO)).toMatch(/^\+15% over cost · min \$0\.002 \/ request · 1 custom rate$/);
    expect(planSummary({ ...PRO, rates: [PRO.rates[0], PRO.rates[0]] })).toMatch(/2 custom rates/);
  });
});

describe("PlanEditor", () => {
  it("edits fields and rates, shows how rates resolve, and saves the parsed plan", async () => {
    const onSave = vi.fn(async () => {});
    await render(
      h(PlanEditor, {
        initial: PRO,
        resolved: { "real/fake-1": "Real upstream", "bare-1": null },
        saveLabel: "Save plan",
        onSave,
      }),
    );
    expect(document.body.textContent).toContain("Only via Real upstream");

    await type(fieldInput("Name"), "Pro 2");
    await type(fieldInput("Markup"), "25%");
    await type(fieldInput("Minimum"), "");
    await click(addButton("Add rate"));
    const models = all('input[aria-label="Model"]');
    expect(models).toHaveLength(2);
    await type(models[1], "bare-1");
    expect(document.body.textContent).toContain("Bare model id: any provider");
    const inputs = all('input[aria-label="input price per 1M"]');
    const outputs = all('input[aria-label="output price per 1M"]');
    await type(inputs[1], "$3");
    await type(outputs[1], "4");
    await click(addButton("Add rate"));
    await type(all('input[aria-label="Model"]')[2], "x/y");
    expect(document.body.textContent).toContain("Checked when saved");
    await click(byLabel("Remove x/y"));

    await click(button("Save plan"));
    expect(onSave).toHaveBeenCalledWith({
      name: "Pro 2",
      markupPercent: 25,
      minFee: null,
      rates: [
        { model: "real/fake-1", input: 1, output: 2, cached: null },
        { model: "bare-1", input: 3, output: 4, cached: null },
      ],
    });
  });

  it("shows the server's error, keeps a fixed name and has its one button below the form", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("Give the plan a name");
    });
    await render(
      h(PlanEditor, { initial: null, fixedName: "Default", saveLabel: "Save default plan", onSave }),
    );
    expect(fieldInput("Name")).toBeUndefined();
    const last = all("button").at(-1);
    expect(labelIs(last, "Save default plan")).toBe(true);
    expect(button("Cancel")).toBeUndefined();
    await click(last);
    expect(document.body.textContent).toContain("Give the plan a name");
    expect(onSave.mock.calls[0][0].name).toBe("Default");
  });
});

const MONTHLY = {
  enabled: true,
  period: "month",
  spendLimit: 10,
  tokenLimit: null,
  requestLimit: null,
  warnAt: [80],
  hardStop: false,
  contactEmail: "",
};

describe.each([
  {
    name: "PlanDialog",
    Dialog: PlanDialog,
    initial: PRO,
    field: "Name",
    edited: "Pro 2",
    save: "Save plan",
    remove: "Delete plan",
  },
  {
    name: "BudgetDialog",
    Dialog: BudgetDialog,
    initial: MONTHLY,
    field: "Spend limit",
    edited: "25",
    save: "Save budget",
    remove: "Remove budget",
  },
])("$name", ({ Dialog, initial, field, edited, save, remove }) => {
  const footer = () => document.querySelector("[role=dialog] > :last-child");
  const footerButtons = () => [...footer().querySelectorAll("button")];
  const dialog = (over) =>
    h(Dialog, { title: "Demo", initial, forKey: true, onClose: vi.fn(), onSave: vi.fn(), ...over });

  it.each([
    ["a new one", { initial: null }, ["Cancel", save]],
    ["one that stays", {}, ["Cancel", save]],
    ["one that can go", { onRemove: vi.fn() }, [remove, "Cancel", save]],
  ])("keeps the buttons of %s out of the scrolling form", async (_name, over, labels) => {
    await render(dialog(over));
    const buttons = footerButtons();
    expect(buttons).toHaveLength(labels.length);
    labels.forEach((label, i) => expect(labelIs(buttons[i], label)).toBe(true));
  });

  it.each([
    ["save", save, "onSave"],
    ["removal", remove, "onRemove"],
  ])("stays open after a failed %s, its message beside the buttons", async (_n, label, request) => {
    const onClose = vi.fn();
    const props = { onClose, onRemove: vi.fn() };
    props[request] = async () => {
      throw new Error("The server said no");
    };
    await render(dialog(props));
    await type(fieldInput(field), edited);
    await click(button(label));
    expect(footer().querySelector("[role=alert]").textContent).toContain("The server said no");
    expect(onClose).not.toHaveBeenCalled();
    expect(fieldInput(field).value).toBe(edited);
    await click(button("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["saves", save, "onSave", "onRemove"],
    ["is removed", remove, "onRemove", "onSave"],
  ])("can't be left or sent twice while it %s", async (_name, label, request, other) => {
    let answer;
    const onClose = vi.fn();
    const sent = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    const notSent = vi.fn();
    await render(dialog({ onClose, [request]: sent, [other]: notSent }));
    await click(button(label));
    for (const each of footerButtons()) await click(each);
    await click(byLabel("Close"));
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(sent).toHaveBeenCalledTimes(1);
    expect(notSent).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => answer());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes after a save or a delete", async () => {
    const onClose = vi.fn();
    const onSave = vi.fn(async () => {});
    const onRemove = vi.fn(async () => {});
    await render(dialog({ onClose, onSave, onRemove }));
    await click(button(save));
    expect(onSave).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    await click(button(remove));
    await wait(() => {
      expect(onRemove).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(2);
    });
  });
});

/** Fetch mock for the plan routes; records calls. */
function mockApi(list) {
  const calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init = {}) => {
      calls.push([String(url), init.method || "GET", init.body ? JSON.parse(init.body) : null]);
      const body = init.method === "POST" ? { id: "plan_new" } : init.method ? { ok: 1 } : list;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

describe("usePricePlans", () => {
  it("falls back to an empty list when loading fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 500 })),
    );
    const Probe = () => {
      const { list } = usePricePlans();
      return h("pre", null, JSON.stringify(list));
    };
    await render(h(Probe));
    await wait(() => {
      expect(JSON.parse(container.textContent)).toEqual({ plans: {}, keyPlans: {}, resolved: {} });
    });
  });

  it.each([
    ["creating", (pricing) => pricing.save(null, PRO), "Couldn't save the plan"],
    ["editing", (pricing) => pricing.save("plan_pro", PRO), "Couldn't save the plan"],
    ["deleting", (pricing) => pricing.remove("plan_pro"), "Couldn't delete the plan"],
    ["assigning", (pricing) => pricing.assign("k1", "plan_pro"), "Couldn't change the key's plan"],
  ])("names what failed when %s a plan gets no reason from the server", async (_, request, text) => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
    const failed = vi.fn();
    const Probe = () => {
      const pricing = usePricePlans();
      return h("button", { onClick: () => request(pricing).catch((e) => failed(e.message)) }, "Go");
    };
    await render(h(Probe));
    await click(button("Go"));
    await wait(() => expect(failed).toHaveBeenCalledWith(text));
  });
});

describe("KeyCard price plan", () => {
  const key = {
    id: "k1",
    name: "Acme",
    key: "sk-test-0000000000",
    isActive: true,
    createdAt: "2026-01-01T00:00:00Z",
    access: { restricted: false, allow: [] },
  };
  const plans = { default: { ...PRO, name: "Default", rates: [] }, plan_pro: PRO };
  const props = (over) => ({
    k: key,
    onActive: vi.fn(),
    onAccess: vi.fn(),
    onDelete: vi.fn(),
    confirm: vi.fn(),
    onBudgetSave: vi.fn(async () => {}),
    onBudgetRemove: vi.fn(async () => {}),
    plans,
    resolved: {},
    planId: "plan_pro",
    onPlanAssign: vi.fn(async () => {}),
    onPlanSave: vi.fn(async () => "plan_new"),
    ...over,
  });

  it("assigns a plan, edits the current one, and creates + assigns a new one", async () => {
    const p = props();
    await render(h(KeyCard, p));
    expect(document.body.textContent).toContain("+15% over cost");
    const picker = byLabel("Price plan for Acme");
    await select(picker, "default");
    expect(p.onPlanAssign).toHaveBeenCalledWith("default");

    await click(button("Edit plan"));
    expect(document.body.textContent).toContain('Plan "Pro"');
    await click(button("Save plan"));
    expect(p.onPlanSave).toHaveBeenCalledWith("plan_pro", expect.objectContaining({ name: "Pro" }));

    await select(picker, "__new");
    expect(document.body.textContent).toContain('New plan for "Acme"');
    await type(fieldInput("Name"), "Acme special");
    await click(button("Save plan"));
    await wait(() => {
      expect(p.onPlanSave).toHaveBeenLastCalledWith(
        null,
        expect.objectContaining({ name: "Acme special" }),
      );
      expect(p.onPlanAssign).toHaveBeenLastCalledWith("plan_new");
    });
  });

  it("says why a key couldn't change plan, and shows the plan it still has", async () => {
    const onPlanAssign = vi.fn().mockRejectedValueOnce(new Error("Couldn't change the key's plan"));
    await render(h(KeyCard, props({ onPlanAssign })));
    const picker = byLabel("Price plan for Acme");
    await select(picker, "default");
    expect(openAlert().textContent).toContain("Couldn't change the key's plan");
    expect(picker.textContent).toBe("Pro");
    await select(picker, "default");
    expect(onPlanAssign).toHaveBeenCalledTimes(2);
    expect(openAlert()).toBeNull();
  });

  it("takes no other plan change until the one under way has settled", async () => {
    const first = Promise.withResolvers();
    const onPlanAssign = vi.fn().mockReturnValueOnce(first.promise);
    await render(h(KeyCard, props({ onPlanAssign })));
    const picker = byLabel("Price plan for Acme");
    picker.focus();
    await select(picker, "default");
    await click(picker);
    expect(document.querySelector("[role=listbox]")).toBeNull();
    expect(picker.getAttribute("aria-busy")).toBe("true");
    expect(picker.disabled).toBe(false);
    expect(document.activeElement).toBe(picker);
    expect(button("Edit plan").disabled).toBe(true);
    await act(async () => first.reject(new Error("Couldn't change the key's plan")));
    expect(openAlert().textContent).toContain("Couldn't change the key's plan");
    expect(button("Edit plan").disabled).toBe(false);
    await select(picker, "default");
    expect(onPlanAssign).toHaveBeenCalledTimes(2);
  });

  it("creates a new plan once when the key can't move to it, and says so on the card", async () => {
    const p = props({ onPlanAssign: vi.fn().mockRejectedValue(new Error("Key not found")) });
    await render(h(KeyCard, p));
    await select(byLabel("Price plan for Acme"), "__new");
    await type(fieldInput("Name"), "Acme special");
    await click(button("Save plan"));
    await wait(() => expect(document.querySelector("[role=dialog]")).toBeNull());
    expect(openAlert().textContent).toContain("Key not found");
    expect(byLabel("Price plan for Acme").textContent).toBe("Pro");
    expect(p.onPlanSave).toHaveBeenCalledTimes(1);
  });

  it("edits the default plan under its fixed name, and waits while plans load", async () => {
    await render(h(KeyCard, props({ planId: "default" })));
    await click(button("Edit plan"));
    expect(document.body.textContent).toContain("Applies to every key without a plan");
    await render(h(KeyCard, props({ plans: null })));
    await click(byLabel("Price plan for Acme"));
    expect(document.querySelector("[role=listbox]")).toBeNull();
    expect(byLabel("Price plan for Acme").textContent).toBe("Loading options");
  });
});

describe("Settings → Customer pricing", () => {
  const list = {
    plans: { default: { name: "Default", markupPercent: 0, minFee: null, rates: [] }, plan_pro: PRO },
    keyPlans: { k1: "plan_pro", k2: "plan_pro" },
    resolved: { "real/fake-1": "Real upstream" },
  };

  it("saves the default plan, creates, edits and deletes named plans", async () => {
    const calls = mockApi(list);
    await render(h(PricePlans));
    await wait(() => expect(document.body.textContent).toContain("2 keys"));

    await type(fieldInput("Markup"), "20");
    await click(button("Save default plan"));
    await wait(() => expect(toast.success).toHaveBeenCalledWith("Default plan saved"));
    expect(calls).toContainEqual([
      "/api/pricing/plans/default",
      "PUT",
      { name: "Default", markupPercent: 20, minFee: null, rates: [] },
    ]);

    await click(button("New plan"));
    const dialog = document.body.querySelector("[role=dialog]");
    await type(dialog.querySelector("input"), "Starter");
    await click(button("Save plan", "[role=dialog]"));
    await wait(() => {
      expect(
        calls.some(([u, m, b]) => u === "/api/pricing/plans" && m === "POST" && b.name === "Starter"),
      ).toBe(true);
    });

    await click(button("Edit"));
    await click(button("Save plan", "[role=dialog]"));
    await wait(() => {
      expect(calls.some(([u, m]) => u === "/api/pricing/plans/plan_pro" && m === "PUT")).toBe(true);
    });

    await click(button("Delete"));
    expect(document.body.textContent).toContain("2 keys move to the default plan");
    await click(button("Delete plan", "[role=alertdialog]"));
    await wait(() => expect(toast.success).toHaveBeenCalledWith("Plan deleted"));
    expect(calls.some(([u, m]) => u === "/api/pricing/plans/plan_pro" && m === "DELETE")).toBe(
      true,
    );
  });

  it("keeps a plan that couldn't be deleted, and says why beside it", async () => {
    const deleteReply = vi
      .fn(() => Response.json({}))
      .mockReturnValueOnce(new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", async (_url, init) =>
      init?.method === "DELETE" ? deleteReply() : Response.json(list),
    );
    await render(h(PricePlans));
    await wait(() => expect(button("Delete")).toBeDefined());
    await click(button("Delete"));
    await click(button("Delete plan", "[role=alertdialog]"));
    await wait(() => expect(document.querySelector("[role=alertdialog]")).toBeNull());
    expect(openAlert().textContent).toContain("Couldn't delete the plan");
    expect(openAlert().parentElement.textContent).toContain("Pro");
    expect(toast.success).not.toHaveBeenCalled();
    await click(button("Delete"));
    await click(button("Delete plan", "[role=alertdialog]"));
    expect(openAlert()).toBeNull();
  });

  it("says when there are no named plans", async () => {
    mockApi({ plans: { default: list.plans.default }, keyPlans: {}, resolved: {} });
    await render(h(PricePlans));
    await wait(() => expect(document.body.textContent).toContain("No plans yet."));
  });
});

describe("a key's budget", () => {
  it("is saved with every field as it was filled in", async () => {
    const onSave = vi.fn();
    const props = { title: "Demo", initial: null, forKey: true, onClose: vi.fn(), onSave };
    await render(h(BudgetDialog, props));
    await click(all("[role=radio]").find((el) => el.textContent.includes("Daily")));
    await type(fieldInput("Spend limit"), "$1,250.50");
    await type(fieldInput("Token limit"), "2000");
    await type(fieldInput("Request limit"), "30");
    await type(fieldInput("Warn at"), "50%, 90");
    await type(fieldInput("Customer email"), " billing@example.com ");
    await click(byLabel("Hard stop"));
    await click(byLabel("Budget enforced"));
    await click(button("Save budget"));
    expect(onSave).toHaveBeenCalledWith({
      enabled: false,
      period: "day",
      spendLimit: 1250.5,
      tokenLimit: 2000,
      requestLimit: 30,
      warnAt: [50, 90],
      hardStop: true,
      contactEmail: "billing@example.com",
    });
  });
});

describe("Settings → Budget", () => {
  it("keeps its own two buttons, and says when the budget couldn't be removed", async () => {
    const status = { spend: 0, tokens: 0, requests: 0, ratio: 0, state: "ok", resetsAt: 0 };
    vi.stubGlobal("fetch", async (_url, init) =>
      init?.method === "DELETE"
        ? new Response(null, { status: 500 })
        : Response.json({ global: { budget: MONTHLY, status }, keys: {} }),
    );
    await render(h(GlobalBudget));
    await wait(() => expect(button("Save budget")).toBeDefined());
    const buttons = all("button").slice(-2);
    expect(labelIs(buttons[0], "Save budget")).toBe(true);
    expect(labelIs(buttons[1], "Remove budget")).toBe(true);
    expect(button("Cancel")).toBeUndefined();
    await click(button("Remove budget"));
    await wait(() =>
      expect(document.body.textContent).toContain("Couldn't remove the budget"),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("Usage → By key", () => {
  it("reads the breakdown's key rows, summing tokens per model", () => {
    const part = breakdownPart({
      models: [{ model: "m1", requests: 2, promptTokens: 10, completionTokens: 5, cost: 1 }],
      keys: [{ key: "id:k1", name: "Acme", requests: 3, cost: 2, charge: 3 }],
    });
    expect(part.byModel).toEqual([{ model: "m1", requests: 2, tokens: 15, cost: 1, credits: 0 }]);
    expect(part.byKey).toEqual([{ key: "id:k1", name: "Acme", requests: 3, cost: 2, charge: 3 }]);
  });

  it("toggles a key as the drill-down filter", async () => {
    const onSelect = vi.fn();
    const rows = [{ key: "id:k1", name: "Acme", requests: 1, cost: 1, charge: 2 }];
    const row = () => all("button[aria-pressed]").find((b) => b.textContent.startsWith("Acme"));
    await render(h(ByKey, { rows, selected: null, onSelect }));
    expect(row().getAttribute("aria-pressed")).toBe("false");
    await click(row());
    expect(onSelect).toHaveBeenLastCalledWith("id:k1");
    await render(h(ByKey, { rows, selected: "id:k1", onSelect }));
    expect(row().getAttribute("aria-pressed")).toBe("true");
    await click(row());
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("shows charged, cost and margin (negative in red) and expands past five keys", async () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({
      key: `k${i}`,
      name: `Key ${i}`,
      requests: 1,
      cost: 2,
      charge: i === 0 ? 1 : 3,
    }));
    await render(h(ByKey, { rows, selected: null, onSelect: () => {} }));
    expect(document.body.textContent).toContain("−$1.00");
    expect(document.body.textContent).not.toContain("Key 5");
    await click(button("All 6 keys"));
    expect(document.body.textContent).toContain("Key 5");
    await click(button("Show less"));
    expect(document.body.textContent).not.toContain("Key 5");
  });
});

describe("budget meter", () => {
  it("measures a key's limit on what it was charged", async () => {
    await render(
      h(BudgetMeter, {
        entry: {
          budget: { enabled: true, period: "month", spendLimit: 10, tokenLimit: null, requestLimit: null, warnAt: [], hardStop: false, contactEmail: "" },
          status: {
            periodStart: "2026-10-01T00:00:00Z",
            resetsAt: "2026-11-01T00:00:00Z",
            cost: 2,
            charge: 4,
            spend: 4,
            spendBasis: "charge",
            tokens: 0,
            requests: 1,
            ratio: 0.4,
            state: "ok",
            blocked: false,
          },
        },
      }),
    );
    expect(document.body.textContent).toMatch(/\$4\.00 of \$10\.00 charged/);
  });
});
