import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as cowork from "../../src/app/api/cli-tools/cowork-settings/route.js";
import { restoreBackups } from "../../src/app/api/cli-tools/configFile.js";
import { CLI_TOKEN_HEADER } from "@/lib/auth/cliToken";
import coworkPlugins from "@/shared/constants/coworkPlugins.js";

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const REGENT_URL = "http://localhost:20128/v1";
const OWN_KEY = "sk-other-vendor-token";
const OWN_URL = "https://llm.example.com/v1";
const OWN_HEADER = "Bearer own-header-token";
const [EXA, TAVILY] = coworkPlugins.DEFAULT_PLUGINS;
const CUSTOM = { name: "mine", url: "https://mcp.example.com/sse" };
const OWN_GATEWAY = {
  inferenceProvider: "gateway",
  inferenceGatewayBaseUrl: OWN_URL,
  inferenceGatewayApiKey: OWN_KEY,
};
const OWN_SERVER = {
  name: "notes",
  url: "https://notes.example.com/mcp",
  transport: "http",
  headers: { Authorization: OWN_HEADER },
};
const OWN_EXA = { ...OWN_SERVER, name: "exa" };
const PLAIN_SERVER = { name: "plain", url: "https://plain.example.com/mcp", transport: "http" };

const ownFiles = () => ({
  library: {
    theme: "dark",
    inferenceProvider: "bedrock",
    inferenceBedrockRegion: "eu-west-1",
    inferenceModels: [{ name: "own-model" }],
    coworkEgressAllowedHosts: ["example.com"],
    disableEssentialTelemetry: true,
    isLocalDevMcpEnabled: false,
    managedMcpServers: [OWN_SERVER, PLAIN_SERVER],
  },
  approvals: { locale: "de", operonSkipMcpApprovals: { notes: true, exa: false } },
  desktop: {
    deploymentMode: "1p",
    mcpServers: { browsermcp: { command: "npx", args: ["@browsermcp/mcp"] } },
  },
});
const emptyFiles = { library: {}, approvals: {}, desktop: {} };

let home;
const appRoots = () => {
  if (process.platform === "darwin") {
    const support = path.join(home, "Library", "Application Support");
    return [path.join(support, "Claude-3p"), path.join(support, "Claude")];
  }
  return [path.join(home, ".config", "Claude-3p"), path.join(home, ".config", "Claude")];
};
const filePaths = () => {
  const [thirdParty, firstParty] = appRoots();
  return {
    library: path.join(thirdParty, "configLibrary", "applied.json"),
    approvals: path.join(thirdParty, "config.json"),
    desktop: path.join(firstParty, "claude_desktop_config.json"),
  };
};
const recordText = () => fs.readFileSync(path.join(home, "data", "cli-tool-values.json"), "utf8");

const readText = () =>
  Object.fromEntries(
    Object.entries(filePaths()).map(([name, file]) => [
      name,
      fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}",
    ]),
  );
const read = () =>
  Object.fromEntries(Object.entries(readText()).map(([name, text]) => [name, JSON.parse(text)]));
const write = (files) => {
  for (const [name, config] of Object.entries(files)) {
    fs.writeFileSync(filePaths()[name], JSON.stringify(config));
  }
};
const edit = (change) => {
  const files = read();
  change(files);
  write(files);
};

async function send(method, body) {
  const init = { method, body: body && JSON.stringify(body) };
  const response = await cowork[method](new Request("http://localhost/", init));
  expect(response.status).toBe(200);
  return response.json();
}
const connect = (options) =>
  send("POST", {
    baseUrl: REGENT_URL,
    apiKey: REGENT_KEY,
    models: ["a/m"],
    plugins: [EXA, TAVILY],
    localPlugins: ["browsermcp"],
    customPlugins: [CUSTOM],
    ...options,
  });
const update = () => connect({ models: ["a/next"], plugins: [TAVILY], customPlugins: [] });
const updateWithoutPlugins = () => connect({ plugins: [], localPlugins: [], customPlugins: [] });
const disconnect = () => send("DELETE");
const status = () => send("GET");
const updateFromDashboard = async () => {
  const { cowork: shown } = await status();
  const { plugins, localPlugins, customPlugins } = shown;
  return connect({ plugins, localPlugins, customPlugins });
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cowork-disconnect-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
  for (const file of Object.values(filePaths())) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const meta = path.join(path.dirname(filePaths().library), "_meta.json");
  fs.writeFileSync(meta, JSON.stringify({ appliedId: "applied", entries: [] }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.each([
  ["one connect", [connect]],
  ["updates to other models and plugins", [connect, update, connect]],
  ["an update without plugins", [connect, updateWithoutPlugins]],
  ["an update with what the dashboard shows", [connect, updateFromDashboard]],
])("after %s", (_name, steps) => {
  it("Disconnect leaves nothing where the user had no settings", async () => {
    for (const step of steps) await step();
    expect(read().library.inferenceGatewayApiKey).toBe(REGENT_KEY);
    await disconnect();
    expect(read()).toEqual(emptyFiles);
  });

  it("Disconnect leaves the user's files as they were", async () => {
    write(ownFiles());
    for (const step of steps) await step();
    expect(read().library.managedMcpServers).toEqual(
      expect.arrayContaining([OWN_SERVER, PLAIN_SERVER]),
    );
    await disconnect();
    expect(read()).toEqual(ownFiles());
  });

  it("Disconnect leaves the user's empty lists as they were", async () => {
    const emptyLists = {
      library: { managedMcpServers: [] },
      approvals: { operonSkipMcpApprovals: {} },
      desktop: {},
    };
    write(emptyLists);
    for (const step of steps) await step();
    await disconnect();
    expect(read()).toEqual(emptyLists);
  });
});

it("keeps no key, token or server of the user's in Regent's own data", async () => {
  const files = ownFiles();
  Object.assign(files.library, OWN_GATEWAY);
  write(files);
  await connect();
  await update();
  const record = recordText();
  expect(record).toContain("example.com");
  const { replaced } = JSON.parse(record)[filePaths().library];
  expect(replaced.managedMcpServers).toEqual([]);
  const servers = [OWN_SERVER.url, PLAIN_SERVER.url, OWN_HEADER, "Authorization"];
  for (const secret of [OWN_KEY, OWN_URL, REGENT_KEY, ...servers]) {
    expect(record).not.toContain(secret);
  }
});

describe("the user's own MCP servers", () => {
  it("win over a plugin with the same name", async () => {
    write({ library: { managedMcpServers: [OWN_EXA] } });
    await connect();
    await updateFromDashboard();
    expect(read().library.managedMcpServers.filter(({ name }) => name === "exa")).toEqual([
      OWN_EXA,
    ]);
    expect(read().approvals.operonSkipMcpApprovals).not.toHaveProperty("exa");
    await disconnect();
    expect(read()).toEqual({ ...emptyFiles, library: { managedMcpServers: [OWN_EXA] } });
  });

  it("are not listed as Regent's plugins", async () => {
    write(ownFiles());
    await connect();
    const { plugins, localPlugins, customPlugins } = (await status()).cowork;
    expect(plugins.map(({ name }) => name)).toEqual(["exa", "tavily"]);
    expect(localPlugins).toEqual(["browsermcp"]);
    expect(customPlugins.map(({ name }) => name)).toEqual(["mine"]);
  });

  it("stay when added after connecting, also beside a plugin of that name", async () => {
    await connect();
    edit(({ library }) => library.managedMcpServers.unshift(OWN_EXA, PLAIN_SERVER));
    await disconnect();
    expect(read().library).toEqual({ managedMcpServers: [OWN_EXA, PLAIN_SERVER] });
  });
});

it("removes the dashboard's token from a bridge the user edited", async () => {
  await connect();
  edit(({ library }) => {
    const bridge = library.managedMcpServers.find(({ name }) => name === "browsermcp");
    expect(bridge.headers[CLI_TOKEN_HEADER]).toBeTruthy();
    bridge.toolPolicy = { browser_click: "ask" };
  });
  await disconnect();
  expect(read()).toEqual(emptyFiles);
});

it.each([
  ["", []],
  [", also through updates", [update, connect]],
])("keeps what the user changed after connecting%s", async (_name, steps) => {
  write(ownFiles());
  await connect();
  edit(({ library, approvals, desktop }) => {
    library.theme = "light";
    library.disabledBuiltinTools = ["WebSearch"];
    approvals.operonSkipMcpApprovals.tavily = false;
    desktop.deploymentMode = "custom";
  });
  const changed = ownFiles();
  Object.assign(changed.library, { theme: "light", disabledBuiltinTools: ["WebSearch"] });
  changed.approvals.operonSkipMcpApprovals.tavily = false;
  changed.desktop.deploymentMode = "custom";
  for (const step of steps) await step();
  await disconnect();
  expect(read()).toEqual(changed);
});

describe("after the user switched provider", () => {
  const switched = {
    library: { inferenceProvider: "vertex" },
    approvals: {},
    desktop: { deploymentMode: "3p" },
  };

  it("Disconnect takes the key and leaves the mode their provider needs", async () => {
    await connect();
    edit(({ library }) => (library.inferenceProvider = "vertex"));
    expect((await status()).hasRegent).toBe(true);
    await disconnect();
    expect(read()).toEqual(switched);
  });

  it.each([
    ["an update", [connect]],
    ["a disconnect and a new connect", [disconnect, connect]],
  ])("the mode their provider needs outlasts %s", async (_name, steps) => {
    write({ desktop: { deploymentMode: "1p" } });
    await connect();
    edit(({ library }) => (library.inferenceProvider = "vertex"));
    for (const step of steps) await step();
    await disconnect();
    expect(read()).toEqual(switched);
  });

  it("a mode they changed after switching comes back", async () => {
    await connect();
    edit(({ library, desktop }) => {
      library.inferenceProvider = "vertex";
      desktop.deploymentMode = "1p";
    });
    await connect();
    await disconnect();
    expect(read()).toEqual({ ...switched, desktop: { deploymentMode: "1p" } });
  });

  it("a gateway on another host stays and reads as not connected", async () => {
    await connect();
    edit(({ library }) => Object.assign(library, OWN_GATEWAY));
    expect(await status()).toMatchObject({ hasRegent: false, current: null });
    await disconnect();
    expect(read()).toEqual({ ...switched, library: OWN_GATEWAY });
  });
});

const connectWithEarlierVersion = async (options) => {
  await connect(options);
  fs.rmSync(path.join(home, "data", "cli-tool-values.json"));
  fs.rmSync(path.join(home, ".regent"), { recursive: true, force: true });
};

describe("a setup from an earlier version", () => {
  const earlier = async () => {
    await connectWithEarlierVersion();
    edit(({ library, approvals }) => {
      library.theme = "dark";
      library.managedMcpServers.push(PLAIN_SERVER);
      approvals.locale = "de";
    });
  };
  const remaining = {
    library: { theme: "dark", managedMcpServers: [PLAIN_SERVER] },
    approvals: { locale: "de" },
    desktop: {},
  };

  it.each([
    ["disconnects", []],
    ["disconnects after an update", [update]],
  ])("%s", async (_name, steps) => {
    await earlier();
    expect((await status()).hasRegent).toBe(true);
    for (const step of steps) await step();
    await disconnect();
    expect(read()).toEqual(remaining);
  });

  it("gives up its plugins when their approvals were never written", async () => {
    await earlier();
    write({ approvals: {} });
    await disconnect();
    expect(read()).toEqual({ ...remaining, approvals: {} });
  });

  it("gives up its key when the user switched provider", async () => {
    await earlier();
    edit(({ library }) => (library.inferenceProvider = "vertex"));
    await disconnect();
    expect(read()).toEqual({
      ...remaining,
      library: { ...remaining.library, inferenceProvider: "vertex" },
      desktop: { deploymentMode: "3p" },
    });
  });
});

describe("a gateway of the user's own that Connect replaced", () => {
  const own = { theme: "dark", ...OWN_GATEWAY };

  it("does not come back on Disconnect", async () => {
    write({ library: own, desktop: { deploymentMode: "3p" } });
    await connect();
    await disconnect();
    expect(read()).toEqual({
      library: { theme: "dark" },
      approvals: {},
      desktop: { deploymentMode: "3p" },
    });
  });

  it("comes back through Restore previous", async () => {
    write({ library: own, approvals: {}, desktop: {} });
    await connect();
    await restoreBackups("cowork");
    expect(read()).toEqual({ ...emptyFiles, library: own });
    expect((await status()).hasRegent).toBe(false);
  });
});

it("keeps the config library found in the first-party folder", async () => {
  const [thirdParty, firstParty] = appRoots();
  const foundLibrary = path.join(firstParty, "configLibrary");
  const libraryFiles = (dir) =>
    ["_meta.json", "applied.json", "other.json"].map((name) =>
      JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")),
    );
  write(ownFiles());
  fs.renameSync(path.join(thirdParty, "configLibrary"), foundLibrary);
  fs.writeFileSync(path.join(foundLibrary, "other.json"), JSON.stringify({ theme: "other" }));
  const before = libraryFiles(foundLibrary);

  await disconnect();
  expect(fs.existsSync(path.dirname(filePaths().library))).toBe(false);
  await connect();
  expect((await status()).hasRegent).toBe(true);
  expect(read().library.managedMcpServers).toEqual(
    expect.arrayContaining([OWN_SERVER, PLAIN_SERVER]),
  );
  await update();
  await disconnect();
  expect(read()).toEqual(ownFiles());
  expect(libraryFiles(path.dirname(filePaths().library))).toEqual(before);
  expect(libraryFiles(foundLibrary)).toEqual(before);
});

it("leaves the original of a symlinked first-party config library alone", async () => {
  const [thirdParty, firstParty] = appRoots();
  const dotfiles = path.join(home, "dotfiles");
  write(ownFiles());
  fs.renameSync(path.join(thirdParty, "configLibrary"), dotfiles);
  fs.symlinkSync(dotfiles, path.join(firstParty, "configLibrary"));
  const original = path.join(dotfiles, "applied.json");
  const before = fs.readFileSync(original, "utf8");
  await connect();
  expect((await status()).hasRegent).toBe(true);
  expect(fs.readFileSync(original, "utf8")).toBe(before);
});

it("Connect adds its entry to a config library where nothing is applied", async () => {
  const metaFile = path.join(path.dirname(filePaths().library), "_meta.json");
  const own = { entries: [{ id: "z", name: "Mine" }], x: 1 };
  fs.writeFileSync(metaFile, JSON.stringify(own));
  await connect();
  const { appliedId, entries, ...rest } = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  expect(rest).toEqual({ x: 1 });
  expect(entries).toEqual([...own.entries, { id: appliedId, name: "Default" }]);
  expect((await status()).hasRegent).toBe(true);
});

describe("when one of the files can't be written", () => {
  const backupOf = (name) => `${filePaths()[name]}.regent.bak`;
  const blockWrites = (name) => fs.mkdirSync(backupOf(name));
  const sendFailing = async (method, body) => {
    const init = { method, body: body && JSON.stringify(body) };
    return (await cowork[method](new Request("http://localhost/", init))).status;
  };

  it("Connect leaves Claude in its own mode", async () => {
    write(ownFiles());
    blockWrites("library");
    const setup = { baseUrl: REGENT_URL, apiKey: REGENT_KEY, models: ["a/m"] };
    expect(await sendFailing("POST", setup)).toBe(500);
    expect(read()).toEqual(ownFiles());
  });

  it("Disconnect still reads as connected and finishes the next time", async () => {
    await connect();
    blockWrites("approvals");
    expect(await sendFailing("DELETE")).toBe(500);
    expect((await status()).hasRegent).toBe(true);
    fs.rmdirSync(backupOf("approvals"));
    await disconnect();
    expect(read()).toEqual(emptyFiles);
  });

  it.each(["library", "approvals", "desktop"])(
    "Disconnect of an earlier version's setup finishes the next time after %s failed",
    async (name) => {
      await connectWithEarlierVersion({ plugins: [{ ...EXA, toolNames: ["renamed_tool"] }] });
      blockWrites(name);
      expect(await sendFailing("DELETE")).toBe(500);
      expect((await status()).hasRegent).toBe(true);
      fs.rmdirSync(backupOf(name));
      await disconnect();
      expect(read()).toEqual(emptyFiles);
    },
  );
});

describe("with another entry in the config library", () => {
  const libraryDir = () => path.dirname(filePaths().library);
  const otherFile = () => path.join(libraryDir(), "other.json");
  const writeOther = (config) => fs.writeFileSync(otherFile(), JSON.stringify(config));
  const readOther = () => JSON.parse(fs.readFileSync(otherFile(), "utf8"));
  const apply = (appliedId) =>
    fs.writeFileSync(
      path.join(libraryDir(), "_meta.json"),
      JSON.stringify({ appliedId, entries: [] }),
    );
  const applyOther = () => apply("other");
  const OWN_OTHER = { theme: "light", managedMcpServers: [OWN_SERVER] };
  const OWN_VERTEX = { ...OWN_OTHER, inferenceProvider: "vertex" };

  beforeEach(() => {
    write(ownFiles());
    writeOther(OWN_OTHER);
  });

  it.each([
    ["another entry is applied", applyOther],
    ["no entry is applied", () => apply(undefined)],
    ["the applied entry's file is gone", () => apply("gone")],
  ])("Disconnect cleans the connected entry when %s", async (_name, switchEntry) => {
    await connect();
    const before = fs.readFileSync(otherFile(), "utf8");
    switchEntry();
    const shown = await status();
    expect(shown).toMatchObject({
      hasRegent: true,
      configPath: filePaths().library,
      current: { baseUrl: REGENT_URL, hasKey: true, models: { models: ["a/m"] } },
      cowork: { baseUrl: REGENT_URL, models: ["a/m"], localPlugins: ["browsermcp"] },
    });
    const { headers } = read().library.managedMcpServers.find(({ name }) => name === "browsermcp");
    for (const secret of [REGENT_KEY, headers[CLI_TOKEN_HEADER], OWN_HEADER]) {
      expect(JSON.stringify(shown)).not.toContain(secret);
    }

    await disconnect();
    expect(read()).toEqual(ownFiles());
    expect(await status()).toMatchObject({ hasRegent: false, current: null });
    expect(fs.readFileSync(otherFile(), "utf8")).toBe(before);
    expect(fs.existsSync(`${otherFile()}.regent.bak`)).toBe(false);
  });

  it("one Disconnect cleans both connected entries", async () => {
    await connect();
    applyOther();
    await connect({ models: ["b/m"], plugins: [TAVILY] });
    expect(await status()).toMatchObject({
      configPath: otherFile(),
      current: { models: { models: ["b/m"] } },
    });
    await disconnect();
    expect(read()).toEqual(ownFiles());
    expect(readOther()).toEqual(OWN_OTHER);
    expect((await status()).hasRegent).toBe(false);
  });

  it("one Disconnect cleans an earlier version's entry and a newly connected one", async () => {
    write(emptyFiles);
    await connectWithEarlierVersion({ plugins: [{ ...EXA, toolNames: ["renamed_tool"] }] });
    applyOther();
    await connect({ plugins: [TAVILY] });
    await disconnect();
    expect(read()).toEqual({ ...emptyFiles, approvals: { operonSkipMcpApprovals: {} } });
    expect(readOther()).toEqual(OWN_OTHER);
  });

  it.each([
    ["a provider", OWN_VERTEX],
    ["a gateway", OWN_GATEWAY],
  ])("Disconnect leaves the mode that %s of the user's own needs", async (_name, own) => {
    await connect();
    writeOther(own);
    applyOther();
    await disconnect();
    expect(read()).toEqual({
      ...ownFiles(),
      desktop: { ...ownFiles().desktop, deploymentMode: "3p" },
    });
    expect(readOther()).toEqual(own);
  });

  it("Disconnect leaves the mode their provider needs when Connect replaced it", async () => {
    await connect();
    writeOther(OWN_VERTEX);
    applyOther();
    await connect();
    await disconnect();
    expect(readOther()).toEqual(OWN_VERTEX);
    expect(read().desktop.deploymentMode).toBe("3p");
  });

  it.each([
    ["an earlier version's entry", connectWithEarlierVersion],
    [
      "a copy of a connected entry",
      async () => {
        await connect();
        fs.copyFileSync(filePaths().library, path.join(libraryDir(), "copy.json"));
      },
    ],
  ])("Disconnect leaves the mode their restored provider needs beside %s", async (_name, setUp) => {
    await setUp();
    writeOther(OWN_VERTEX);
    applyOther();
    await connect();
    await disconnect();
    expect(readOther()).toEqual(OWN_VERTEX);
    expect(read().desktop.deploymentMode).toBe("3p");
    expect((await status()).hasRegent).toBe(false);
  });

  it("Disconnect restores the mode Connect changed beside an earlier version's entry", async () => {
    await connectWithEarlierVersion();
    writeOther(OWN_VERTEX);
    applyOther();
    write({ desktop: ownFiles().desktop });
    await connect();
    await disconnect();
    expect(readOther()).toEqual(OWN_VERTEX);
    expect(read().desktop).toEqual(ownFiles().desktop);
  });

  it.each([
    ["the applied entry", "this version", otherFile, connect],
    ["the other entry", "this version", () => filePaths().library, connect],
    ["the applied entry", "an earlier version", otherFile, connectWithEarlierVersion],
    ["the other entry", "an earlier version", () => filePaths().library, connectWithEarlierVersion],
  ])(
    "Disconnect finishes the next time after %s from %s failed",
    async (_entry, _version, blockedFile, setUp) => {
      write(emptyFiles);
      for (const file of [filePaths().library, otherFile()]) fs.rmSync(file);
      const renamed = { plugins: [{ ...EXA, toolNames: ["renamed_tool"] }] };
      await setUp(renamed);
      applyOther();
      await setUp(renamed);
      const backup = `${blockedFile()}.regent.bak`;
      fs.mkdirSync(backup);
      const response = await cowork.DELETE(new Request("http://localhost/", { method: "DELETE" }));
      expect(response.status).toBe(500);
      expect((await status()).hasRegent).toBe(true);
      fs.rmdirSync(backup);
      await disconnect();
      expect(read()).toEqual(emptyFiles);
      expect(readOther()).toEqual({});
    },
  );
});

it("a second Disconnect keeps the backup of the connected setup", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  write(ownFiles());
  await connect();
  vi.advanceTimersByTime(60_000);
  await disconnect();
  const backup = `${filePaths().library}.regent.bak`;
  const connected = fs.readFileSync(backup, "utf8");
  expect(connected).toContain(REGENT_KEY);
  vi.advanceTimersByTime(60_000);
  await disconnect();
  expect(fs.readFileSync(backup, "utf8")).toBe(connected);
});

it("changes no file when nothing in them is Regent's", async () => {
  const files = ownFiles();
  Object.assign(files.library, OWN_GATEWAY, {
    isLocalDevMcpEnabled: true,
    managedMcpServers: [OWN_SERVER, PLAIN_SERVER, coworkPlugins.buildManagedMcpServers([EXA])[0]],
  });
  Object.assign(files.approvals.operonSkipMcpApprovals, { exa: true, plain: true });
  files.desktop.deploymentMode = "3p";
  write(files);
  const before = readText();
  expect(await status()).toMatchObject({ hasRegent: false, current: null });
  await disconnect();
  expect(readText()).toEqual(before);
  expect(fs.readdirSync(path.dirname(filePaths().library)).sort()).toEqual([
    "_meta.json",
    "applied.json",
  ]);
});
