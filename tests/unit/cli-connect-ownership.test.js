import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseTOML, parseYAML, stringifyTOML, stringifyYAML } from "confbox";
import * as claudeRoute from "../../src/app/api/cli-tools/claude-settings/route.js";
import * as clineRoute from "../../src/app/api/cli-tools/cline-settings/route.js";
import * as codexRoute from "../../src/app/api/cli-tools/codex-settings/route.js";
import * as crushRoute from "../../src/app/api/cli-tools/crush-settings/route.js";
import * as droidRoute from "../../src/app/api/cli-tools/droid-settings/route.js";
import * as kiloRoute from "../../src/app/api/cli-tools/kilo-settings/route.js";
import * as ompRoute from "../../src/app/api/cli-tools/omp-settings/route.js";
import * as opencodeRoute from "../../src/app/api/cli-tools/opencode-settings/route.js";
import * as piRoute from "../../src/app/api/cli-tools/pi-settings/route.js";

const require = createRequire(import.meta.url);
const connectCommand = require("../../cli/src/cli/commands/connect.js");
const { TOOLS } = require("../../cli/src/cli/commands/connectTools.js");
const { vscodeUserDir } = require("../../cli/src/cli/utils/vscodePaths.js");

const DASHBOARD_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const DASHBOARD_URL = "http://localhost:20128";
const LAUNCHER = {
  baseUrl: "http://gw.test:20128",
  apiKey: "sk-fedcba9876543210-zyxwvutsrqponmlkjihgfedc-01234567",
  model: "cc/claude-sonnet-5",
  claudeModels: { ANTHROPIC_DEFAULT_SONNET_MODEL: "cc/claude-sonnet-5" },
};
const OTHER_KEY = "sk-other-vendor-token";
const OTHER_URL = "https://llm.example.com/v1";

let home;
const inHome = (...parts) => path.join(home, ...parts);
const claudeSettings = () => inHome(".claude", "settings.json");
const claudeMcp = () => inHome(".claude.json");
const codexConfig = () => inHome(".codex", "config.toml");
const codexAuth = () => inHome(".codex", "auth.json");
const kiloAuth = () => inHome(".local", "share", "kilo", "auth.json");
const vscodeSettings = () => path.join(vscodeUserDir(), "settings.json");
const clineState = () => inHome(".cline", "data", "globalState.json");
const clineSecrets = () => inHome(".cline", "data", "secrets.json");
const agentDb = () => inHome(".omp", "agent", "agent.db");
const recordFile = (dataDir = inHome(".regent")) => path.join(dataDir, "cli-tool-values.json");

const formats = {
  ".toml": { parse: parseTOML, stringify: stringifyTOML },
  ".yml": { parse: parseYAML, stringify: stringifyYAML },
  ".json": JSON,
};
const formatOf = (file) => formats[path.extname(file)];
const read = (file) => formatOf(file).parse(fs.readFileSync(file, "utf8"));

function write(file, config) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, formatOf(file).stringify(config));
}

function createAgentDb() {
  fs.mkdirSync(path.dirname(agentDb()), { recursive: true });
  const db = new DatabaseSync(agentDb());
  db.exec(`CREATE TABLE auth_credentials (
    id INTEGER PRIMARY KEY, provider TEXT, credential_type TEXT, data TEXT,
    disabled_cause TEXT, identity_key TEXT, created_at INTEGER, updated_at INTEGER)`);
  db.prepare("INSERT INTO auth_credentials (provider, data) VALUES (?, ?)").run("mine", "{}");
  db.close();
}

const cases = {
  claude: {
    route: claudeRoute,
    body: {
      env: {
        ANTHROPIC_BASE_URL: DASHBOARD_URL,
        ANTHROPIC_AUTH_TOKEN: DASHBOARD_KEY,
        ANTHROPIC_MODEL: "cc/claude-opus-5",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/claude-opus-5",
        API_TIMEOUT_MS: "600000",
      },
      autoCompactWindow: "200000",
      compactModel: "openai/a",
      exaMcpEnabled: true,
    },
    own: () => ({
      [claudeSettings()]: { theme: "dark", env: { KEEP: "1" } },
      [claudeMcp()]: { projects: {}, mcpServers: { mine: { command: "x" } } },
    }),
  },
  codex: {
    route: codexRoute,
    own: () => ({
      [codexConfig()]: {
        approval_policy: "never",
        model_providers: { mine: { base_url: OTHER_URL } },
      },
    }),
  },
  opencode: {
    route: opencodeRoute,
    body: { models: ["a/m", "a/n"], activeModel: "" },
    own: () => ({
      [inHome(".config", "opencode", "opencode.json")]: {
        theme: "dark",
        provider: { mine: { options: { baseURL: OTHER_URL } } },
      },
    }),
  },
  droid: {
    route: droidRoute,
    body: { models: ["a/m", "a/n"] },
    own: () => ({ [inHome(".factory", "settings.json")]: { theme: "dark" } }),
  },
  crush: {
    route: crushRoute,
    own: () => ({
      [inHome(".config", "crush", "crush.json")]: { providers: { mine: { api_key: OTHER_KEY } } },
    }),
  },
  kilo: {
    route: kiloRoute,
    own: () => ({
      [kiloAuth()]: { anthropic: { type: "api" } },
      [vscodeSettings()]: { "editor.fontSize": 14 },
    }),
  },
  cline: {
    route: clineRoute,
    own: () => ({
      [clineState()]: {
        theme: "dark",
        actModeApiProvider: "cline",
        planModeApiProvider: "cline",
      },
      [clineSecrets()]: { openRouterApiKey: OTHER_KEY },
    }),
  },
  pi: {
    route: piRoute,
    own: () => ({
      [inHome(".pi", "agent", "models.json")]: { providers: { mine: { baseUrl: OTHER_URL } } },
    }),
  },
  omp: {
    route: ompRoute,
    own: () => ({
      [inHome(".omp", "agent", "models.yml")]: { providers: { mine: { baseUrl: OTHER_URL } } },
    }),
  },
};

const toolOf = (id) => TOOLS.find((tool) => tool.id === id);

async function requestDashboard(id, method) {
  const { route, body } = cases[id];
  const setup = { baseUrl: DASHBOARD_URL, apiKey: DASHBOARD_KEY, model: "a/m", ...body };
  const init = method === "POST" ? { method, body: JSON.stringify(setup) } : { method };
  const response = await route[method](new Request("http://localhost/", init));
  expect(response.status).toBe(200);
}

const launcher = {
  connect: (id) => toolOf(id).apply(LAUNCHER),
  disconnect: (id) => toolOf(id).reset(),
};
const dashboard = {
  connect: (id) => requestDashboard(id, "POST"),
  disconnect: (id) => requestDashboard(id, "DELETE"),
};

function withDataDir(name, { connect, disconnect }) {
  const inDataDir = (step) => (id) => {
    vi.stubEnv("DATA_DIR", inHome(name));
    return step(id);
  };
  return { connect: inDataDir(connect), disconnect: inDataDir(disconnect) };
}
const launcherElsewhere = withDataDir("launcher-data", launcher);
const dashboardElsewhere = withDataDir("server-data", dashboard);

function writeOwnFiles(id) {
  const own = cases[id].own();
  for (const [file, config] of Object.entries(own)) write(file, config);
  if (id === "omp") createAgentDb();
  return own;
}

const readFiles = (files) => Object.fromEntries(files.map((file) => [file, read(file)]));

function filesHoldingAKey() {
  const isBackup = (file) => /\.(regent\.bak|bak-regent)$/.test(file);
  return fs
    .readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !isBackup(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => {
      const content = fs.readFileSync(file);
      return content.includes(DASHBOARD_KEY) || content.includes(LAUNCHER.apiKey);
    });
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "connect-ownership-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("APPDATA", inHome("AppData", "Roaming"));
  vi.stubEnv("XDG_CONFIG_HOME", "");
  vi.stubEnv("DATA_DIR", inHome(".regent"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.each(TOOLS.map(({ id }) => id))("%s", (id) => {
  it.each([
    ["connected and reset by the launcher", [launcher.connect], launcher.disconnect],
    ["connected in the dashboard, reset by the launcher", [dashboard.connect], launcher.disconnect],
    ["connected by the launcher, then the dashboard", [launcher.connect], dashboard.disconnect],
    [
      "connected in the dashboard, updated and reset by the launcher",
      [dashboard.connect, launcher.connect],
      launcher.disconnect,
    ],
    [
      "updated by a dashboard with another data folder, reset by the launcher",
      [launcherElsewhere.connect, dashboardElsewhere.connect],
      launcherElsewhere.disconnect,
    ],
    [
      "updated by a launcher with another data folder, reset in the dashboard",
      [dashboardElsewhere.connect, launcherElsewhere.connect],
      dashboardElsewhere.disconnect,
    ],
  ])("leaves only the user's settings: %s", async (_name, connects, disconnect) => {
    const own = writeOwnFiles(id);
    for (const connect of connects) await connect(id);
    expect(filesHoldingAKey()).not.toEqual([]);
    await disconnect(id);
    expect(readFiles(Object.keys(own))).toEqual(own);
    expect(filesHoldingAKey()).toEqual([]);
  });

  it.each([
    ["the launcher", [launcher.connect]],
    ["the dashboard", [dashboard.connect]],
    ["the dashboard, then updated", [dashboard.connect, forgetRecord, launcher.connect]],
  ])("resets a setup an earlier version of %s left without a record", async (_name, steps) => {
    const own = writeOwnFiles(id);
    if (id === "claude") {
      own[claudeSettings()].hasCompletedOnboarding = true;
      write(claudeSettings(), own[claudeSettings()]);
    }
    for (const step of steps) await step(id);
    if (steps.length === 1) forgetRecord();
    await launcher.disconnect(id);
    expect(readFiles(Object.keys(own))).toEqual(own);
    expect(filesHoldingAKey()).toEqual([]);
  });

  it("changes nothing on a second reset", async () => {
    writeOwnFiles(id);
    await launcher.connect(id);
    expect(await launcher.disconnect(id)).toEqual(toolOf(id).paths());
    expect(await launcher.disconnect(id)).toEqual([]);
  });
});

function forgetRecord() {
  fs.rmSync(recordFile(), { force: true });
}

const ownSetups = {
  claude: () => ({
    [claudeSettings()]: {
      env: {
        ANTHROPIC_BASE_URL: OTHER_URL,
        ANTHROPIC_AUTH_TOKEN: OTHER_KEY,
        ANTHROPIC_DEFAULT_OPUS_MODEL: "mine",
      },
    },
    [claudeMcp()]: { mcpServers: { exa: { url: "https://mcp.exa.ai/mcp?exaApiKey=mine" } } },
  }),
  codex: () => ({
    [codexConfig()]: {
      model: "mine",
      model_provider: "mine",
      model_providers: { mine: { base_url: OTHER_URL } },
      agents: { default_subagent_model: "mine-small", subagent: { model: "mine" } },
    },
    [codexAuth()]: { OPENAI_API_KEY: OTHER_KEY, auth_mode: "apikey" },
  }),
  kilo: () => ({
    [kiloAuth()]: {
      "openai-compatible": { type: "api-key", apiKey: OTHER_KEY, baseUrl: OTHER_URL, model: "m" },
    },
    [vscodeSettings()]: {
      "kilocode.customProvider": { name: "Mine", baseURL: OTHER_URL, apiKey: OTHER_KEY },
      "kilocode.defaultModel": "mine",
    },
  }),
  cline: () => ({
    [clineState()]: {
      actModeApiProvider: "openai",
      planModeApiProvider: "openai",
      openAiBaseUrl: OTHER_URL,
      openAiModelId: "mine",
      planModeOpenAiModelId: "mine",
    },
    [clineSecrets()]: { openAiApiKey: OTHER_KEY },
  }),
};

describe.each(Object.keys(ownSetups))("the user's own %s setup", (id) => {
  const writeOwnSetup = () => {
    const own = ownSetups[id]();
    for (const [file, config] of Object.entries(own)) write(file, config);
    return own;
  };

  it("survives a reset when Regent never connected", async () => {
    const own = writeOwnSetup();
    expect(await launcher.disconnect(id)).toEqual([]);
    expect(readFiles(Object.keys(own))).toEqual(own);
  });

  it.each([
    ["launcher", launcher],
    ["dashboard", dashboard],
    ["dashboard with another data folder", dashboardElsewhere],
  ])("survives a reset when it replaced what the %s wrote", async (_name, { connect }) => {
    await connect(id);
    const own = writeOwnSetup();
    await launcherElsewhere.disconnect(id);
    expect(readFiles(Object.keys(own))).toEqual(own);
  });
});

it("keeps the Claude tier and the Codex role the user had before connecting", async () => {
  const settings = { env: { ANTHROPIC_DEFAULT_OPUS_MODEL: "mine" } };
  const config = { agents: { subagent: { model: "mine" } } };
  write(claudeSettings(), settings);
  write(codexConfig(), config);
  for (const id of ["claude", "codex"]) {
    await launcher.connect(id);
    await launcher.disconnect(id);
  }
  expect(read(claudeSettings())).toEqual(settings);
  expect(read(codexConfig())).toEqual(config);
});

it("keeps a variable the user left empty when Regent was connected without a key", async () => {
  await toolOf("claude").apply({ ...LAUNCHER, apiKey: "" });
  const settings = read(claudeSettings());
  expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe("");
  settings.env.HTTP_PROXY = "";
  write(claudeSettings(), settings);
  await launcher.disconnect("claude");
  expect(read(claudeSettings())).toEqual({ env: { HTTP_PROXY: "" } });
});

it("removes the key an earlier version left in Codex's auth.json, and the login with it", async () => {
  write(codexAuth(), { OPENAI_API_KEY: DASHBOARD_KEY, auth_mode: "apikey", last_refresh: "x" });
  await launcher.disconnect("codex");
  expect(read(codexAuth())).toEqual({ last_refresh: "x" });
  write(codexAuth(), { OPENAI_API_KEY: DASHBOARD_KEY, auth_mode: "apikey" });
  await launcher.disconnect("codex");
  expect(fs.existsSync(codexAuth())).toBe(false);
});

describe("when another Regent rewrote the file without updating this record", () => {
  it.each(["claude", "kilo", "cline"])("%s's reset still removes its setup", async (id) => {
    const own = writeOwnFiles(id);
    await launcher.connect(id);
    const outdated = read(recordFile());
    await dashboard.connect(id);
    if (id === "claude") {
      const settings = read(claudeSettings());
      settings.env.ANTHROPIC_AUTH_TOKEN = DASHBOARD_KEY;
      write(claudeSettings(), settings);
      delete outdated[claudeMcp()];
    }
    write(recordFile(), outdated);
    await launcher.disconnect(id);
    expect(readFiles(Object.keys(own))).toEqual(own);
  });
});

it("keeps what only the server's own data folder recorded, until that tool is reset", async () => {
  await dashboardElsewhere.connect("claude");
  const serverRecord = recordFile(inHome("server-data"));
  forgetRecord();
  await launcherElsewhere.connect("codex");
  const settings = read(claudeSettings());
  settings.env.ANTHROPIC_MODEL = "mine";
  write(claudeSettings(), settings);
  await dashboardElsewhere.disconnect("claude");
  expect(read(claudeSettings())).toEqual({ env: { ANTHROPIC_MODEL: "mine" } });
  expect(read(serverRecord)).not.toHaveProperty([claudeSettings()]);
  expect(Object.keys(read(recordFile()))).toContain(codexConfig());
});

describe("after the user edited Regent's Kilo setup", () => {
  const editAndReset = async (changed) => {
    await launcher.connect("kilo");
    const auth = read(kiloAuth());
    Object.assign(auth["openai-compatible"], changed);
    write(kiloAuth(), auth);
    await launcher.disconnect("kilo");
    return read(kiloAuth())["openai-compatible"] ?? {};
  };

  it("removes another of this server's keys, and keeps a changed model", async () => {
    const kept = await editAndReset({ apiKey: DASHBOARD_KEY, model: "mine" });
    expect(kept).toEqual({ type: "api-key", model: "mine" });
  });

  it.each([
    ["another host's address", { baseUrl: OTHER_URL }],
    ["another vendor's key", { apiKey: OTHER_KEY }],
  ])("keeps %s", async (_name, changed) => {
    expect(await editAndReset(changed)).toEqual({ type: "api-key", ...changed });
  });
});

describe("when one of a tool's files can't be parsed", () => {
  it.each([
    ["claude", claudeMcp, claudeSettings],
    ["codex", codexAuth, codexConfig],
    ["codex", codexConfig, codexAuth],
    ["cline", clineSecrets, clineState],
    ["cline", clineState, clineSecrets],
  ])("%s's reset cleans the other one and reports it", async (id, brokenFile, cleanFile) => {
    await launcher.connect(id);
    if (cleanFile === codexAuth) write(codexAuth(), { OPENAI_API_KEY: DASHBOARD_KEY });
    fs.writeFileSync(brokenFile(), "{bad");
    const holdsRegents = () =>
      fs.existsSync(cleanFile()) &&
      /sk-|gw\.test|cc\/claude/.test(fs.readFileSync(cleanFile(), "utf8"));
    expect(holdsRegents()).toBe(true);
    const reset = launcher.disconnect(id);
    await expect(reset).rejects.toThrow(`Removed Elizabeth's Proxy settings from ${cleanFile()}`);
    expect(holdsRegents()).toBe(false);
    expect(fs.readFileSync(brokenFile(), "utf8")).toBe("{bad");
  });

  it("Claude Code still connects, and knows its Exa server once the file is repaired", async () => {
    await dashboard.connect("claude");
    const mcpConfig = read(claudeMcp());
    fs.writeFileSync(claudeMcp(), "{bad");
    await launcher.connect("claude");
    expect(read(claudeSettings()).env.ANTHROPIC_AUTH_TOKEN).toBe(LAUNCHER.apiKey);
    write(claudeMcp(), mcpConfig);
    await launcher.disconnect("claude");
    expect(read(claudeMcp())).toEqual({});
  });
});

it.each([
  ["the launcher", launcher],
  ["the dashboard", dashboard],
])("leaves Cline's files empty when %s created them", async (_name, { connect }) => {
  await connect("cline");
  await connect("cline");
  await launcher.disconnect("cline");
  expect(read(clineState())).toEqual({});
  expect(read(clineSecrets())).toEqual({});
});

it("removes Oh My Pi's stored key with the launcher's own SQLite on an older Node.js", () => {
  createAgentDb();
  const db = new DatabaseSync(agentDb());
  db.prepare("INSERT INTO auth_credentials (provider, data) VALUES (?, ?)").run("regent", "{}");
  db.close();
  const runtimeModules = inHome(".regent", "runtime", "node_modules");
  fs.mkdirSync(runtimeModules, { recursive: true });
  const installed = path.dirname(require.resolve("better-sqlite3/package.json"));
  fs.symlinkSync(installed, path.join(runtimeModules, "better-sqlite3"), "junction");
  const isolatedCli = inHome("cli");
  const cliRoot = path.resolve(import.meta.dirname, "../../cli");
  for (const folder of ["src", "hooks"]) {
    fs.cpSync(path.join(cliRoot, folder), path.join(isolatedCli, folder), { recursive: true });
  }
  const installedModules = path.resolve(import.meta.dirname, "../../node_modules");
  for (const dependency of ["confbox", "jsonc-parser"]) {
    fs.cpSync(
      path.join(installedModules, dependency),
      path.join(isolatedCli, "node_modules", dependency),
      { recursive: true, dereference: true },
    );
  }
  const script = `require("./src/cli/commands/connect.js").run(["--reset", "--tools", "omp"])
    .then((code) => process.exit(code))`;
  const output = execFileSync(process.execPath, ["--no-experimental-sqlite", "-e", script], {
    cwd: isolatedCli,
    encoding: "utf8",
  });
  expect(output).toContain(agentDb());
  const cleaned = new DatabaseSync(agentDb());
  const rows = cleaned.prepare("SELECT provider FROM auth_credentials").all();
  cleaned.close();
  expect(rows.map(({ provider }) => provider)).toEqual(["mine"]);
});

describe("Kilo's reset on VS Code's settings", () => {
  const writeSettings = (text) => {
    fs.mkdirSync(path.dirname(vscodeSettings()), { recursive: true });
    fs.writeFileSync(vscodeSettings(), text);
  };
  const settingsText = () => fs.readFileSync(vscodeSettings(), "utf8");

  it("removes Regent's values and keeps every comment, comma and field of the user's", async () => {
    writeSettings(`// Mine
{
    "editor.fontSize": 14, /* big */
    // Kilo
    "kilocode.customProvider": {
        "name": "Elizabeth's Proxy",
        "headers": { "x": "1" }, // my header
        "baseURL": "${DASHBOARD_URL}/v1",
        "apiKey": "${DASHBOARD_KEY}",
    },
    "kilocode.defaultModel": "cc/claude-opus-5",
    "files.exclude": { "**/*.log": true, },
}
`);
    expect(await launcher.disconnect("kilo")).toEqual([vscodeSettings()]);
    expect(settingsText()).toBe(`// Mine
{
    "editor.fontSize": 14, /* big */
    // Kilo
    "kilocode.customProvider": {
        "headers": { "x": "1" }, // my header
    },
    "files.exclude": { "**/*.log": true, },
}
`);
  });

  it("removes Regent's address and key from every copy of a duplicated provider", async () => {
    const regents = `"baseURL": "${DASHBOARD_URL}/v1", "apiKey": "${DASHBOARD_KEY}"`;
    writeSettings(`{
  "kilocode.customProvider": { ${regents} },
  "editor.fontSize": 14, // big
  "kilocode.customProvider": { "headers": { "x": "1" }, ${regents} }
}`);
    expect(await launcher.disconnect("kilo")).toEqual([vscodeSettings()]);
    expect(settingsText()).toBe(`{
  "editor.fontSize": 14, // big
  "kilocode.customProvider": { "headers": { "x": "1" } }
}`);
  });

  it("leaves a file that isn't UTF-8 alone, and names it if it may hold Regent's", async () => {
    const latin1 = Buffer.from(
      `{ // caf\xe9\n"kilocode.customProvider": { "baseURL": "${DASHBOARD_URL}/v1" } }`,
      "latin1",
    );
    writeSettings(latin1);
    await expect(launcher.disconnect("kilo")).rejects.toThrow(`Cannot parse ${vscodeSettings()}`);
    expect(fs.readFileSync(vscodeSettings())).toEqual(latin1);
  });

  it("leaves a file it can't parse alone, and names it if it may hold Regent's", async () => {
    writeSettings('{ "editor.fontSize": 14');
    expect(await launcher.disconnect("kilo")).toEqual([]);
    const hidden = `{ "a" { "kilocode.customProvider": { "apiKey": "${DASHBOARD_KEY}" } } }`;
    writeSettings(hidden);
    const refusal = `Cannot parse ${vscodeSettings()}, which may still hold Elizabeth's Proxy settings`;
    await expect(launcher.disconnect("kilo")).rejects.toThrow(new Error(refusal));
    expect(settingsText()).toBe(hidden);
  });
});

it("takes the address and key named with --reset as Regent's", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const printed = () => log.mock.calls.flat().join("\n");
  const server = { baseUrl: "https://ai.example.com", apiKey: "my-own-key" };
  const resetCommand = "regent connect <server-url> --api-key <key> --reset";
  await toolOf("cline").apply({ ...LAUNCHER, ...server });
  forgetRecord();
  expect(await connectCommand.run(["--reset", "--tools", "cline"])).toBe(0);
  expect(printed()).toContain("nothing to reset");
  expect(printed()).toContain(resetCommand);
  expect(read(clineState()).openAiBaseUrl).toBe(server.baseUrl);
  log.mockClear();
  const args = [server.baseUrl, "--api-key", server.apiKey, "--reset", "--tools", "cline"];
  expect(await connectCommand.run(args)).toBe(0);
  expect(printed()).not.toContain(resetCommand);
  expect(read(clineState())).not.toHaveProperty("openAiBaseUrl");
  expect(read(clineSecrets())).toEqual({});
});

describe("the ownership record", () => {
  it.each([".regent", ".9router"])("is kept in ~/%s when no data folder is set", async (name) => {
    vi.stubEnv("DATA_DIR", "");
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const record = recordFile(inHome(name));
    write(record, {});
    await launcher.connect("claude");
    expect(Object.keys(read(record))).toEqual([claudeSettings()]);
  });

  function makeHomeRecordReadOnly() {
    const { writeFileSync } = fs;
    vi.spyOn(fs, "writeFileSync").mockImplementation((file, ...rest) => {
      if (String(file).startsWith(recordFile())) {
        throw Object.assign(new Error("read-only"), { code: "EACCES" });
      }
      writeFileSync(file, ...rest);
    });
    return vi.spyOn(console, "warn").mockImplementation(() => {});
  }

  it("goes by the newer copy when the one in the home folder could not be updated", async () => {
    const own = writeOwnFiles("claude");
    await launcherElsewhere.connect("claude");
    makeHomeRecordReadOnly();
    await dashboardElsewhere.connect("claude");
    await dashboardElsewhere.disconnect("claude");
    expect(readFiles(Object.keys(own))).toEqual(own);
  });

  it("does not stop a connect or reset when it can't be written", async () => {
    const warn = makeHomeRecordReadOnly();

    await launcher.connect("claude");
    expect(read(claudeSettings()).env.ANTHROPIC_AUTH_TOKEN).toBe(LAUNCHER.apiKey);
    await launcher.disconnect("claude");
    expect(read(claudeSettings())).toEqual({ hasCompletedOnboarding: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
