import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as opencode from "../../src/app/api/cli-tools/opencode-settings/route.js";
import connectTools from "../../cli/src/cli/commands/connectTools.js";

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const REGENT_URL = "http://localhost:20128";
const OWN_KEY = "sk-other-vendor-token";
const OWN_HEADER = "Bearer own-header-token";
const REGENT_ROLE = {
  description: "Fast explorer subagent for codebase exploration",
  mode: "subagent",
};

const ownConfig = () => ({
  theme: "dark",
  model: "openai/mine",
  provider: { openai: { options: { apiKey: OWN_KEY, headers: { Authorization: OWN_HEADER } } } },
  agent: {
    explorer: {
      model: "openai/mine-small",
      prompt: "Explore my way",
      permission: { bash: { "git push": "ask" }, edit: "deny" },
      options: { headers: { Authorization: OWN_HEADER } },
    },
    review: { model: "openai/mine" },
  },
});

let home;
const configFile = () => path.join(home, ".config", "opencode", "opencode.json");
const recordFile = () => path.join(home, "data", "cli-tool-values.json");
const read = () => JSON.parse(fs.readFileSync(configFile(), "utf8"));
const write = (config) => {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config));
};
const edit = (change) => {
  const config = read();
  change(config);
  write(config);
};

async function send(method, { query = "", body } = {}) {
  const init = { method, body: body && JSON.stringify(body) };
  const response = await opencode[method](new Request(`http://localhost/${query}`, init));
  expect(response.status).toBe(200);
}
const connect = (options) =>
  send("POST", {
    body: { baseUrl: REGENT_URL, apiKey: REGENT_KEY, models: ["a/m", "a/n"], ...options },
  });
const clearActiveModel = () => send("PATCH", { body: { clearActiveModel: true } });
const disconnect = () => send("DELETE");
const removeModel = (model) => send("DELETE", { query: `?model=${encodeURIComponent(model)}` });

const launcher = connectTools.TOOLS.find(({ id }) => id === "opencode");
const connectByLauncher = () =>
  launcher.apply({ baseUrl: REGENT_URL, apiKey: REGENT_KEY, model: "a/launcher" });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-disconnect-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const journeys = [
  ["one connect", [connect]],
  ["updates to other models", [connect, () => connect({ models: ["a/next"] }), connect]],
  ["an update without an active model", [connect, () => connect({ activeModel: "" }), connect]],
  ["a connect without an active model", [() => connect({ activeModel: "" })]],
  ["clearing the active model", [connect, clearActiveModel]],
  ["removing the active model from the list", [connect, () => removeModel("a/m")]],
  ["an update by the launcher", [connect, connectByLauncher]],
  ["a connect by the launcher, updated in the dashboard", [connectByLauncher, connect]],
];

describe.each(journeys)("after %s", (_name, steps) => {
  it.each([
    ["the dashboard", disconnect],
    ["the launcher", () => launcher.reset()],
  ])("%s's Disconnect leaves the user's file as it was", async (_by, reset) => {
    write(ownConfig());
    for (const step of steps) await step();
    expect(read().provider.regent.options.apiKey).toBe(REGENT_KEY);
    await reset();
    expect(read()).toEqual(ownConfig());
  });

  it("Disconnect leaves nothing where the user had no settings", async () => {
    for (const step of steps) await step();
    await disconnect();
    expect(read()).toEqual({});
  });
});

it("keeps the user's explorer prompt and permissions while connected", async () => {
  write(ownConfig());
  await connect({ subagentModel: "a/n" });
  const { explorer } = ownConfig().agent;
  expect(read().agent.explorer).toEqual({ ...explorer, model: "regent/a/n" });
});

it("gives the user's own model back when the active one is cleared", async () => {
  write(ownConfig());
  await connect();
  expect(read().model).toBe("regent/a/m");
  await clearActiveModel();
  expect(read().model).toBe("openai/mine");
});

it("switches to a remaining model when the active one is removed", async () => {
  await connect();
  await removeModel("a/m");
  expect(read().model).toBe("regent/a/n");
  await removeModel("a/n");
  expect(read()).toEqual({});
});

describe("what the user changed after connecting", () => {
  it("stays, and is what a later update puts back", async () => {
    write(ownConfig());
    await connect();
    const changed = { ...ownConfig(), theme: "light", model: "openai/new" };
    changed.agent.explorer = { ...REGENT_ROLE, model: "openai/new-small" };
    edit((config) => {
      Object.assign(config, changed, { provider: { ...changed.provider, ...config.provider } });
    });
    const edited = fs.readFileSync(configFile(), "utf8");
    await disconnect();
    expect(read()).toEqual(changed);
    fs.writeFileSync(configFile(), edited);
    await connect();
    await disconnect();
    expect(read()).toEqual(changed);
  });

  it("stays in Regent's explorer, without the model that no longer exists", async () => {
    await connect();
    edit((config) => (config.agent.explorer.prompt = "Mine"));
    await disconnect();
    expect(read()).toEqual({ agent: { explorer: { ...REGENT_ROLE, prompt: "Mine" } } });
  });

  it("gives way to the model from before when it is another Regent model", async () => {
    write(ownConfig());
    await connect();
    edit((config) => (config.model = "regent/a/n"));
    await disconnect();
    expect(read()).toEqual(ownConfig());
  });
});

describe("a setup from an earlier version", () => {
  const earlier = (providerKey, model) => ({
    theme: "dark",
    provider: {
      mine: { options: { apiKey: OWN_KEY } },
      [providerKey]: { options: { apiKey: REGENT_KEY }, models: { "a/m": {} } },
    },
    model,
    agent: { explorer: { ...REGENT_ROLE, model: `${providerKey}/a/m` } },
  });
  const remaining = { theme: "dark", provider: { mine: { options: { apiKey: OWN_KEY } } } };

  it.each([
    ["regent", "regent/a/m", []],
    ["9router", "9router/a/m", []],
    ["9router", "", []],
    ["9router", "9router/a/m", [connect]],
    ["regent", "", [connect]],
  ])("named %s with model %j disconnects", async (providerKey, model, steps) => {
    write(earlier(providerKey, model));
    for (const step of steps) await step();
    await disconnect();
    expect(read()).toEqual(remaining);
  });

  it("with a record that holds no replaced values still disconnects", async () => {
    write({ theme: "dark" });
    await connect();
    const record = JSON.parse(fs.readFileSync(recordFile(), "utf8"));
    for (const entry of Object.values(record)) delete entry.replaced;
    fs.writeFileSync(recordFile(), JSON.stringify(record));
    await connect({ models: ["a/next"] });
    await disconnect();
    expect(read()).toEqual({ theme: "dark" });
  });
});

it("keeps no key, token or header of the user's in Regent's own data", async () => {
  write(ownConfig());
  await connect();
  await connect({ models: ["a/next"] });
  const record = fs.readFileSync(recordFile(), "utf8");
  expect(record).toContain("openai/mine-small");
  for (const secret of [OWN_KEY, OWN_HEADER, REGENT_KEY]) expect(record).not.toContain(secret);
});

it("keeps the backup of the connected setup on a second Disconnect", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  write(ownConfig());
  await connect();
  const connected = fs.readFileSync(configFile(), "utf8");
  vi.advanceTimersByTime(60_000);
  await disconnect();
  vi.advanceTimersByTime(60_000);
  await disconnect();
  expect(fs.readFileSync(`${configFile()}.regent.bak`, "utf8")).toBe(connected);
});
