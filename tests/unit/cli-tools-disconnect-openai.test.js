import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTOML, stringifyTOML } from "confbox";
import * as allStatuses from "../../src/app/api/cli-tools/all-statuses/route.js";
import * as codewhale from "../../src/app/api/cli-tools/codewhale-settings/route.js";
import * as deepseek from "../../src/app/api/cli-tools/deepseek-tui-settings/route.js";
import * as forge from "../../src/app/api/cli-tools/forge-settings/route.js";
import * as smelt from "../../src/app/api/cli-tools/smelt-settings/route.js";

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const REGENT_URL = "http://localhost:20128";
const REGENT_SETUP = { address: `${REGENT_URL}/v1`, key: REGENT_KEY, model: "a/m" };
const OWN_SETUP = {
  address: "http://localhost:11434/v1",
  key: "sk-other-vendor-token",
  model: "mine",
};
const MARKS = /managed by|_managedBy/;

const snakeCase = ({ address, key, model }) => ({ base_url: address, api_key: key, model });
const openaiTable = (values, extra) => ({ openai: { ...snakeCase(values), ...extra } });
const tomlHeader = (name) => `# ${name} config — managed by 9Router\n\n`;

const TOOLS = [
  {
    name: "CodeWhale",
    id: "codewhale",
    route: codewhale,
    file: ".codewhale/config.toml",
    config: openaiTable,
    earlier: (values) => tomlHeader("CodeWhale") + stringifyTOML(openaiTable(values)),
  },
  {
    name: "Forge",
    id: "forge",
    route: forge,
    file: ".forge/config.toml",
    config: openaiTable,
    earlier: (values) => tomlHeader("Forge") + stringifyTOML(openaiTable(values)),
  },
  {
    name: "DeepSeek TUI",
    id: "deepseek-tui",
    route: deepseek,
    file: ".deepseek/config.toml",
    config: (values, extra) => ({ provider: "openai", providers: openaiTable(values, extra) }),
    earlier: (values) => stringifyTOML({ provider: "openai", providers: openaiTable(values) }),
  },
  {
    name: "Smelt",
    id: "smelt",
    route: smelt,
    file: ".smelt/config.json",
    config: ({ address, key, model }, extra) => ({
      baseUrl: address,
      apiKey: key,
      model,
      ...extra,
    }),
    earlier: ({ address, key, model }) =>
      JSON.stringify({ baseUrl: address, apiKey: key, model, _managedBy: "9router" }),
  },
];

let home;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-disconnect-openai-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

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

async function disconnect(route, dashboard = "http://localhost") {
  const headers = { origin: dashboard };
  const request = new Request("http://localhost/", { method: "DELETE", headers });
  expect((await route.DELETE(request)).status).toBe(200);
}

async function readStatus(route, dashboard = "http://localhost") {
  const headers = { host: new URL(dashboard).host };
  return (await route.GET(new Request("http://0.0.0.0:3000/", { headers }))).json();
}

const isConnected = async (route, dashboard) => (await readStatus(route, dashboard)).hasRegent;

describe.each(TOOLS)("disconnecting $name", ({ id, route, file, config, earlier }) => {
  const isToml = file.endsWith(".toml");
  const configFile = () => path.join(home, file);
  const readText = () => (fs.existsSync(configFile()) ? fs.readFileSync(configFile(), "utf8") : "");
  const read = () => {
    const text = readText();
    if (!text.trim()) return {};
    return isToml ? parseTOML(text) : JSON.parse(text);
  };
  const writeText = (text) => {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), text);
  };
  const write = (values) => writeText(isToml ? stringifyTOML(values) : JSON.stringify(values));
  const replaceInFile = (from, to) => writeText(readText().replace(from, to));

  it.each([REGENT_KEY, ""])("leaves nothing Regent wrote (key %j)", async (apiKey) => {
    await connect(route, { apiKey });
    expect(await isConnected(route)).toBe(true);
    await connect(route, { apiKey, model: "a/next" });
    await disconnect(route);
    expect(read()).toEqual({});
    expect(readText()).not.toMatch(MARKS);
  });

  it("keeps the rest of the file, other keys beside Regent's included", async () => {
    const own = { theme: "dark", ...config({}, { timeout: 30 }) };
    write(own);
    await connect(route);
    expect(read()).toMatchObject(config(REGENT_SETUP, { timeout: 30 }));
    await disconnect(route);
    expect(read()).toEqual(JSON.parse(JSON.stringify(own)));
  });

  it("keeps the user's own local server after they replaced Regent's", async () => {
    await connect(route);
    replaceInFile(REGENT_SETUP.address, OWN_SETUP.address);
    replaceInFile(REGENT_SETUP.key, OWN_SETUP.key);
    replaceInFile(REGENT_SETUP.model, OWN_SETUP.model);
    await disconnect(route);
    expect(read()).toEqual(config(OWN_SETUP));
    expect(readText()).not.toMatch(MARKS);
    expect(await isConnected(route)).toBe(false);
  });

  it("offers Disconnect while Regent's key is left beside the user's own address", async () => {
    await connect(route);
    replaceInFile(REGENT_SETUP.address, OWN_SETUP.address);
    expect(await isConnected(route)).toBe(true);
    await disconnect(route);
    const ownAddress = config({ address: OWN_SETUP.address });
    expect(read()).toEqual(JSON.parse(JSON.stringify(ownAddress)));
    expect(await isConnected(route)).toBe(false);
  });

  it("keeps a model the user changed and removes Regent's address and key", async () => {
    await connect(route);
    replaceInFile(REGENT_SETUP.model, OWN_SETUP.model);
    await disconnect(route);
    expect(readText()).toContain(OWN_SETUP.model);
    expect(readText()).not.toContain(REGENT_KEY);
    expect(readText()).not.toContain(REGENT_URL);
    expect(await isConnected(route)).toBe(false);
  });

  it.each([false, true])("removes an earlier version's setup (updated: %s)", async (updated) => {
    writeText(earlier(REGENT_SETUP));
    expect(await isConnected(route)).toBe(true);
    if (updated) await connect(route, { model: "a/next" });
    await disconnect(route);
    expect(read()).toEqual({});
    expect(readText()).not.toMatch(MARKS);
  });

  it("recognises an earlier keyless setup by the address the dashboard is opened at", async () => {
    vi.stubEnv("BASE_URL", REGENT_URL);
    const dashboard = "http://localhost:8080";
    write(config({ address: `${dashboard}/v1`, key: "", model: "a/m" }));
    expect(await isConnected(route, "http://localhost:9090")).toBe(false);
    expect(await isConnected(route, dashboard)).toBe(true);
    expect((await readStatus(allStatuses, dashboard))[id].hasRegent).toBe(true);
    await disconnect(route, dashboard);
    expect(read()).toEqual({});
  });

  it("keeps another host's entry in an earlier version's file", async () => {
    writeText(earlier(OWN_SETUP));
    await disconnect(route);
    expect(read()).toEqual(config(OWN_SETUP));
    expect(readText()).not.toMatch(MARKS);
    expect(await isConnected(route)).toBe(false);
  });

  it("keeps the backup of the connected setup on a second Disconnect", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    write({ theme: "dark" });
    await connect(route);
    const connected = readText();
    vi.advanceTimersByTime(60_000);
    await disconnect(route);
    vi.advanceTimersByTime(60_000);
    await disconnect(route);
    expect(fs.readFileSync(`${configFile()}.regent.bak`, "utf8")).toBe(connected);
  });
});

describe("DeepSeek TUI's selected provider", () => {
  const configFile = () => path.join(home, ".deepseek", "config.toml");
  const read = () => parseTOML(fs.readFileSync(configFile(), "utf8"));

  it("stays on the provider the user switched to after connecting", async () => {
    await connect(deepseek);
    fs.writeFileSync(configFile(), stringifyTOML({ ...read(), provider: "deepseek" }));
    expect(await isConnected(deepseek)).toBe(true);
    await disconnect(deepseek);
    expect(read()).toEqual({ provider: "deepseek" });
  });

  it("reads as not connected when the file is not valid TOML", async () => {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), "provider = ");
    expect(await isConnected(deepseek)).toBe(false);
  });
});

describe("Smelt's config file", () => {
  const configFile = () => path.join(home, ".smelt", "config.json");
  const writeText = (text) => {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), text);
  };

  it("connects when the file holds only null", async () => {
    writeText("null");
    await connect(smelt);
    expect(JSON.parse(fs.readFileSync(configFile(), "utf8"))).toMatchObject({ apiKey: REGENT_KEY });
  });

  it.each([
    ["https://gateway.example.com/v1", true],
    ["http://gateway.example.com/v1", false],
    ["https://internal.example.com/v1", false],
  ])("behind a proxy, a keyless setup at %s is Regent's: %s", async (baseUrl, isRegents) => {
    vi.stubEnv("BASE_URL", REGENT_URL);
    writeText(JSON.stringify({ baseUrl, apiKey: "", model: "a/m" }));
    const headers = {
      host: "internal.example.com",
      "x-forwarded-host": "gateway.example.com",
      "x-forwarded-proto": "https",
    };
    const response = await smelt.GET(new Request("http://0.0.0.0:3000/", { headers }));
    expect((await response.json()).hasRegent).toBe(isRegents);
  });
});
