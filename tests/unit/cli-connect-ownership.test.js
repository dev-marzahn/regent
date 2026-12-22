import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DELETE, POST } from "../../src/app/api/cli-tools/claude-settings/route.js";

const require = createRequire(import.meta.url);
const { TOOLS } = require("../../cli/src/cli/commands/connectTools.js");

const DASHBOARD_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const LAUNCHER = {
  baseUrl: "http://gw.test:20128",
  apiKey: "sk-fedcba9876543210-zyxwvutsrqponmlkjihgfedc-01234567",
  model: "cc/claude-sonnet-5",
  claudeModels: { ANTHROPIC_DEFAULT_SONNET_MODEL: "cc/claude-sonnet-5" },
};
const OTHER_ENTRY = { salt: "salt", fingerprints: { "env.KEY": "fingerprint" } };

let home;
const claude = TOOLS.find(({ id }) => id === "claude");
const settingsFile = () => path.join(home, ".claude", "settings.json");
const otherFile = () => path.join(home, "other.json");
const codexProfile = () => path.join(home, ".codex", "work.config.toml");
const recordFile = (dataDir = path.join(home, "data")) =>
  path.join(dataDir, "cli-tool-values.json");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function recordFiles(files, file = recordFile()) {
  const entries = [...files, otherFile()].map((name) => [name, OTHER_ENTRY]);
  writeFile(file, JSON.stringify(Object.fromEntries(entries)));
}

async function connectInDashboard() {
  const env = {
    ANTHROPIC_BASE_URL: "http://localhost:20128/v1",
    ANTHROPIC_AUTH_TOKEN: DASHBOARD_KEY,
    ANTHROPIC_MODEL: "cc/claude-opus-5",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/claude-opus-5",
    API_TIMEOUT_MS: "600000",
  };
  const body = JSON.stringify({ env, autoCompactWindow: "200000" });
  const response = await POST(new Request("http://localhost/", { method: "POST", body }));
  expect(response.status).toBe(200);
}

async function disconnectInDashboard() {
  const response = await DELETE(new Request("http://localhost/", { method: "DELETE" }));
  expect(response.status).toBe(200);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "connect-ownership-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("APPDATA", path.join(home, "AppData", "Roaming"));
  vi.stubEnv("XDG_CONFIG_HOME", "");
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("the dashboard's ownership record after the launcher wrote a tool's settings", () => {
  it("lets Disconnect remove what the launcher wrote over a dashboard setup", async () => {
    writeFile(settingsFile(), JSON.stringify({ theme: "dark", env: { KEEP: "1" } }));
    await connectInDashboard();

    await claude.apply(LAUNCHER);
    expect(readJson(settingsFile()).env.ANTHROPIC_AUTH_TOKEN).toBe(LAUNCHER.apiKey);

    await disconnectInDashboard();
    expect(readJson(settingsFile())).toEqual({
      theme: "dark",
      hasCompletedOnboarding: true,
      env: { KEEP: "1" },
    });
  });

  it.each([
    ["a launcher reset", async () => {}],
    ["a launcher reset and a new dashboard connect", connectInDashboard],
  ])("lets Disconnect remove what the dashboard wrote after %s", async (_name, afterReset) => {
    const own = { theme: "dark", env: { KEEP: "1" } };
    writeFile(settingsFile(), JSON.stringify(own));
    await connectInDashboard();

    await claude.reset();
    await afterReset();

    await disconnectInDashboard();
    expect(readJson(settingsFile())).toEqual(own);
  });

  it.each(TOOLS)("forgets only the files $id wrote on connect", async (tool) => {
    writeFile(codexProfile(), 'model_provider = "9router"\n');
    recordFiles([...tool.paths(), codexProfile()]);
    const written = await tool.apply(LAUNCHER);
    const untouched = [codexProfile(), otherFile()].filter((file) => !written.includes(file));
    expect(readJson(recordFile())).toEqual(
      Object.fromEntries(untouched.map((file) => [file, OTHER_ENTRY])),
    );
  });

  it.each(TOOLS)("is unchanged by a reset of $id", async (tool) => {
    recordFiles(await tool.apply(LAUNCHER));
    const before = readJson(recordFile());
    expect(await tool.reset()).toEqual(tool.paths());
    expect(readJson(recordFile())).toEqual(before);
  });

  it.each([".regent", ".9router"])("is found in ~/%s when no data folder is set", async (name) => {
    vi.stubEnv("DATA_DIR", "");
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const record = recordFile(path.join(home, name));
    recordFiles([settingsFile()], record);
    await claude.apply(LAUNCHER);
    expect(Object.keys(readJson(record))).toEqual([otherFile()]);
  });

  it("is not created by a connect or reset", async () => {
    await claude.apply(LAUNCHER);
    await claude.reset();
    expect(fs.existsSync(path.join(home, "data"))).toBe(false);
  });

  it("does not stop a connect or reset when it can't be written", async () => {
    recordFiles([settingsFile()]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { writeFileSync } = fs;
    vi.spyOn(fs, "writeFileSync").mockImplementation((file, ...rest) => {
      if (String(file).startsWith(recordFile())) {
        throw Object.assign(new Error("read-only"), { code: "EACCES" });
      }
      writeFileSync(file, ...rest);
    });

    await claude.apply(LAUNCHER);
    expect(readJson(settingsFile()).env.ANTHROPIC_AUTH_TOKEN).toBe(LAUNCHER.apiKey);
    await claude.reset();
    expect(readJson(settingsFile())).toEqual({ hasCompletedOnboarding: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
