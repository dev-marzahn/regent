// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement as h, useSyncExternalStore } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CombosWorkbench } from "@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench";
import { MediaComboDetail } from "@/app/(dashboard)/dashboard/media-providers/workbench/MediaComboDetail";
import { kindById } from "@/app/(dashboard)/dashboard/media-providers/workbench/model";
import { getRotatedModels, resetComboRotation } from "open-sse/services/combo.js";
import { clickedPage } from "./helpers/clickedPage.js";

const nav = vi.hoisted(() => {
  const listeners = new Set();
  const go = (url) => {
    nav.search = new URL(url, "http://localhost").search;
    for (const listener of listeners) listener();
  };
  const nav = {
    search: "",
    router: { push: go, replace: go },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return nav;
});
vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/dashboard/combos",
  useSearchParams: () => new URLSearchParams(useSyncExternalStore(nav.subscribe, () => nav.search)),
}));

const page = clickedPage();
const originalDataDir = process.env.DATA_DIR;
let dataDir;
let db;
let handlers;
let holds;
let running;
let ids;

const DOOMED = { fallbackStrategy: "fusion", judgeModel: "openai/gpt-judge" };
const KEPT = { fallbackStrategy: "round-robin", stickAfterFallback: true };

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-combo-routing-"));
  process.env.DATA_DIR = dataDir;
  delete global._dbAdapter;
  db = await import("@/lib/db/index.js");
  handlers = [
    [/^\/api\/combos$/, await import("@/app/api/combos/route.js")],
    [/^\/api\/combos\/([^/]+)\/routing$/, await import("@/app/api/combos/[id]/routing/route.js")],
    [/^\/api\/combos\/(?!readiness$)([^/]+)$/, await import("@/app/api/combos/[id]/route.js")],
    [/^\/api\/settings$/, await import("@/app/api/settings/route.js")],
  ];
});

afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

async function send(url, init = {}) {
  const [pattern, route] = handlers.find(([known]) => known.test(url)) ?? [];
  if (!route) return Response.json({});
  const id = pattern.exec(url)[1];
  const request = new Request(`http://localhost${url}`, init);
  return route[request.method](request, { params: Promise.resolve({ id }) });
}

const patchRouting = (id, patch) =>
  send(`/api/combos/${id}/routing`, { method: "PATCH", body: JSON.stringify(patch) });
const storedRouting = async () => (await db.getSettings()).comboStrategies;

function hold(method) {
  const held = { arrived: false };
  held.released = new Promise((resolve) => (held.release = resolve));
  holds.set(method, held);
  return {
    arrival: () => page.settle(() => expect(held.arrived).toBe(true)),
    release: held.release,
  };
}

async function answer(url, init) {
  const held = holds.get(init?.method);
  holds.delete(init?.method);
  if (held) held.arrived = true;
  const refusal = await held?.released;
  return refusal ?? send(url, init);
}

const allAnswered = () => page.settle(() => expect(running).toBe(0));

beforeEach(async () => {
  nav.search = "";
  holds = new Map();
  running = 0;
  for (const { id } of await db.getCombos()) await db.deleteCombo(id);
  const doomed = await db.createCombo({ name: "doomed" });
  const kept = await db.createCombo({ name: "kept" });
  ids = { doomed: doomed.id, kept: kept.id };
  await db.updateSettings({ comboStrategies: { doomed: DOOMED, kept: KEPT } });
  vi.stubGlobal("fetch", async (url, init) => {
    running++;
    return answer(String(url), init).finally(() => running--);
  });
});

const found = (selector, text = "") =>
  page.settle(() => {
    const match = [...document.querySelectorAll(selector)].find((el) =>
      el.textContent.includes(text),
    );
    expect(match, `${selector} ${text}`).toBeTruthy();
    return match;
  });
const row = (name) => document.querySelector(`[data-id="${name}"]`);

async function openMenu(item) {
  await page.press(await found("[data-detail-pane] [aria-label=More]"));
  await page.press(await found("[role=menuitem]", item));
}

async function deleteDoomed() {
  nav.search = "combo=doomed";
  await page.render(h(CombosWorkbench));
  await openMenu("Delete");
  await page.press(await found("[role=alertdialog] button", "Delete"));
}

async function openKept() {
  await page.press(await found("[data-id=kept]"));
  await found("[data-detail-pane] h1", "kept");
}

const CHANGES = {
  "changes another combo's routing": {
    method: "PATCH",
    change: async () => page.press(await found("[data-detail-pane] [aria-label='Ask all']")),
    routing: { kept: { ...KEPT, fallbackStrategy: "fusion" } },
  },
  "renames another combo": {
    method: "PUT",
    change: async () => {
      await openMenu("Rename");
      await page.type(await found("[role=dialog] input"), "renamed");
      await page.press(await found("[role=dialog] button", "Rename"));
    },
    routing: { renamed: KEPT },
  },
};

describe("deleting a combo while the user", () => {
  describe.each(Object.entries(CHANGES))("%s", (_name, { method, change, routing }) => {
    it("keeps the change when the delete finishes last", async () => {
      const deleting = hold("DELETE");
      await deleteDoomed();
      await deleting.arrival();
      await openKept();
      await change();
      await page.settle(() => expect(running).toBe(1));
      deleting.release();
      await page.settle(() => expect(row("doomed")).toBeNull());
      await allAnswered();
      expect(await storedRouting()).toEqual(routing);
    });

    it("doesn't bring the deleted settings back when the change finishes last", async () => {
      const deleting = hold("DELETE");
      const changing = hold(method);
      await deleteDoomed();
      await deleting.arrival();
      await openKept();
      await change();
      await changing.arrival();
      deleting.release();
      await page.settle(() => expect(row("doomed")).toBeNull());
      changing.release();
      await allAnswered();
      expect(await storedRouting()).toEqual(routing);
    });
  });
});

describe("DELETE /api/combos/[id]", () => {
  const remove = (id) => send(`/api/combos/${id}`, { method: "DELETE" });

  it("lets a new combo of the same name start without the old settings", async () => {
    expect((await remove(ids.doomed)).status).toBe(200);
    await db.createCombo({ name: "doomed" });
    expect(await storedRouting()).toEqual({ kept: KEPT });
  });

  it("changes no settings when there is no such combo", async () => {
    expect((await remove("missing")).status).toBe(404);
    expect(await storedRouting()).toEqual({ doomed: DOOMED, kept: KEPT });
  });

  it("keeps the combo and every setting when the delete fails halfway", async () => {
    const adapter = global._dbAdapter.instance;
    const run = adapter.run;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(adapter, "run").mockImplementation((sql, params) => {
      if (sql.includes("INSERT INTO settings")) throw new Error("disk full");
      return run(sql, params);
    });
    expect((await remove(ids.doomed)).status).toBe(500);
    expect(await storedRouting()).toEqual({ doomed: DOOMED, kept: KEPT });
    expect(await db.getComboById(ids.doomed)).not.toBeNull();
  });
});

describe("PATCH /api/combos/[id]/routing", () => {
  it("changes only the settings it names, and clears those that are null", async () => {
    const res = await patchRouting(ids.doomed, { fallbackStrategy: "smart", judgeModel: null });
    expect(await res.json()).toEqual({ fallbackStrategy: "smart" });
    expect(await storedRouting()).toEqual({ doomed: { fallbackStrategy: "smart" }, kept: KEPT });
  });

  it("stores nothing for a combo that was deleted", async () => {
    await db.deleteCombo(ids.doomed);
    expect((await patchRouting(ids.doomed, { fallbackStrategy: "smart" })).status).toBe(404);
    expect(await storedRouting()).toEqual({ kept: KEPT });
  });

  it("restarts the rotation of that combo only", async () => {
    const models = ["openai/a", "openai/b", "openai/c"];
    const nextStep = (name) => getRotatedModels(models, name, "round-robin")[0];
    resetComboRotation();
    expect([nextStep("doomed"), nextStep("kept")]).toEqual(["openai/a", "openai/a"]);
    await patchRouting(ids.kept, { stickAfterFallback: false });
    expect([nextStep("doomed"), nextStep("kept")]).toEqual(["openai/b", "openai/a"]);
  });

  it.each([
    [null],
    [[]],
    ["smart"],
    [{ fallbackStrategy: "random" }],
    [{ stickAfterFallback: "yes" }],
    [{ judgeModel: "openai/a\r\nx: y" }],
    [{ routerModel: 7 }],
    [{ routerModel: "my router!" }],
    [{ smartPolicy: "loose" }],
    [{ confidenceThreshold: 2 }],
    [{ password: "x" }],
  ])("refuses %j", async (patch) => {
    expect((await patchRouting(ids.kept, patch)).status).toBe(400);
    expect(await storedRouting()).toEqual({ doomed: DOOMED, kept: KEPT });
  });
});

describe("a routing save the server refuses", () => {
  it("shows the settings as they were", async () => {
    nav.search = "combo=kept";
    await page.render(h(CombosWorkbench));
    const askAll = await found("[data-detail-pane] [aria-label='Ask all']");
    const saving = hold("PATCH");
    await page.press(askAll);
    await saving.arrival();
    expect(row("kept").textContent).toContain("Ask all");
    await db.deleteCombo(ids.kept);
    saving.release();
    await page.settle(() => expect(row("kept").textContent).toContain("Take turns"));
  });
});

describe("overlapping changes to one combo", () => {
  const refused = () => Response.json({ error: "Not saved" }, { status: 500 });
  const choose = async (label) => page.press(await found("[data-detail-pane] [role=radio]", label));
  const chosen = (group) =>
    document.querySelector(`[aria-label="${group}"] [aria-checked=true]`).textContent;
  const policy = () => chosen("Within a conversation");
  const threshold = () => chosen("Follow the router when it is");

  beforeEach(async () => {
    await db.updateSettings({ comboStrategies: { kept: { fallbackStrategy: "smart" } } });
    nav.search = "combo=kept";
    await page.render(h(CombosWorkbench));
  });

  it("keeps a later save when an earlier one fails", async () => {
    const first = hold("PATCH");
    await choose("Every message");
    await first.arrival();
    await choose("90% sure");
    await page.settle(() => expect(running).toBe(1));
    first.release(refused());
    await page.settle(async () =>
      expect(await storedRouting()).toEqual({
        kept: { fallbackStrategy: "smart", confidenceThreshold: 0.9 },
      }),
    );
    await allAnswered();
    await page.settle(() => expect([policy(), threshold()]).toEqual(["Re-check", "90% sure"]));
  });

  it("shows neither change when both saves fail", async () => {
    const first = hold("PATCH");
    await choose("Every message");
    await first.arrival();
    const second = hold("PATCH");
    await choose("90% sure");
    first.release(refused());
    await second.arrival();
    second.release(refused());
    await allAnswered();
    await page.settle(() => expect([policy(), threshold()]).toEqual(["Re-check", "80% sure"]));
    expect(await storedRouting()).toEqual({ kept: { fallbackStrategy: "smart" } });
  });

  it.each([
    ["fails", refused, "Re-check"],
    ["succeeds", () => undefined, "Every message"],
  ])("shows what is stored when a save %s after a rename", async (_name, reply, shown) => {
    const saving = hold("PATCH");
    await choose("Every message");
    await saving.arrival();
    await CHANGES["renames another combo"].change();
    await found("[data-detail-pane] h1", "renamed");
    expect(policy()).toBe("Every message");
    saving.release(reply());
    await allAnswered();
    await page.settle(() => expect(policy()).toBe(shown));
  });
});

describe("a media combo", () => {
  it("saves how it picks without touching another combo's settings", async () => {
    const { id } = await db.createCombo({ name: "search", kind: "webSearch" });
    const combo = await db.getComboById(id);
    const props = { combo, kind: kindById("webSearch"), connections: [] };
    await page.render(h(MediaComboDetail, { ...props, onChanged: vi.fn(), onDeleted: vi.fn() }));
    await page.press(await found("[role=radio]", "Take turns"));
    await allAnswered();
    expect(await storedRouting()).toEqual({
      doomed: DOOMED,
      kept: KEPT,
      search: { fallbackStrategy: "round-robin" },
    });
    await page.press(await found("[role=radio]", "In order"));
    await allAnswered();
    expect((await storedRouting()).search).toEqual({});
  });
});
