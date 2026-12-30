// @vitest-environment happy-dom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement as h } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CombosWorkbench } from "@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench";
import { PICKED_MODEL, clickedPage } from "./helpers/clickedPage.js";

vi.mock("@/shared/components", async () => {
  const { ModelPickerStub } = await import("./helpers/clickedPage.js");
  return { ModelSelectModal: ModelPickerStub };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {} }),
  useSearchParams: () => new URLSearchParams("combo=demo"),
}));

const page = clickedPage();
const originalDataDir = process.env.DATA_DIR;
let dataDir;
let db;
let routes;
let readinessAnswer;

const LOCKED = "sealed/a";
const LOCKED_TOO = "sealed/b";
const OPEN = "plain/a";
const BUILT_IN = PICKED_MODEL;
const REMOVED = "removed-endpoint/a";

const MIXED_STEPS =
  "Only the steps with a lock are encrypted. The providers of the other steps can read the prompts they get.";
const NO_STEP = "The steps aren't encrypted. Their providers can read the prompts they get.";
const JUDGE =
  "The judge isn't encrypted. Its provider can read the prompts and every step's reply.";
const ROUTER =
  "The router model isn't encrypted. Its provider can read the start of each new message.";
const LOCKED_ROUTER =
  "The router model isn't encrypted. Its provider can read the start of each message it checks.";

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-combo-encryption-"));
  process.env.DATA_DIR = dataDir;
  delete global._dbAdapter;
  db = await import("@/lib/db/index.js");
  routes = [
    [/^\/api\/combos$/, await import("@/app/api/combos/route.js")],
    [/^\/api\/combos\/readiness$/, await import("@/app/api/combos/readiness/route.js")],
    [/^\/api\/combos\/([^/]+)\/routing$/, await import("@/app/api/combos/[id]/routing/route.js")],
    [/^\/api\/combos\/([^/]+)$/, await import("@/app/api/combos/[id]/route.js")],
    [/^\/api\/settings$/, await import("@/app/api/settings/route.js")],
  ];
  for (const [prefix, encryptionPublicKey] of [["sealed", "not a valid key"], ["plain"]]) {
    const id = `openai-compatible-chat-${prefix}`;
    const node = { id, type: "openai-compatible", name: prefix, prefix, apiType: "chat" };
    await db.createProviderNode({ ...node, baseUrl: "http://127.0.0.1:9/v1" });
    await db.updateProviderNode(id, { encryptionPublicKey });
  }
});

afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

beforeEach(async () => {
  for (const { id } of await db.getCombos()) await db.deleteCombo(id);
  readinessAnswer = undefined;
  vi.stubGlobal("fetch", async (url, init = {}) => {
    if (url === "/api/combos/readiness" && readinessAnswer) return readinessAnswer;
    const [pattern, route] = routes.find(([known]) => known.test(url)) ?? [];
    if (!route) return Response.json({});
    const request = new Request(`http://localhost${url}`, init);
    return route[request.method](request, {
      params: Promise.resolve({ id: pattern.exec(url)[1] }),
    });
  });
});

async function open(models, routing = {}, inner) {
  await db.createCombo({ name: "demo", models });
  if (inner) await db.createCombo({ name: "inner", models: inner.models });
  await db.updateSettings({ comboStrategies: { demo: routing, inner: inner?.routing ?? {} } });
  await page.render(h(CombosWorkbench));
  await page.settle(() => expect(rows()).toHaveLength(models.length));
}

const rows = () => [...document.querySelectorAll("[data-detail-pane] ol > li")];
const lockedRows = () =>
  rows().flatMap((row, index) => (row.querySelector("[title=Encrypted]") ? [index] : []));
const note = () =>
  document.querySelector('[data-detail-pane] section [role=status][data-open="true"] p')
    ?.textContent;
const shows = (locks, text) =>
  page.settle(() => {
    expect(rows().some((row) => row.textContent.includes("Unknown"))).toBe(false);
    expect({ locks: lockedRows(), note: note() }).toEqual({ locks, note: text });
  });
const press = (label) => page.press(document.querySelector(`[aria-label="${label}"]`));

const fusion = (judgeModel) => ({ fallbackStrategy: "fusion", judgeModel });
const smart = (routerModel, smartPolicy) => ({
  fallbackStrategy: "smart",
  routerModel,
  smartPolicy,
});

describe("the combo editor", () => {
  it.each([
    ["encrypted and other steps", [LOCKED, BUILT_IN], {}, [0], MIXED_STEPS],
    ["only encrypted steps", [LOCKED, LOCKED_TOO], {}, [0, 1], undefined],
    ["an endpoint that no longer exists", [LOCKED, REMOVED], {}, [0], undefined],
    ["no encrypted step", [OPEN, BUILT_IN], fusion(BUILT_IN), [], undefined],
    ["a judge with no key", [LOCKED, LOCKED_TOO], fusion(` ${OPEN} `), [0, 1], JUDGE],
    [
      "the first step as a judge with no key",
      [OPEN, LOCKED],
      fusion(),
      [1],
      `${MIXED_STEPS} ${JUDGE}`,
    ],
    ["only an encrypted judge", [OPEN, BUILT_IN], fusion(LOCKED), [], NO_STEP],
    ["a judge that another mode ignores", [LOCKED], { judgeModel: OPEN }, [0], undefined],
    ["a router with no key", [LOCKED, LOCKED_TOO], smart(OPEN), [0, 1], ROUTER],
    ["a locked router with no key", [LOCKED], smart(OPEN, "strict"), [0], LOCKED_ROUTER],
  ])("shows the locks and the note for %s", async (_name, models, routing, locks, text) => {
    await open(models, routing);
    await shows(locks, text);
  });

  it.each([
    ["encrypted throughout", { models: [LOCKED] }, [0, 1], undefined],
    ["with a readable judge", { models: [LOCKED], routing: fusion(OPEN) }, [1], MIXED_STEPS],
    ["that contains itself", { models: ["inner", LOCKED] }, [0, 1], undefined],
  ])("counts a combo %s by everything inside it", async (_name, inner, locks, text) => {
    await open(["inner", LOCKED], {}, inner);
    await shows(locks, text);
  });

  it.each([
    ["no settings at all", null],
    ["an empty entry", { demo: null }],
    ["models that aren't text", { demo: { judgeModel: 5, routerModel: {} } }],
  ])("shows the locks and the note when the stored settings hold %s", async (_name, stored) => {
    await db.createCombo({ name: "demo", models: [LOCKED, OPEN] });
    await db.updateSettings({ comboStrategies: stored });
    await page.render(h(CombosWorkbench));
    await shows([0], MIXED_STEPS);
  });

  it("names a custom endpoint, also after a rename, and leaves the other steps as they were", async () => {
    const rename = (name) => db.updateProviderNode("openai-compatible-chat-plain", { name });
    const secondLines = () =>
      rows().map((row) => row.querySelector(".font-mono + div").textContent.trim());
    const showsEndpoint = (name) =>
      page.settle(() =>
        expect(secondLines()).toEqual([
          `${name} · no active account`,
          "OpenAI · no active account",
          "Combo · routes through another combo",
          "removed-endpoint · no active account",
        ]),
      );
    await rename("Office GPU");
    await open([OPEN, BUILT_IN, "inner", REMOVED], {}, { models: [OPEN] });
    await showsEndpoint("Office GPU");

    await rename("Lab GPU");
    await page.render(h(CombosWorkbench, { key: "loaded again" }));
    await showsEndpoint("Lab GPU");
  });

  it("follows a change of how the combo picks", async () => {
    await open([LOCKED, LOCKED_TOO], { judgeModel: OPEN });
    await shows([0, 1], undefined);

    await press("Ask all");
    await shows([0, 1], JUDGE);
    await press("In order");
    await shows([0, 1], undefined);
  });

  it("keeps the note while a newly chosen judge's endpoint is loading", async () => {
    await open([LOCKED, LOCKED_TOO], fusion(OPEN));
    await shows([0, 1], JUDGE);

    const loading = Promise.withResolvers();
    readinessAnswer = loading.promise;
    await page.click("Choose");
    await page.click("Pick the demo model");
    await page.settle(() =>
      expect(document.querySelector("[data-detail-pane]").textContent).toContain(PICKED_MODEL),
    );
    expect(note()).toBe(JUDGE);

    readinessAnswer = undefined;
    loading.resolve(await fetch("/api/combos/readiness"));
    await shows([0, 1], JUDGE);
  });

  it("shows neither before the endpoints are known, and keeps both when a refresh fails", async () => {
    const first = Promise.withResolvers();
    readinessAnswer = first.promise;
    await open([LOCKED, OPEN]);
    expect([lockedRows(), note()]).toEqual([[], undefined]);

    readinessAnswer = undefined;
    const answer = await fetch("/api/combos/readiness");
    first.resolve(answer);
    await shows([0], MIXED_STEPS);

    readinessAnswer = Response.json({}, { status: 500 });
    await press("Take turns");
    await page.settle(() => expect(readinessAnswer.bodyUsed).toBe(true));
    await shows([0], MIXED_STEPS);
  });
});
