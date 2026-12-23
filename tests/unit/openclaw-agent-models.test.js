// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as openclaw from "../../src/app/api/cli-tools/openclaw-settings/route.js";
import { manualFiles } from "@/app/(dashboard)/dashboard/cli-tools/connect/manual.ts";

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
let updates;

const settingsFile = () => path.join(home, ".openclaw", "openclaw.json");
const read = () => JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
const writeAgents = (agents) => {
  const list = agents.map((agent) => ({ ...agent, agentDir: path.join(home, agent.id) }));
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify({ agents: { list } }));
};
const modelOf = (id) => read().agents.list.find((agent) => agent.id === id).model;

async function applySettings({ body }) {
  const response = await openclaw.POST({
    json: async () => ({ ...JSON.parse(body), apiKey: KEY }),
  });
  updates.push({ status: response.status, body: JSON.parse(body) });
  return response;
}

const answers = {
  "/api/cli-tools/openclaw-settings": (options) =>
    options.method === "POST" ? applySettings(options) : openclaw.GET(),
};

const soon = (check) => vi.waitFor(check, { interval: 5 });
const buttons = (scope) => [...scope.querySelectorAll("button")];
const button = (text) => buttons(container).find((el) => el.textContent.includes(text));
const agentRow = (id) =>
  [...container.querySelectorAll("div")].find((el) => el.textContent === `Agent ${id}`)
    .parentElement.parentElement;
const agentPicker = (id) => agentRow(id).lastElementChild;
const agentPick = (id) => agentPicker(id).firstElementChild.textContent;

async function pick(opener, model) {
  nextPick = model;
  opener.click();
  (await soon(() => container.querySelector("[data-testid=pick]") ?? expect.fail())).click();
  await soon(() => expect(container.querySelector("[data-testid=pick]")).toBeNull());
}
const pickDefault = (model) =>
  pick(
    buttons(container).find((el) => /Choose|Change/.test(el.textContent)),
    model,
  );
const pickForAgent = (id, model) => pick(agentPicker(id).querySelector("button"), model);

async function clearAgent(id) {
  agentPicker(id).querySelector("[aria-label=Clear]").click();
  await soon(() => expect(agentPick(id)).toBe(EMPTY));
}

async function loadPage() {
  root?.unmount();
  root = createRoot(container);
  root.render(
    createElement(ConnectPanel, { toolId: "openclaw", toolName: "Open Claw", onChanged() {} }),
  );
  await soon(() => expect(button("Manual config")).toBeTruthy());
}

async function saveAndReload() {
  const earlier = updates.length;
  (button("Update") ?? button("Connect")).click();
  await soon(() => expect(updates.length).toBe(earlier + 1));
  expect(updates.at(-1).status).toBe(200);
  await loadPage();
}

async function updateDefault(model) {
  await pickDefault(model);
  await saveAndReload();
  expect(read().agents.defaults.model.primary).toBe(`regent/${model}`);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-agent-models-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
  updates = [];
  vi.stubGlobal("fetch", async (url, options = {}) =>
    answers[url] ? answers[url](options) : Response.json({}),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = undefined;
});

afterEach(() => {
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
  await pickForAgent("main", "demo/agent");
  await pickForAgent("writer", "demo/agent");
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

  await clearAgent("main");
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
  for (const [id, model] of Object.entries(picks)) await pickForAgent(id, model);
  await updateDefault("demo/large");

  const { baseUrl, model, agentModels } = updates[0].body;
  const values = { baseUrl, models: [model], slots: agentModels };
  const [{ content }] = manualFiles("openclaw", values, KEY);
  const pasted = JSON.parse(content);
  const written = read();
  expect(pasted.agents.defaults).toEqual(written.agents.defaults);
  expect(pasted.models.providers).toEqual(written.models.providers);
  expect(agentModels).toEqual(picks);
});
