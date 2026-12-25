// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as openclaw from "../../src/app/api/cli-tools/openclaw-settings/route.js";
import { manualFiles } from "@/app/(dashboard)/dashboard/cli-tools/connect/manual.ts";
import { ReferenceThatSurvivesGarbageCollection } from "./helpers/heldReference.js";

let nextPick;
vi.mock("@/shared/components", () => ({
  ModelSelectModal: ({ onSelect, onClose }) =>
    createElement("button", {
      "data-testid": "pick",
      onClick: () => {
        onSelect({ value: nextPick });
        onClose();
      },
    }),
}));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { ConnectPanel } =
  await import("@/app/(dashboard)/dashboard/cli-tools/connect/ConnectPanel.tsx");

const KEY = "sk-demo";
const EMPTY = "Not set";

let home;
let container;
let root;
let saves;

const settingsFile = () => path.join(home, ".openclaw", "openclaw.json");
const read = () => JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
const writeAgents = (agents) => {
  const list = agents.map((agent) => ({ ...agent, agentDir: path.join(home, agent.id) }));
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify({ agents: { list } }));
};
const modelOf = (id) => read().agents.list.find((agent) => agent.id === id).model;

function applySettings(options) {
  const body = JSON.parse(options.body);
  const response = openclaw.POST({ json: async () => ({ ...body, apiKey: KEY }) });
  saves.push({ body, response });
  return response;
}

const answers = {
  "/api/cli-tools/openclaw-settings": (options) =>
    options.method === "POST" ? applySettings(options) : openclaw.GET(),
};

const click = (element) => flushSync(() => element.click());
const buttonAppears = (text) =>
  new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (!button(text)) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(container, { childList: true, subtree: true });
  });
const buttons = (scope) => [...scope.querySelectorAll("button")];
const button = (text) => buttons(container).find((el) => el.textContent.includes(text));
const agentRow = (id) =>
  [...container.querySelectorAll("div")].find((el) => el.textContent === `Agent ${id}`)
    .parentElement.parentElement;
const agentPicker = (id) => agentRow(id).lastElementChild;
const agentPick = (id) => agentPicker(id).firstElementChild.textContent;

const openPick = () => container.querySelector("[data-testid=pick]");
function pick(opener, model) {
  nextPick = model;
  click(opener);
  click(openPick());
  expect(openPick()).toBeNull();
}
const pickDefault = (model) =>
  pick(
    buttons(container).find((el) => /Choose|Change/.test(el.textContent)),
    model,
  );
const pickForAgent = (id, model) => pick(agentPicker(id).querySelector("button"), model);

function clearAgent(id) {
  click(agentPicker(id).querySelector("[aria-label=Clear]"));
  expect(agentPick(id)).toBe(EMPTY);
}

async function loadPage() {
  root?.unmount();
  root = createRoot(container);
  const loaded = buttonAppears("Manual config");
  root.render(
    createElement(ConnectPanel, { toolId: "openclaw", toolName: "Open Claw", onChanged() {} }),
  );
  await loaded;
}

async function saveAndReload() {
  const earlier = saves.length;
  click(button("Update") ?? button("Connect"));
  expect(saves.length).toBe(earlier + 1);
  expect((await saves.at(-1).response).status).toBe(200);
  await loadPage();
}

async function updateDefault(model) {
  pickDefault(model);
  await saveAndReload();
  expect(read().agents.defaults.model.primary).toBe(`regent/${model}`);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-agent-models-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
  saves = [];
  vi.stubGlobal("WeakRef", ReferenceThatSurvivesGarbageCollection);
  vi.stubGlobal("fetch", async (url, options = {}) =>
    answers[url] ? answers[url](options) : Response.json({}),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = undefined;
});

afterEach(async () => {
  await Promise.allSettled(saves.map(({ response }) => response));
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("an agent without a pick follows the default through an Update", async () => {
  writeAgents([{ id: "main" }]);
  await loadPage();
  await updateDefault("demo/large");
  expect(agentPick("main")).toBe(EMPTY);

  await updateDefault("demo/mini");
  expect(modelOf("main")).toBeUndefined();
  expect(agentPick("main")).toBe(EMPTY);
});

it("an agent's pick shows after a reload and an Update keeps it", async () => {
  writeAgents([{ id: "main" }, { id: "writer", model: { fallbacks: ["mine/small"] } }]);
  await loadPage();
  pickForAgent("main", "demo/agent");
  pickForAgent("writer", "demo/agent");
  await updateDefault("demo/large");
  await updateDefault("demo/mini");

  expect(modelOf("main")).toBe("regent/demo/agent");
  expect(modelOf("writer")).toEqual({ primary: "regent/demo/agent", fallbacks: ["mine/small"] });
  expect(["main", "writer"].map(agentPick)).toEqual(["demo/agent", "demo/agent"]);
});

it("an agent pinned by an earlier version shows its model and can be freed", async () => {
  writeAgents([{ id: "main", model: "9router/demo/large" }]);
  await loadPage();
  expect(agentPick("main")).toBe("demo/large");

  clearAgent("main");
  await updateDefault("demo/mini");
  expect(modelOf("main")).toBeUndefined();
  expect(agentPick("main")).toBe(EMPTY);
});

it("an agent on another provider has an empty picker and keeps its model", async () => {
  const model = { primary: "mine/prose", fallbacks: ["mine/small"] };
  writeAgents([
    { id: "coder", model: "mine/code" },
    { id: "writer", model },
  ]);
  await loadPage();
  for (const next of ["demo/large", "demo/mini"]) {
    await updateDefault(next);
    expect(["coder", "writer"].map(agentPick)).toEqual([EMPTY, EMPTY]);
    expect(modelOf("coder")).toBe("mine/code");
    expect(modelOf("writer")).toEqual(model);
  }
});

it.each([
  ["no agent picks", {}],
  ["a pick per agent", { main: "demo/agent", writer: "demo/large" }],
])("Manual config lists the models Connect allows with %s", async (_name, picks) => {
  writeAgents([{ id: "main" }, { id: "writer" }]);
  await loadPage();
  for (const [id, model] of Object.entries(picks)) pickForAgent(id, model);
  await updateDefault("demo/large");

  const { baseUrl, model, agentModels } = saves[0].body;
  const values = { baseUrl, models: [model], slots: agentModels };
  const [{ content }] = manualFiles("openclaw", values, KEY);
  const pasted = JSON.parse(content);
  const written = read();
  expect(pasted.agents.defaults).toEqual(written.agents.defaults);
  expect(pasted.models.providers).toEqual(written.models.providers);
  expect(agentModels).toEqual(picks);
});
