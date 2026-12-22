import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTOML } from "confbox";
import * as grokBuild from "../../src/app/api/cli-tools/grok-build-settings/route.js";
import * as jcode from "../../src/app/api/cli-tools/jcode-settings/route.js";

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const REGENT_URL = "http://localhost:20128";

let home;
const jcodeConfig = () => path.join(home, ".jcode", "config.toml");
const jcodeEnv = (name = "regent") => path.join(home, ".config", "jcode", `provider-${name}.env`);
const grokConfig = () => path.join(home, ".grok", "config.toml");

const read = (file) => fs.readFileSync(file, "utf8");
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const replaceIn = (file, before, after) => {
  expect(read(file)).toContain(before);
  write(file, read(file).replace(before, after));
};
const filesHolding = (text) =>
  fs
    .readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".regent.bak"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => read(file).includes(text));

async function connect(route, options = {}) {
  const body = JSON.stringify({
    baseUrl: REGENT_URL,
    apiKey: REGENT_KEY,
    model: "a/m",
    models: ["a/m"],
    ...options,
  });
  const response = await route.POST(new Request("http://localhost/", { method: "POST", body }));
  expect(response.status).toBe(200);
}

async function disconnect(route) {
  const response = await route.DELETE(new Request("http://localhost/", { method: "DELETE" }));
  expect(response.status).toBe(200);
}

async function isConnected(route) {
  const response = await route.GET(new Request("http://localhost/"));
  return (await response.json()).hasRegent;
}

async function expectNothingToDisconnect(route, files) {
  const before = files.map(read);
  expect(await isConnected(route)).toBe(false);
  await disconnect(route);
  expect(files.map(read)).toEqual(before);
  for (const file of files) expect(fs.existsSync(`${file}.regent.bak`)).toBe(false);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-disconnect-jcode-grok-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("XDG_CONFIG_HOME", "");
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("disconnecting Jcode", () => {
  it("leaves no file, table or key behind", async () => {
    await connect(jcode);
    await connect(jcode, { models: ["a/next"] });
    expect(await isConnected(jcode)).toBe(true);
    await disconnect(jcode);
    expect(fs.existsSync(jcodeConfig())).toBe(false);
    expect(fs.existsSync(jcodeEnv())).toBe(false);
    expect(filesHolding(REGENT_KEY)).toEqual([]);
  });

  it("keeps the user's other providers, settings and variables", async () => {
    const config =
      "# mine\n[providers.mine] # local\nbase_url = 'http://localhost:11434/v1'\n\n\n  [ui]\n  theme = \"dark\" # best\n  since = 2026-01-02\n";
    const env = "# my own\nexport HTTP_PROXY=http://proxy.test\n\nMY_API_KEY='a b'\n";
    write(jcodeConfig(), config);
    write(jcodeEnv(), env);
    await connect(jcode);
    await connect(jcode, { models: ["a/next"] });
    await disconnect(jcode);
    expect(read(jcodeConfig())).toBe(config);
    expect(read(jcodeEnv())).toBe(env);
  });

  it("keeps the user's empty providers table and the comments around it", async () => {
    const config = "# mine\n[providers] # none yet\n\n# looks\n[ui]\ntheme = 'dark' # best\n";
    write(jcodeConfig(), config);
    await connect(jcode);
    await disconnect(jcode);
    expect(read(jcodeConfig())).toBe(config);
  });

  it("keeps the user's providers when they are written on one line", async () => {
    const config = 'providers = { mine = { base_url = "http://localhost:11434/v1" } }\n';
    write(jcodeConfig(), config);
    await connect(jcode);
    const { providers } = parseTOML(read(jcodeConfig()));
    expect(Object.keys(providers)).toEqual(["mine", "regent"]);
    await disconnect(jcode);
    expect(parseTOML(read(jcodeConfig()))).toEqual(parseTOML(config));
  });

  it("answers with an error when a key file can't be read", async () => {
    await connect(jcode);
    fs.mkdirSync(jcodeEnv("9router"));
    const response = await jcode.GET(new Request("http://localhost/"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to check jcode settings" });
  });

  it.each([false, true])("removes an earlier version's setup (updated: %s)", async (updated) => {
    const header = "# jcode provider environment variables\n";
    write(
      jcodeConfig(),
      `[providers.9router]\nbase_url = "${REGENT_URL}/v1"\n\n[providers.regent]\nbase_url = "${REGENT_URL}/v1"\n`,
    );
    write(jcodeEnv(), `${header}JCODE_REGENT_API_KEY="${REGENT_KEY}"\n`);
    write(jcodeEnv("9router"), `${header}MINE="1"\nJCODE_9ROUTER_API_KEY="${REGENT_KEY}"\n`);
    if (updated) await connect(jcode);
    expect(await isConnected(jcode)).toBe(true);
    await disconnect(jcode);
    expect(fs.existsSync(jcodeConfig())).toBe(false);
    expect(fs.existsSync(jcodeEnv())).toBe(false);
    expect(read(jcodeEnv("9router"))).toBe('MINE="1"\n');
  });

  it("removes a key that is all that is left of the setup", async () => {
    await connect(jcode);
    fs.rmSync(jcodeConfig());
    expect(await isConnected(jcode)).toBe(true);
    await disconnect(jcode);
    expect(fs.existsSync(jcodeEnv())).toBe(false);
    expect(await isConnected(jcode)).toBe(false);
  });

  it("changes nothing when only the user's own provider is there, on Regent's port too", async () => {
    write(jcodeConfig(), `# mine\n[providers.mine]\nbase_url = "${REGENT_URL}/v1"\n`);
    write(jcodeEnv(), "# jcode provider environment variables\nMINE=1\n");
    await expectNothingToDisconnect(jcode, [jcodeConfig(), jcodeEnv()]);
  });
});

describe("disconnecting Grok Build", () => {
  const subagentModels = { explore: { model: "a/small" }, plan: { model: "a/plan" } };
  const regentSection = (slot) =>
    `[model.${slot}]\nmodel = "a/m"\nbase_url = "${REGENT_URL}/v1"\napi_key = "${REGENT_KEY}"\n`;

  it("leaves no file behind when there was none", async () => {
    await connect(grokBuild, { subagentModels });
    await connect(grokBuild, { model: "a/next", subagentModels: { plan: { model: "a/plan" } } });
    expect(await isConnected(grokBuild)).toBe(true);
    await disconnect(grokBuild);
    expect(fs.existsSync(grokConfig())).toBe(false);
    expect(filesHolding(REGENT_KEY)).toEqual([]);
  });

  it.each([
    ["no default", "[ui]\nyolo = false\n\n\n\n# servers\n[mcp_servers.x]\nenabled = true\n"],
    [
      "a default",
      '[models] # mine\n  default = "grok-4.5" # best\n\n# servers\n[mcp_servers.x]\nurl = "$&"\n',
    ],
    ["only another model setting", '[models]\ndefault_reasoning_effort = "high"\n'],
    ["subagent models", '[subagents.models]\nexplore = "grok-4.5"\n\n[ui]\nyolo = false\n'],
  ])("gives back the same file when it had %s", async (_name, config) => {
    write(grokConfig(), config);
    await connect(grokBuild, { subagentModels });
    await connect(grokBuild, { model: "a/next", subagentModels });
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe(config);
  });

  it("brings back a default written in single quotes", async () => {
    write(grokConfig(), "[models]\ndefault = 'grok-4.5'\n");
    await connect(grokBuild);
    expect(parseTOML(read(grokConfig())).models).toEqual({ default: "regent" });
    await disconnect(grokBuild);
    expect(parseTOML(read(grokConfig()))).toEqual({ models: { default: "grok-4.5" } });
  });

  it("keeps a default the user set after connecting", async () => {
    write(grokConfig(), '[models]\ndefault = "grok-4.5"\n');
    await connect(grokBuild);
    replaceIn(grokConfig(), 'default = "regent"', 'default = "mine"');
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe('[models]\ndefault = "mine"\n');
  });

  it("brings back the default the user set between two connects", async () => {
    write(grokConfig(), '[models]\ndefault = "grok-4.5"\n');
    await connect(grokBuild);
    replaceIn(grokConfig(), 'default = "regent"', 'default = "mine"');
    await connect(grokBuild);
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe('[models]\ndefault = "mine"\n');
  });

  it("keeps what the user wrote below Regent's entry, and drops what they added to it", async () => {
    await connect(grokBuild);
    const own = "\n# servers\n[mcp_servers.x]\nenabled = true\n";
    replaceIn(
      grokConfig(),
      "\n[models]",
      `\n[model.regent.extra_headers]\nx = "1"\n${own}\n[models]`,
    );
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe(own);
  });

  it.each([
    ["an indented table", '  [mcp_servers.x]\n  url = "u"\n'],
    ["an indented array table", '\t[[mcp_servers.x]]\n\turl = "u"\n'],
    ["a table with quoted keys", '  [ "mcp_servers" . \'x\' ] # mine\n  url = "u"\n'],
    [
      "values that look like headers",
      '  [mcp_servers.x]\n  args = [\n    ["a"],\n    ["model"]\n  ]\n  note = """\n[model.regent]\n"""\n',
    ],
  ])("keeps %s below Regent's entry on update and disconnect", async (_name, own) => {
    await connect(grokBuild);
    replaceIn(grokConfig(), "\n[models]", `\n${own}\n[models]`);
    await connect(grokBuild, { model: "a/next" });
    expect(parseTOML(read(grokConfig())).model.regent.model).toBe("a/next");
    expect(read(grokConfig())).toContain(own);
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe(`\n${own}`);
  });

  it("removes the whole of an entry whose values span lines", async () => {
    await connect(grokBuild);
    replaceIn(grokConfig(), "\n[models]", 'tags = [\n  ["a"],\n  ["b"]\n]\n\n[models]');
    await disconnect(grokBuild);
    expect(fs.existsSync(grokConfig())).toBe(false);
  });

  it.each(['[model."regent"]', "[ model . 'regent' ]", "  [model.regent]"])(
    "updates and removes an entry another tool rewrote as %s",
    async (header) => {
      await connect(grokBuild);
      replaceIn(grokConfig(), "[model.regent]", header);
      await connect(grokBuild, { model: "a/next" });
      expect(parseTOML(read(grokConfig())).model.regent.model).toBe("a/next");
      replaceIn(grokConfig(), "[model.regent]", header);
      replaceIn(grokConfig(), "\n[models]", '\n[[model.regent.x]]\ny = "1"\n\n[models]');
      await disconnect(grokBuild);
      expect(fs.existsSync(grokConfig())).toBe(false);
    },
  );

  it("removes the entry below a list the user left open", async () => {
    const own = "[ui]\ntabs = [\n";
    write(grokConfig(), own);
    await connect(grokBuild);
    await connect(grokBuild);
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe(own);
  });

  it("keeps a model of the user's whose name only starts with Regent's", async () => {
    const own = '[model."regent.mine"]\nmodel = "m"\n\n[model.regent-mine]\nmodel = "m"\n';
    write(grokConfig(), own);
    await connect(grokBuild);
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe(own);
  });

  it.each(["regent", "9router"])("removes an earlier version's %s setup", async (name) => {
    const own = "[ui]\nyolo = false\n";
    const explore = `# ${name}-prev-subagent-explore = "__${name}_unset__"\n`;
    const earlier = [
      own,
      `${explore}${regentSection(name)}`,
      `[models]\ndefault = "${name}"\n`,
      regentSection(`${name}-explore`),
      `[subagents.models]\nexplore = "${name}-explore"\n`,
    ].join("\n");
    write(grokConfig(), earlier);
    expect(await isConnected(grokBuild)).toBe(true);
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe(own);

    write(grokConfig(), earlier);
    await connect(grokBuild, { subagentModels });
    await disconnect(grokBuild);
    expect(read(grokConfig())).toBe(own);
  });

  it("changes nothing when only the user's own models are there", async () => {
    write(
      grokConfig(),
      `[models]\ndefault = "mine"\n\n\n\n[model.mine]\nbase_url = "${REGENT_URL}/v1"\n`,
    );
    await expectNothingToDisconnect(grokBuild, [grokConfig()]);
  });
});
