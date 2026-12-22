import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "fs";
import os from "os";
import path from "path";
import { createApiKey } from "@/lib/db/index.js";
import { DELETE, POST } from "../../src/app/api/cli-tools/claude-settings/route.js";
import { removeConfigFile, restoreBackups } from "../../src/app/api/cli-tools/configFile.js";

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const REGENT_URL = "http://localhost:20128/v1";
const OTHER_KEY = "sk-other-vendor-token";
const OTHER_URL = "https://llm.example.com";
const EXA = { type: "http", url: "https://mcp.exa.ai/mcp" };
const REGENT_ENV = {
  ANTHROPIC_BASE_URL: REGENT_URL,
  ANTHROPIC_AUTH_TOKEN: REGENT_KEY,
  ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/claude-opus-5",
  API_TIMEOUT_MS: "600000",
};

let home;
const settingsFile = () => path.join(home, ".claude", "settings.json");
const mcpFile = () => path.join(home, ".claude.json");
const recordFile = () => path.join(home, "data", "cli-tool-values.json");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const editEnv = (env) => {
  const settings = read(settingsFile());
  write(settingsFile(), { ...settings, env: { ...settings.env, ...env } });
};

const post = (options) => {
  const body = JSON.stringify({ env: REGENT_ENV, exaMcpEnabled: true, ...options });
  return POST(new Request("http://localhost/", { method: "POST", body }));
};
const requestDisconnect = (headers = {}) =>
  DELETE(new Request("http://localhost/", { method: "DELETE", headers }));

async function connect(options = {}) {
  expect((await post(options)).status).toBe(200);
}

async function disconnect(headers) {
  expect((await requestDisconnect(headers)).status).toBe(200);
  return read(settingsFile());
}

function failWritesTo(target) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { writeFile } = fs.promises;
  return vi
    .spyOn(fs.promises, "writeFile")
    .mockImplementation((file, ...rest) =>
      file === target ? Promise.reject(new Error("disk full")) : writeFile(file, ...rest),
    );
}

const refuse = () => {
  throw Object.assign(new Error("read-only"), { code: "EACCES" });
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-disconnect-"));
  fs.mkdirSync(path.dirname(settingsFile()));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("disconnecting a recorded Claude Code setup", () => {
  it("removes every value Regent wrote and nothing else", async () => {
    write(settingsFile(), { theme: "dark", env: { KEEP: "1" } });
    write(mcpFile(), { projects: {}, mcpServers: { mine: { command: "x" } } });
    await connect({ autoCompactWindow: "198000", compactModel: "openai/a" });
    expect(read(mcpFile()).mcpServers.exa).toEqual(EXA);
    expect(await disconnect()).toEqual({ theme: "dark", env: { KEEP: "1" } });
    expect(read(mcpFile())).toEqual({ projects: {}, mcpServers: { mine: { command: "x" } } });
  });

  it("keeps values the user changed after connecting", async () => {
    await connect();
    const changed = {
      ANTHROPIC_BASE_URL: OTHER_URL,
      ANTHROPIC_AUTH_TOKEN: OTHER_KEY,
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-mine",
      API_TIMEOUT_MS: "1000",
    };
    editEnv(changed);
    expect((await disconnect()).env).toEqual(changed);
  });

  it("keeps another address and key of this same server the user switched to", async () => {
    vi.stubEnv("BASE_URL", "https://tunnel.example.com");
    const { key } = await createApiKey("second", "0123456789abcdef");
    await connect();
    editEnv({ ANTHROPIC_AUTH_TOKEN: key });
    await connect();
    const switched = {
      ANTHROPIC_BASE_URL: "https://tunnel.example.com/v1",
      ANTHROPIC_AUTH_TOKEN: key,
    };
    editEnv(switched);
    expect((await disconnect()).env).toEqual(switched);
  });

  it("keeps values the user had set before connecting, even equal to Regent's", async () => {
    const own = { API_TIMEOUT_MS: "600000", ANTHROPIC_AUTH_TOKEN: OTHER_KEY };
    write(settingsFile(), { env: own });
    write(mcpFile(), { mcpServers: { exa: EXA } });
    await connect();
    await connect();
    expect((await disconnect()).env).toEqual(own);
    expect(read(mcpFile()).mcpServers.exa).toEqual(EXA);
  });

  it.each([true, false])("leaves the user's own exa server alone (toggle %s)", async (toggle) => {
    const ownExa = { type: "http", url: "https://mcp.exa.ai/mcp?exaApiKey=mine" };
    write(mcpFile(), { mcpServers: { exa: ownExa } });
    await connect({ exaMcpEnabled: toggle });
    expect(read(mcpFile()).mcpServers.exa).toEqual(ownExa);
    await disconnect();
    expect(read(mcpFile()).mcpServers.exa).toEqual(ownExa);
  });

  it("removes Regent's exa server when web search is switched off or settings.json is gone", async () => {
    await connect();
    await connect({ exaMcpEnabled: false });
    expect(read(mcpFile())).toEqual({});
    await connect();
    fs.rmSync(settingsFile());
    expect((await requestDisconnect()).status).toBe(200);
    expect(read(mcpFile())).toEqual({});
  });

  it("still knows whose values are whose after Restore previous", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await connect();
    editEnv({ ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-mine" });
    now.mockReturnValue(2_000_000);
    await disconnect();
    await restoreBackups("claude");
    expect(Object.keys(read(recordFile())).sort()).toEqual([settingsFile(), mcpFile()].sort());
    expect(read(settingsFile()).env.ANTHROPIC_AUTH_TOKEN).toBe(REGENT_KEY);
    expect((await disconnect()).env).toEqual({ ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-mine" });
  });

  it("stores no value in clear, in an owner-only file", async () => {
    await connect();
    const record = fs.readFileSync(recordFile(), "utf8");
    for (const value of Object.values(REGENT_ENV)) expect(record).not.toContain(value);
    if (process.platform !== "win32") expect(fs.statSync(recordFile()).mode & 0o777).toBe(0o600);
  });
});

describe("disconnecting after a write failed", () => {
  const moved = {
    env: {
      ...REGENT_ENV,
      ANTHROPIC_BASE_URL: "https://tunnel.example.com",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "openai/b",
    },
  };

  it("removes the values still in the file when an update never reached it", async () => {
    await connect();
    const failing = failWritesTo(settingsFile());
    expect((await post(moved)).status).toBe(500);
    failing.mockRestore();
    expect(await disconnect()).toEqual({});
  });

  it("still keeps the user's changes when a failed disconnect is retried", async () => {
    await connect();
    editEnv({ ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-mine" });
    const failing = failWritesTo(settingsFile());
    expect((await requestDisconnect()).status).toBe(500);
    failing.mockRestore();
    expect(await disconnect()).toEqual({
      env: { ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-mine" },
    });
  });

  it("forgets a removed config file only once it is gone", async () => {
    await connect();
    const recorded = read(recordFile())[settingsFile()];
    const failing = vi.spyOn(fs.promises, "rm").mockRejectedValue(new Error("busy"));
    await expect(removeConfigFile("claude", settingsFile())).rejects.toThrow("busy");
    failing.mockRestore();
    expect(read(recordFile())[settingsFile()]).toEqual(recorded);
    await removeConfigFile("claude", settingsFile());
    expect(read(recordFile())).not.toHaveProperty([settingsFile()]);
  });

  it("removes an update made while the data folder was read-only", async () => {
    await connect();
    const failing = vi.spyOn(fs, "renameSync").mockImplementation(refuse);
    await connect(moved);
    failing.mockRestore();
    expect(await disconnect()).toEqual({});
  });
});

describe("disconnecting a Claude Code setup nothing was recorded about", () => {
  it("removes the address the dashboard was opened on", async () => {
    write(settingsFile(), { env: { ANTHROPIC_BASE_URL: "http://localhost:8080/v1" } });
    expect(await disconnect({ origin: "http://localhost:8080" })).toEqual({});
  });

  it.each([
    ["a local address and key", REGENT_ENV],
    [
      "a key on a custom domain",
      { ...REGENT_ENV, ANTHROPIC_BASE_URL: "https://ai.example.com/v1" },
    ],
    ["an address without a key", { ANTHROPIC_BASE_URL: "http://127.0.0.1:20128/v1" }],
    ["the old placeholder key", { ...REGENT_ENV, ANTHROPIC_AUTH_TOKEN: "sk_9router" }],
  ])("removes %s", async (_name, env) => {
    write(settingsFile(), { theme: "dark", env });
    write(mcpFile(), { mcpServers: { exa: EXA } });
    expect(await disconnect()).toEqual({ theme: "dark" });
    expect(read(mcpFile())).toEqual({});
  });

  it.each([OTHER_URL, "http://localhost:4000"])("keeps a setup on %s", async (address) => {
    const env = { ...REGENT_ENV, ANTHROPIC_BASE_URL: address, ANTHROPIC_AUTH_TOKEN: OTHER_KEY };
    write(settingsFile(), { env });
    write(mcpFile(), { mcpServers: { exa: EXA } });
    expect(await disconnect()).toEqual({ env });
    expect(read(mcpFile()).mcpServers.exa).toEqual(EXA);
  });

  it("keeps another vendor's token and the user's own timeout next to Regent's address", async () => {
    const own = { ANTHROPIC_AUTH_TOKEN: OTHER_KEY, API_TIMEOUT_MS: "1000" };
    write(settingsFile(), { env: { ...REGENT_ENV, ...own } });
    expect((await disconnect()).env).toEqual(own);
  });

  it("takes over the old setup when it is updated", async () => {
    write(settingsFile(), { env: REGENT_ENV });
    write(mcpFile(), { mcpServers: { exa: EXA } });
    await connect();
    editEnv({ ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-mine" });
    expect((await disconnect()).env).toEqual({ ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-mine" });
    expect(read(mcpFile())).toEqual({});
  });
});

describe("disconnecting with a damaged record", () => {
  it.each([
    ["missing", () => fs.rmSync(recordFile())],
    ["cut short", () => fs.writeFileSync(recordFile(), '{"')],
    ["of another shape", () => write(recordFile(), { [settingsFile()]: "x", [mcpFile()]: [] })],
    [
      "a folder",
      () => {
        fs.rmSync(recordFile());
        fs.mkdirSync(recordFile());
      },
    ],
  ])("falls back to recognising Regent's setup when it is %s", async (_name, damage) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await connect();
    damage();
    expect((await disconnect()).env).toBeUndefined();
    expect(read(mcpFile())).toEqual({});
  });
});
