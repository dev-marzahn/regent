import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTOML, stringifyTOML } from "confbox";
import * as cline from "../../src/app/api/cli-tools/cline-settings/route.js";
import * as codex from "../../src/app/api/cli-tools/codex-settings/route.js";
import * as kilo from "../../src/app/api/cli-tools/kilo-settings/route.js";
import vscodePaths from "../../cli/src/cli/utils/vscodePaths.js";

const { vscodeUserDir } = vscodePaths;

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const REGENT_URL = "http://localhost:20128";
const OTHER_KEY = "sk-other-vendor-token";
const OTHER_URL = "https://llm.example.com/v1";

let home;
const kiloAuth = () => path.join(home, ".local", "share", "kilo", "auth.json");
const vscodeSettings = () => path.join(vscodeUserDir(), "settings.json");
const clineState = () => path.join(home, ".cline", "data", "globalState.json");
const clineSecrets = () => path.join(home, ".cline", "data", "secrets.json");
const codexConfig = () => path.join(home, ".codex", "config.toml");
const codexAuth = () => path.join(home, ".codex", "auth.json");
const recordFile = () => path.join(home, ".regent", "cli-tool-values.json");

const isToml = (file) => file.endsWith(".toml");
const read = (file) => {
  const text = fs.readFileSync(file, "utf8");
  return isToml(file) ? parseTOML(text) : JSON.parse(text);
};
const write = (file, config) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, isToml(file) ? stringifyTOML(config) : JSON.stringify(config));
};
const edit = (file, change) => {
  const config = read(file);
  change(config);
  write(file, config);
};

async function connect(route, options = {}) {
  const body = JSON.stringify({
    baseUrl: REGENT_URL,
    apiKey: REGENT_KEY,
    model: "a/m",
    ...options,
  });
  const response = await route.POST(new Request("http://localhost/", { method: "POST", body }));
  expect(response.status).toBe(200);
}

async function disconnect(route, expectedStatus = 200) {
  const response = await route.DELETE(new Request("http://localhost/", { method: "DELETE" }));
  expect(response.status).toBe(expectedStatus);
}

async function status(route) {
  const response = await route.GET(new Request("http://localhost/"));
  const { hasRegent, current } = await response.json();
  return { hasRegent, current };
}

const NOT_CONNECTED = { hasRegent: false, current: null };

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-disconnect-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("APPDATA", path.join(home, "AppData"));
  vi.stubEnv("XDG_CONFIG_HOME", "");
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("disconnecting Kilo", () => {
  const regentEntry = {
    type: "api-key",
    apiKey: REGENT_KEY,
    baseUrl: `${REGENT_URL}/v1`,
    model: "a/m",
  };

  it.each([REGENT_KEY, ""])(
    "removes every value Regent wrote and nothing else (key %j)",
    async (apiKey) => {
      write(kiloAuth(), { anthropic: { type: "api" } });
      write(vscodeSettings(), { "editor.fontSize": 14 });
      await connect(kilo, { apiKey });
      await connect(kilo, { apiKey, model: "a/next" });
      await disconnect(kilo);
      expect(read(kiloAuth())).toEqual({ anthropic: { type: "api" } });
      expect(read(vscodeSettings())).toEqual({ "editor.fontSize": 14 });
    },
  );

  it("keeps values the user changed after connecting", async () => {
    await connect(kilo);
    const ownEntry = { type: "api-key", apiKey: OTHER_KEY, baseUrl: OTHER_URL, model: "mine" };
    const ownVscode = {
      "kilocode.customProvider": { name: "Mine", baseURL: OTHER_URL, apiKey: OTHER_KEY },
      "kilocode.defaultModel": "mine",
    };
    write(kiloAuth(), { "openai-compatible": ownEntry });
    write(vscodeSettings(), ownVscode);
    await disconnect(kilo);
    expect(read(kiloAuth())).toEqual({ "openai-compatible": ownEntry });
    expect(read(vscodeSettings())).toEqual(ownVscode);
  });

  it("keeps only the model when that is all the user changed", async () => {
    await connect(kilo);
    edit(kiloAuth(), (auth) => (auth["openai-compatible"].model = "mine"));
    await disconnect(kilo);
    expect(read(kiloAuth())).toEqual({ "openai-compatible": { type: "api-key", model: "mine" } });
  });

  it("removes an earlier version's setup, also when only VS Code still has it", async () => {
    write(vscodeSettings(), {
      "kilocode.customProvider": {
        name: "9Router",
        baseURL: `${REGENT_URL}/v1`,
        apiKey: REGENT_KEY,
      },
      "kilocode.defaultModel": "a/m",
    });
    await disconnect(kilo);
    expect(read(vscodeSettings())).toEqual({});
    write(kiloAuth(), { "openai-compatible": regentEntry, "9router": regentEntry });
    await disconnect(kilo);
    expect(read(kiloAuth())).toEqual({});
  });

  it("removes an earlier version's setup after an update", async () => {
    write(kiloAuth(), { "openai-compatible": regentEntry, "9router": regentEntry });
    write(vscodeSettings(), {
      "kilocode.customProvider": {
        name: "9Router",
        baseURL: regentEntry.baseUrl,
        apiKey: REGENT_KEY,
      },
      "kilocode.defaultModel": "a/m",
    });
    await connect(kilo, { model: "a/next" });
    await disconnect(kilo);
    expect(read(kiloAuth())).toEqual({});
    expect(read(vscodeSettings())).toEqual({});
  });

  it("reports VS Code settings it could not clean, and a retry removes the key", async () => {
    await connect(kilo);
    const blockedBackup = `${vscodeSettings()}.regent.bak`;
    fs.mkdirSync(blockedBackup);
    await disconnect(kilo, 500);
    expect(read(vscodeSettings())["kilocode.customProvider"].apiKey).toBe(REGENT_KEY);
    fs.rmdirSync(blockedBackup);
    await disconnect(kilo);
    expect(read(vscodeSettings())).toEqual({});
  });

  it("keeps another host's entry nothing was recorded about", async () => {
    const auth = { "openai-compatible": { ...regentEntry, apiKey: OTHER_KEY, baseUrl: OTHER_URL } };
    write(kiloAuth(), auth);
    await disconnect(kilo);
    expect(read(kiloAuth())).toEqual(auth);
  });
});

describe("disconnecting Cline", () => {
  const regentState = {
    actModeApiProvider: "openai",
    planModeApiProvider: "openai",
    openAiBaseUrl: REGENT_URL,
    openAiModelId: "a/m",
    planModeOpenAiModelId: "a/m",
  };
  const defaultModes = { actModeApiProvider: "cline", planModeApiProvider: "cline" };

  it("removes every value Regent wrote and nothing else", async () => {
    write(clineState(), { theme: "dark" });
    write(clineSecrets(), { openRouterApiKey: "mine" });
    await connect(cline);
    await disconnect(cline);
    expect(read(clineState())).toEqual({ theme: "dark" });
    expect(read(clineSecrets())).toEqual({ openRouterApiKey: "mine" });
  });

  it("keeps the user's own endpoint selected after they replaced Regent's", async () => {
    await connect(cline);
    const own = { openAiBaseUrl: OTHER_URL, openAiModelId: "mine", planModeOpenAiModelId: "mine" };
    edit(clineState(), (state) => Object.assign(state, own));
    write(clineSecrets(), { openAiApiKey: OTHER_KEY });
    await disconnect(cline);
    expect(read(clineState())).toEqual({ ...regentState, ...own });
    expect(read(clineSecrets())).toEqual({ openAiApiKey: OTHER_KEY });
  });

  it("removes Regent's address and key when the user moved to another provider", async () => {
    await connect(cline);
    const ownModes = { actModeApiProvider: "anthropic", planModeApiProvider: "anthropic" };
    edit(clineState(), (state) => Object.assign(state, ownModes));
    await disconnect(cline);
    expect(read(clineState())).toEqual(ownModes);
    expect(read(clineSecrets())).toEqual({});
  });

  it("selects no emptied provider when the user had their own endpoint before connecting", async () => {
    write(clineState(), { ...regentState, openAiBaseUrl: OTHER_URL });
    write(clineSecrets(), { openAiApiKey: OTHER_KEY });
    await connect(cline, { model: "a/next" });
    await disconnect(cline);
    expect(read(clineState())).toEqual(defaultModes);
    expect(read(clineSecrets())).toEqual({});
  });

  it.each([false, true])("removes an earlier version's setup (updated: %s)", async (updated) => {
    write(clineState(), regentState);
    write(clineSecrets(), { openAiApiKey: REGENT_KEY });
    if (updated) await connect(cline, { model: "a/next" });
    await disconnect(cline);
    expect(read(clineState())).toEqual(defaultModes);
    expect(read(clineSecrets())).toEqual({});
  });

  it("keeps another host's setup nothing was recorded about", async () => {
    const state = { ...regentState, openAiBaseUrl: OTHER_URL };
    write(clineState(), state);
    write(clineSecrets(), { openAiApiKey: OTHER_KEY });
    await disconnect(cline);
    expect(read(clineState())).toEqual(state);
    expect(read(clineSecrets())).toEqual({ openAiApiKey: OTHER_KEY });
  });
});

describe("disconnecting Codex", () => {
  const ownRole = { description: "Reads code", config_file: "reader.toml" };

  it("removes every value Regent wrote and nothing else", async () => {
    write(codexConfig(), { approval_policy: "never" });
    await connect(codex, { subagentModel: "a/small" });
    await disconnect(codex);
    expect(read(codexConfig())).toEqual({ approval_policy: "never" });
  });

  it("keeps models, roles and a login that are the user's", async () => {
    write(codexConfig(), { agents: { subagent: ownRole } });
    write(codexAuth(), { OPENAI_API_KEY: OTHER_KEY, auth_mode: "apikey" });
    await connect(codex);
    edit(codexConfig(), (config) => {
      config.model = "mine";
      config.agents.default_subagent_model = "mine-small";
    });
    await disconnect(codex);
    expect(read(codexConfig())).toEqual({
      model: "mine",
      agents: { subagent: ownRole, default_subagent_model: "mine-small" },
    });
    expect(read(codexAuth())).toEqual({ OPENAI_API_KEY: OTHER_KEY, auth_mode: "apikey" });
  });

  it("keeps a role with only a model that the user added after connecting", async () => {
    await connect(codex);
    edit(codexConfig(), (config) => (config.agents.subagent = { model: "mine" }));
    await disconnect(codex);
    expect(read(codexConfig())).toEqual({ agents: { subagent: { model: "mine" } } });
  });

  it("keeps a role with only a model that the user had before connecting", async () => {
    const own = { agents: { subagent: { model: "mine" } } };
    write(codexConfig(), own);
    await connect(codex);
    await disconnect(codex);
    expect(read(codexConfig())).toEqual(own);
  });

  it("keeps the user's own role in an earlier version's setup", async () => {
    write(codexConfig(), { model_provider: "9router", agents: { subagent: ownRole } });
    await disconnect(codex);
    expect(read(codexConfig())).toEqual({ agents: { subagent: ownRole } });
  });

  it("removes a leftover key when there is no config.toml", async () => {
    write(codexAuth(), { OPENAI_API_KEY: REGENT_KEY, auth_mode: "apikey", last_refresh: "x" });
    await disconnect(codex);
    expect(read(codexAuth())).toEqual({ last_refresh: "x" });
  });

  it.each([false, true])("removes an earlier version's setup (updated: %s)", async (updated) => {
    write(codexConfig(), {
      model: "a/m",
      model_provider: "9router",
      model_providers: {
        "9router": { base_url: `${REGENT_URL}/v1` },
        other: { base_url: OTHER_URL },
      },
      agents: { subagent: { model: "a/m" }, default_subagent_model: "a/m" },
    });
    write(codexAuth(), { OPENAI_API_KEY: REGENT_KEY, auth_mode: "apikey", last_refresh: "x" });
    if (updated) await connect(codex, { model: "a/next" });
    await disconnect(codex);
    expect(read(codexConfig())).toEqual({ model_providers: { other: { base_url: OTHER_URL } } });
    expect(read(codexAuth())).toEqual({ last_refresh: "x" });
  });

  it("keeps another provider's setup nothing was recorded about", async () => {
    const config = {
      model: "mine",
      model_provider: "other",
      model_providers: { other: { base_url: OTHER_URL } },
      agents: { default_subagent_model: "mine-small", subagent: { model: "mine" } },
    };
    write(codexConfig(), config);
    await disconnect(codex);
    expect(read(codexConfig())).toEqual(config);
  });
});

describe("reading as connected", () => {
  const ownUrl = "http://localhost:11434/v1";
  const ownKilo = { type: "api-key", apiKey: OTHER_KEY, baseUrl: ownUrl, model: "mine" };
  const ownCline = { actModeApiProvider: "openai", openAiBaseUrl: ownUrl, openAiModelId: "mine" };
  const setUpKilo = () => write(kiloAuth(), { "openai-compatible": ownKilo });
  const setUpCline = () => {
    write(clineState(), ownCline);
    write(clineSecrets(), { openAiApiKey: OTHER_KEY });
  };

  it.each([
    ["Kilo", kilo, setUpKilo, kiloAuth],
    ["Cline", cline, setUpCline, clineState],
  ])("%s does not on the user's own local server", async (_name, route, setUp, file) => {
    setUp();
    const own = fs.readFileSync(file(), "utf8");
    expect(await status(route)).toEqual(NOT_CONNECTED);
    await disconnect(route);
    expect(fs.readFileSync(file(), "utf8")).toBe(own);
    expect(fs.existsSync(`${file()}.regent.bak`)).toBe(false);
  });

  it.each([
    ["Kilo", kilo, `${REGENT_URL}/v1`],
    ["Cline", cline, REGENT_URL],
  ])("%s does from connecting until disconnecting", async (_name, route, baseUrl) => {
    await connect(route);
    expect(await status(route)).toEqual({
      hasRegent: true,
      current: { baseUrl, hasKey: true, models: { model: "a/m" } },
    });
    await disconnect(route);
    expect(await status(route)).toEqual(NOT_CONNECTED);
  });

  it("Kilo does while only VS Code still has Regent's key, without showing the user's address", async () => {
    await connect(kilo);
    setUpKilo();
    expect(await status(kilo)).toEqual({ hasRegent: true, current: null });
    await disconnect(kilo);
    expect(await status(kilo)).toEqual(NOT_CONNECTED);
  });

  it("Cline does while Regent's key is left beside the user's own address", async () => {
    await connect(cline);
    write(clineState(), ownCline);
    expect(await status(cline)).toEqual({ hasRegent: true, current: null });
    await disconnect(cline);
    expect(await status(cline)).toEqual(NOT_CONNECTED);
    expect(read(clineState())).toEqual(ownCline);
  });
});

it.each([
  ["Kilo", kilo, kiloAuth],
  ["Cline", cline, clineState],
  ["Codex", codex, codexConfig],
])("disconnecting %s twice keeps the backup of the connected setup", async (_name, route, file) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await connect(route);
  const connected = fs.readFileSync(file(), "utf8");
  await disconnect(route);
  vi.advanceTimersByTime(60_000);
  await disconnect(route);
  expect(fs.readFileSync(`${file()}.regent.bak`, "utf8")).toBe(connected);
});

it("records which values are Regent's under their dotted paths", async () => {
  for (const route of [kilo, cline, codex]) await connect(route);
  const slots = Object.fromEntries(
    Object.entries(read(recordFile())).map(([file, entry]) => [
      file,
      Object.keys(entry.fingerprints).sort(),
    ]),
  );
  expect(slots).toEqual({
    [kiloAuth()]: [
      "openai-compatible.apiKey",
      "openai-compatible.baseUrl",
      "openai-compatible.model",
    ],
    [vscodeSettings()]: [
      "kilocode.customProvider.apiKey",
      "kilocode.customProvider.baseURL",
      "kilocode.customProvider.name",
      "kilocode.defaultModel",
    ],
    [clineState()]: [
      "actModeApiProvider",
      "openAiBaseUrl",
      "openAiModelId",
      "planModeApiProvider",
      "planModeOpenAiModelId",
    ],
    [clineSecrets()]: ["openAiApiKey"],
    [codexConfig()]: ["agents.default_subagent_model", "model"],
  });
});
