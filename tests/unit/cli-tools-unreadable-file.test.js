import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import * as claude from "../../src/app/api/cli-tools/claude-settings/route.js";
import * as codewhale from "../../src/app/api/cli-tools/codewhale-settings/route.js";
import * as codex from "../../src/app/api/cli-tools/codex-settings/route.js";
import * as crush from "../../src/app/api/cli-tools/crush-settings/route.js";
import * as deepseek from "../../src/app/api/cli-tools/deepseek-tui-settings/route.js";
import * as droid from "../../src/app/api/cli-tools/droid-settings/route.js";
import * as forge from "../../src/app/api/cli-tools/forge-settings/route.js";
import * as omp from "../../src/app/api/cli-tools/omp-settings/route.js";
import * as pi from "../../src/app/api/cli-tools/pi-settings/route.js";
import * as smelt from "../../src/app/api/cli-tools/smelt-settings/route.js";

const SECRET = "sk-demo-next-to-the-mistake";
const REGENT_URL = "http://localhost:20128";
const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";

const json = {
  own: '{ "theme": "dark" }',
  mistakes: {
    "a syntax error": (text) => text.replace("{", `{ "note" "${SECRET}",`),
    "a comment": (text) => text.replace("{", `{ // ${SECRET}\n`),
    "a list at the top": () => `["${SECRET}"]`,
    "null at the top": () => "null",
  },
};
const toml = {
  own: 'theme = "dark"\n',
  mistakes: { "a syntax error": (text) => `${text}\nnote = "${SECRET}\n` },
};
const yaml = {
  own: "theme: dark\n",
  mistakes: {
    "a syntax error": (text) => `${text}\nnote: "${SECRET}\n`,
    "a list at the top": () => `- ${SECRET}\n`,
  },
};

const TOOLS = [
  { name: "Claude Code", route: claude, file: ".claude/settings.json", format: json },
  { name: "Codex", route: codex, file: ".codex/config.toml", format: toml },
  { name: "CodeWhale", route: codewhale, file: ".codewhale/config.toml", format: toml },
  { name: "Crush", route: crush, file: ".config/crush/crush.json", format: json },
  { name: "DeepSeek TUI", route: deepseek, file: ".deepseek/config.toml", format: toml },
  { name: "Droid", route: droid, file: ".factory/settings.json", format: json },
  { name: "Forge", route: forge, file: ".forge/config.toml", format: toml },
  { name: "Oh My Pi", route: omp, file: ".omp/agent/models.yml", format: yaml },
  { name: "Pi", route: pi, file: ".pi/agent/models.json", format: json },
  { name: "Smelt", route: smelt, file: ".smelt/config.json", format: json },
];

let home;
let dataDir;
let logged;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-unreadable-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-unreadable-data-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("XDG_CONFIG_HOME", "");
  vi.stubEnv("DATA_DIR", dataDir);
  logged = [];
  for (const level of ["log", "info", "warn", "error"]) {
    vi.spyOn(console, level).mockImplementation((...args) => logged.push(inspect(args)));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const inHome = (file) => path.join(home, file);
const read = (file) => fs.readFileSync(inHome(file), "utf8");
const write = (file, text) => {
  fs.mkdirSync(path.dirname(inHome(file)), { recursive: true });
  fs.writeFileSync(inHome(file), text);
};

const everyFile = () =>
  fs
    .readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => [file, fs.readFileSync(file, "latin1")]);

const connect = ({ route }) =>
  route.POST(
    new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({
        baseUrl: REGENT_URL,
        apiKey: REGENT_KEY,
        model: "a/m",
        env: { ANTHROPIC_BASE_URL: REGENT_URL, ANTHROPIC_AUTH_TOKEN: REGENT_KEY },
        exaMcpEnabled: true,
      }),
    }),
  );
const disconnect = ({ route }) =>
  route.DELETE(new Request("http://localhost/", { method: "DELETE" }));
const status = async ({ route }) => (await route.GET(new Request("http://localhost/"))).json();

async function expectRefusal(response, file) {
  expect(response.status).toBe(409);
  const { error } = await response.json();
  const message = error.message ?? error;
  expect(message).toContain(inHome(file));
  expect(message).toContain("left as it was");
  expect(message + logged.join("\n")).not.toContain(SECRET);
}

async function expectNothingChanges(tool, unreadableFile, actions = [connect, disconnect]) {
  const before = everyFile();
  for (const act of actions) {
    await expectRefusal(await act(tool), unreadableFile);
    expect(everyFile()).toEqual(before);
  }
}

describe.each(TOOLS)("$name, when its settings file can't be read", (tool) => {
  const { file, format } = tool;

  it.each(Object.entries(format.mistakes))("leaves a file with %s alone", async (_, breakText) => {
    write(file, breakText(format.own));
    await expectNothingChanges(tool, file);

    write(file, format.own);
    expect((await connect(tool)).status).toBe(200);
    write(file, breakText(read(file)));
    await expectNothingChanges(tool, file);
    expect(await status(tool)).toMatchObject({ installed: true, hasRegent: false });
  });

  it.skipIf(process.getuid?.() === 0)("leaves a file it may not open alone", async () => {
    write(file, format.own);
    fs.chmodSync(inHome(file), 0o000);
    await expectRefusal(await connect(tool), file);
    await expectRefusal(await disconnect(tool), file);
    expect(await status(tool)).toMatchObject({ installed: true, hasRegent: false });
    fs.chmodSync(inHome(file), 0o600);
    expect(everyFile()).toEqual([[inHome(file), format.own]]);
  });

  it("leaves a file that isn't valid UTF-8 alone", async () => {
    write(file, Buffer.from(format.own.replace("dark", "d\u00e4rk"), "latin1"));
    await expectNothingChanges(tool, file);
  });

  it.each([
    ["missing", null],
    ["empty", ""],
    ["blank", " \n\t\n"],
  ])("connects when the file is %s", async (_, text) => {
    if (text !== null) write(file, text);
    expect((await disconnect(tool)).status).toBe(200);
    expect((await connect(tool)).status).toBe(200);
    expect(await status(tool)).toMatchObject({ installed: true, hasRegent: true });
  });
});

describe.each(TOOLS.filter(({ format }) => format === json))("$name", (tool) => {
  it("accepts trailing commas and keeps a comma inside a string", async () => {
    write(tool.file, '{ "own": "a,}", "list": [1, 2,], }');
    expect((await connect(tool)).status).toBe(200);
    expect(await status(tool)).toMatchObject({ hasRegent: true });
    expect((await disconnect(tool)).status).toBe(200);
    expect(JSON.parse(read(tool.file))).toMatchObject({ own: "a,}", list: [1, 2] });
  });
});

describe("a tool with several files changes none of them", () => {
  const [claudeCode, codexCli] = TOOLS;
  const LEGACY_AUTH = JSON.stringify({ OPENAI_API_KEY: REGENT_KEY, auth_mode: "apikey" });

  it("when Claude Code's .claude.json can't be read", async () => {
    await connect(claudeCode);
    write(".claude.json", json.mistakes["a syntax error"](read(".claude.json")));
    await expectNothingChanges(claudeCode, ".claude.json");
  });

  it("when Claude Code's settings.json can't be read", async () => {
    await connect(claudeCode);
    write(claudeCode.file, json.mistakes["a syntax error"](read(claudeCode.file)));
    await expectNothingChanges(claudeCode, claudeCode.file);
  });

  it("when Codex's config.toml can't be read", async () => {
    await connect(codexCli);
    write(".codex/auth.json", LEGACY_AUTH);
    write(codexCli.file, toml.mistakes["a syntax error"](read(codexCli.file)));
    await expectNothingChanges(codexCli, codexCli.file);
  });

  it("when Codex's auth.json can't be read on Disconnect", async () => {
    await connect(codexCli);
    write(".codex/auth.json", json.mistakes["a syntax error"](LEGACY_AUTH));
    await expectNothingChanges(codexCli, ".codex/auth.json", [disconnect]);
  });

  it("when a Codex profile that Connect would move to the new provider can't be read", async () => {
    write(codexCli.file, toml.own);
    const profile = ".codex/work.config.toml";
    write(profile, toml.mistakes["a syntax error"]('model_provider = "9router"\n'));
    await expectNothingChanges(codexCli, profile, [connect]);
  });

  it.skipIf(process.getuid?.() === 0)("when a Codex profile may not be opened", async () => {
    const config = '[model_providers.9router]\nname = "9Router"\n';
    write(codexCli.file, config);
    const profile = ".codex/work.config.toml";
    write(profile, 'model_provider = "9router"\n');
    fs.chmodSync(inHome(profile), 0o000);
    await expectRefusal(await connect(codexCli), profile);
    expect(read(codexCli.file)).toBe(config);
  });
});

it.each(TOOLS)("Disconnect leaves $name's file alone when Regent isn't in it", async (tool) => {
  for (const text of [tool.format.own, " \n"]) {
    write(tool.file, text);
    const before = everyFile();
    expect((await disconnect(tool)).status).toBe(200);
    expect(everyFile()).toEqual(before);
  }
});
