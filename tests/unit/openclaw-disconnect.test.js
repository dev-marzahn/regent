import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as openclaw from "../../src/app/api/cli-tools/openclaw-settings/route.js";

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const OWN_KEY = "sk-other-vendor-token";
const OWN_PROVIDERS = { mine: { baseUrl: "https://mine.example/v1", apiKey: OWN_KEY } };

let home;
const settingsFile = () => path.join(home, ".openclaw", "openclaw.json");
const recordFile = () => path.join(home, "data", "cli-tool-values.json");
const agentDir = (id) => path.join(home, "agents", id);
const agentFile = (id) => path.join(agentDir(id), "models.json");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, config) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config));
};
const read = () => readJson(settingsFile());
const write = (settings) => writeJson(settingsFile(), settings);
const edit = (change) => {
  const settings = read();
  change(settings);
  write(settings);
};
const agentIn = (settings, id) => settings.agents.list.find((agent) => agent.id === id);

const ownSettings = () => ({
  gateway: { port: 18789 },
  models: { mode: "merge", providers: OWN_PROVIDERS },
  agents: {
    defaults: {
      workspace: "~/work",
      model: { primary: "mine/large", fallbacks: ["mine/small"] },
      models: { "mine/large": { alias: "big" } },
    },
    list: [
      { id: "main", agentDir: agentDir("main") },
      {
        id: "writer",
        agentDir: agentDir("writer"),
        model: { primary: "mine/prose", fallbacks: ["mine/small", "mine/tiny"] },
      },
      { id: "coder", agentDir: agentDir("coder"), model: "mine/code" },
      { id: "helper", agentDir: agentDir("helper"), model: { fallbacks: ["mine/tiny"] } },
      { id: "remote", model: "mine/remote" },
    ],
  },
});
const ownAgentFile = { version: 2, providers: OWN_PROVIDERS };

const writeOwnSetup = () => {
  write(ownSettings());
  writeJson(agentFile("writer"), ownAgentFile);
};
const expectOwnSetup = (settings = ownSettings()) => {
  expect(read()).toEqual(settings);
  expect(readJson(agentFile("writer"))).toEqual(ownAgentFile);
  for (const id of ["main", "coder", "helper"]) expect(fs.existsSync(agentFile(id))).toBe(false);
};

const post = (options) =>
  openclaw.POST(
    new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({
        baseUrl: "http://localhost:20128",
        apiKey: REGENT_KEY,
        model: "a/m",
        ...options,
      }),
    }),
  );
const connect = async (options) => expect((await post(options)).status).toBe(200);
const disconnect = async () => expect((await openclaw.DELETE()).status).toBe(200);

const everyAgent = (model) => ({ main: model, writer: model, coder: model, helper: model });
const connectEveryAgent = () => connect({ agentModels: everyAgent("a/agent") });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-disconnect-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.each([
  ["one connect", [connect]],
  ["a connect with a model per agent", [connectEveryAgent]],
  ["updates to other models", [connect, connectEveryAgent, () => connect({ model: "a/next" })]],
])("after %s", (_name, steps) => {
  it("Disconnect leaves the user's setup as it was", async () => {
    writeOwnSetup();
    for (const step of steps) await step();
    expect(read().models.providers.regent.apiKey).toBe(REGENT_KEY);
    expect(readJson(agentFile("main")).providers.regent.apiKey).toBe(REGENT_KEY);
    await disconnect();
    expectOwnSetup();
  });

  it("Disconnect leaves no file where the user had no settings", async () => {
    for (const step of steps) await step();
    await disconnect();
    expect(fs.existsSync(settingsFile())).toBe(false);
  });
});

it.each([
  ["plain text", "mine/large", "regent/a/m"],
  ["a primary model", { primary: "mine/large" }, { primary: "regent/a/m" }],
])("shows and puts back a default model written as %s", async (_form, model, connected) => {
  const settings = { agents: { defaults: { model } } };
  write(settings);
  await connect();
  expect(read().agents.defaults.model).toEqual(connected);
  const status = await (await openclaw.GET()).json();
  expect(status.current.models.model).toBe("a/m");
  await disconnect();
  expect(read()).toEqual(settings);
});

it("keeps each agent's fallbacks while connected", async () => {
  writeOwnSetup();
  await connectEveryAgent();
  expect(agentIn(read(), "writer").model).toEqual({
    primary: "regent/a/agent",
    fallbacks: ["mine/small", "mine/tiny"],
  });
  expect(read().agents.defaults.model.fallbacks).toEqual(["mine/small"]);
});

it("gives an agent its own model back when an update no longer sets one", async () => {
  writeOwnSetup();
  await connectEveryAgent();
  await connect({ agentModels: { coder: "a/agent" } });
  expect(agentIn(read(), "writer").model.primary).toBe("mine/prose");
  expect(agentIn(read(), "coder").model).toBe("regent/a/agent");
});

describe("what the user changed after connecting", () => {
  const change = (settings) => {
    settings.gateway.port = 1;
    settings.agents.defaults.model.primary = "mine/new";
    agentIn(settings, "writer").model.primary = "mine/new-prose";
  };

  it.each([
    ["stays", []],
    ["is what comes back after a later update", [connectEveryAgent]],
  ])("%s", async (_name, laterSteps) => {
    writeOwnSetup();
    await connectEveryAgent();
    edit(change);
    for (const step of laterSteps) await step();
    await disconnect();
    const changed = ownSettings();
    change(changed);
    expectOwnSetup(changed);
  });

  it("finds each agent's model after the agents were reordered or rewritten", async () => {
    writeOwnSetup();
    await connectEveryAgent();
    edit((settings) => {
      settings.agents.list.reverse();
      agentIn(settings, "coder").model = { primary: "regent/a/agent", fallbacks: ["mine/tiny"] };
    });
    await disconnect();
    const expected = ownSettings();
    expected.agents.list.reverse();
    agentIn(expected, "coder").model = { primary: "mine/code", fallbacks: ["mine/tiny"] };
    expectOwnSetup(expected);
  });
});

describe.each(["regent", "9router"])("a setup from an earlier version, named %s", (name) => {
  const entry = { apiKey: REGENT_KEY, models: [{ id: "a/m" }] };
  const earlierSettings = () => {
    const settings = ownSettings();
    settings.models.providers = { ...OWN_PROVIDERS, [name]: entry };
    settings.agents.defaults.model.primary = `${name}/a/m`;
    settings.agents.defaults.models[`${name}/a/m`] = {};
    agentIn(settings, "coder").model = `${name}/a/m`;
    return settings;
  };
  const remaining = () => {
    const settings = ownSettings();
    delete settings.agents.defaults.model.primary;
    delete agentIn(settings, "coder").model;
    return settings;
  };

  it.each([
    ["disconnects", []],
    ["disconnects after an update", [connectEveryAgent]],
  ])("%s", async (_name, steps) => {
    write(earlierSettings());
    writeJson(agentFile("main"), { providers: { [name]: entry } });
    writeJson(agentFile("writer"), {
      ...ownAgentFile,
      providers: { ...OWN_PROVIDERS, [name]: entry },
    });
    for (const step of steps) await step();
    await disconnect();
    expectOwnSetup(remaining());
  });
});

it("reports an agent file it can't clean, and a retry removes the key", async () => {
  writeOwnSetup();
  await connectEveryAgent();
  const connected = fs.readFileSync(agentFile("writer"), "utf8");
  fs.writeFileSync(agentFile("writer"), `${connected} broken`);

  const failed = await openclaw.DELETE();
  expect(failed.status).toBe(500);
  const { error } = await failed.json();
  expect(error).toContain(agentFile("writer"));
  expect(error).not.toContain(REGENT_KEY);
  expect((await (await openclaw.GET()).json()).hasRegent).toBe(true);

  fs.writeFileSync(agentFile("writer"), connected);
  await disconnect();
  expectOwnSetup();
});

it("can be disconnected after a connect that failed at one agent", async () => {
  writeOwnSetup();
  fs.writeFileSync(agentDir("main"), "a file where the folder should be");
  expect((await post()).status).toBe(500);
  expect((await (await openclaw.GET()).json()).hasRegent).toBe(true);
  await disconnect();
  expectOwnSetup();
});

it.each([
  ["left alone", {}, ["mine/1", "mine/2"]],
  ["given a model", { twin: "a/agent" }, ["regent/a/agent", "regent/a/agent"]],
])(
  "keeps the models of agents sharing an id apart when %s",
  async (_name, agentModels, connected) => {
    const settings = {
      agents: {
        list: [
          { id: "twin", model: "mine/1" },
          { id: "twin", model: "mine/2" },
        ],
      },
    };
    write(settings);
    await connect({ agentModels });
    expect(read().agents.list.map(({ model }) => model)).toEqual(connected);
    await disconnect();
    expect(read()).toEqual(settings);
  },
);

it("keeps no key in Regent's record", async () => {
  writeOwnSetup();
  await connectEveryAgent();
  const record = fs.readFileSync(recordFile(), "utf8");
  expect(record).toContain("mine/prose");
  for (const secret of [OWN_KEY, REGENT_KEY]) expect(record).not.toContain(secret);
});

it("keeps the backup of the connected setup on a second Disconnect", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  writeOwnSetup();
  await connect();
  const connected = [settingsFile(), agentFile("writer")].map((file) => [
    `${file}.regent.bak`,
    fs.readFileSync(file, "utf8"),
  ]);
  for (let round = 0; round < 2; round += 1) {
    vi.advanceTimersByTime(60_000);
    await disconnect();
  }
  for (const [backup, text] of connected) expect(fs.readFileSync(backup, "utf8")).toBe(text);
});
