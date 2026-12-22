import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import * as cline from "../../src/app/api/cli-tools/cline-settings/route.js";
import * as grokBuild from "../../src/app/api/cli-tools/grok-build-settings/route.js";
import * as jcode from "../../src/app/api/cli-tools/jcode-settings/route.js";
import * as kilo from "../../src/app/api/cli-tools/kilo-settings/route.js";
import vscodePaths from "../../cli/src/cli/utils/vscodePaths.js";

const SECRET = "sk-demo-next-to-the-mistake";
const REGENT_URL = "http://localhost:20128";
const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";

let home;
let dataDir;
let logged;

const inHome = (file) => () => path.join(home, file);
const kiloAuth = inHome(".local/share/kilo/auth.json");
const vscodeSettings = () => path.join(vscodePaths.vscodeUserDir(), "settings.json");
const clineState = inHome(".cline/data/globalState.json");
const clineSecrets = inHome(".cline/data/secrets.json");
const jcodeConfig = inHome(".jcode/config.toml");
const jcodeEnv = inHome(".config/jcode/provider-regent.env");
const jcodeLegacyEnv = inHome(".config/jcode/provider-9router.env");
const grokConfig = inHome(".grok/config.toml");

const json = {
  own: '{ "theme": "dark" }',
  breakText: (text) => text.replace("{", `{ "note" "${SECRET}",`),
};
const toml = {
  own: 'theme = "dark"\n',
  breakText: (text) => `${text}\nnote = "${SECRET}\n`,
};
const env = {
  own: "MINE=1\n",
  breakText: (text) => Buffer.from(`${text}# ${SECRET} \u00e9\n`, "latin1"),
};

const FILES = [
  { name: "Kilo's auth.json", route: kilo, file: kiloAuth, format: json },
  { name: "Kilo's VS Code settings", route: kilo, file: vscodeSettings, format: json },
  { name: "Cline's globalState.json", route: cline, file: clineState, format: json },
  { name: "Cline's secrets.json", route: cline, file: clineSecrets, format: json },
  { name: "Jcode's config.toml", route: jcode, file: jcodeConfig, format: toml },
  { name: "Jcode's key file", route: jcode, file: jcodeEnv, format: env },
  { name: "Jcode's earlier key file", route: jcode, file: jcodeLegacyEnv, format: env },
  { name: "Grok Build's config.toml", route: grokBuild, file: grokConfig, format: toml },
];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-unreadable-editors-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-unreadable-editors-data-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("APPDATA", path.join(home, "AppData"));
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

const read = (file) => fs.readFileSync(file(), "utf8");
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), text);
};
const everyFile = () =>
  fs
    .readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => [file, fs.readFileSync(file, "latin1")]);

const connect = (route, { model = "a/m", apiKey = REGENT_KEY, subagentModels } = {}) =>
  route.POST(
    new Request("http://localhost/", {
      method: "POST",
      body: JSON.stringify({ baseUrl: REGENT_URL, apiKey, model, models: [model], subagentModels }),
    }),
  );
const disconnect = (route) => route.DELETE(new Request("http://localhost/", { method: "DELETE" }));
const status = async (route) => {
  const response = await route.GET(new Request("http://localhost/"));
  expect(response.status).toBe(200);
  return response.json();
};

async function expectNothingChanges(route, unreadableFile) {
  const before = everyFile();
  for (const act of [connect, disconnect]) {
    const response = await act(route);
    expect(response.status).toBe(409);
    const { error } = await response.json();
    expect(error).toContain(unreadableFile());
    expect(error).toContain("left as it was");
    expect(error + logged.join("\n")).not.toContain(SECRET);
    expect(everyFile()).toEqual(before);
  }
}

describe.each(FILES)("$name", ({ route, file, format }) => {
  it("stays as it was, like the tool's other files, when it can't be read", async () => {
    write(file, format.breakText(format.own));
    await expectNothingChanges(route, file);

    write(file, format.own);
    expect((await connect(route)).status).toBe(200);
    write(file, format.breakText(read(file)));
    await expectNothingChanges(route, file);
    expect(await status(route)).toMatchObject({ installed: true });
  });

  it.each([
    ["missing", null],
    ["empty", ""],
    ["blank", " \n\t\n"],
  ])("is no obstacle when it is %s", async (_, text) => {
    if (text !== null) write(file, text);
    const before = everyFile();
    expect((await disconnect(route)).status).toBe(200);
    expect(everyFile()).toEqual(before);
    expect((await connect(route)).status).toBe(200);
    expect(await status(route)).toMatchObject({ installed: true, hasRegent: true });
  });
});

it.each([
  ["Kilo", kilo, kiloAuth, json],
  ["Cline", cline, clineState, json],
  ["Jcode", jcode, jcodeConfig, toml],
  ["Grok Build", grokBuild, grokConfig, toml],
])(
  "%s reads as installed, not connected, while its file is broken",
  async (_, route, file, format) => {
    write(file, format.breakText(format.own));
    expect(await status(route)).toMatchObject({ installed: true, hasRegent: false, current: null });
  },
);

describe("VS Code's settings with Kilo", () => {
  const own = [
    "{",
    "\t// bigger on this screen",
    '\t"editor.fontSize": 14, "x": [1,2 ,3],',
    "\t/* logs */",
    '\t"files.exclude": { "**/*.log": true, }, // hide',
    "}",
    "",
  ];
  const connected = (model) => [
    ...own.slice(0, 5),
    '\t"kilocode.customProvider": {',
    `\t\t"name": "Elizabeth's Proxy",`,
    `\t\t"baseURL": "${REGENT_URL}/v1",`,
    `\t\t"apiKey": "${REGENT_KEY}"`,
    "\t},",
    `\t"kilocode.defaultModel": "${model}",`,
    ...own.slice(5),
  ];

  it("keep their comments and layout on Connect, Update and Disconnect", async () => {
    write(vscodeSettings, own.join("\r\n"));
    await connect(kilo);
    expect(read(vscodeSettings)).toBe(connected("a/m").join("\r\n"));
    await connect(kilo, { model: "a/next" });
    expect(read(vscodeSettings)).toBe(connected("a/next").join("\r\n"));
    await disconnect(kilo);
    expect(read(vscodeSettings)).toBe(own.join("\r\n"));
  });

  it("don't hide that the CLI is connected when they can't be read", async () => {
    await connect(kilo);
    write(vscodeSettings, json.breakText(read(vscodeSettings)));
    expect(await status(kilo)).toMatchObject({
      hasRegent: true,
      current: { models: { model: "a/m" } },
    });
  });

  it("are left alone when they can be read but not written, and Kilo still connects", async () => {
    write(vscodeSettings, own.join("\n"));
    fs.mkdirSync(`${vscodeSettings()}.regent.bak`);
    expect((await connect(kilo)).status).toBe(200);
    expect(await status(kilo)).toMatchObject({ hasRegent: true });
    expect(read(vscodeSettings)).toBe(own.join("\n"));
  });
});

describe.each([
  ["Jcode", jcode, jcodeConfig],
  ["Grok Build", grokBuild, grokConfig],
])("%s's Connect with a line break in the key", (_, route, file) => {
  it.each([
    ["no settings yet", null],
    ["settings of the user's own", toml.own],
  ])("gives the reason and changes nothing, with %s", async (_, text) => {
    if (text !== null) write(file, text);
    const before = everyFile();
    const response = await connect(route, { apiKey: `${SECRET}\nB=1` });
    expect(everyFile()).toEqual(before);
    expect(response.status).toBe(400);
    const { error } = await response.json();
    expect(error).toContain("must not contain control characters or line breaks");
    expect(error + logged.join("\n")).not.toContain(SECRET);
  });
});

it.each([
  ['models = { default = "mine" }\n', "under [models]"],
  ['models.default = "mine"\n', "under [models]"],
  ['[models]\n"default" = "mine"\n', "plain one-line strings"],
  ["[models]\ndefault = '''mine'''\n", "plain one-line strings"],
  ['[model]\nregent = { model = "mine" }\n', "model.regent or"],
  ['model.regent.model = "mine"\n', "with dotted keys"],
  [
    '[model]\nregent-explore = { model = "mine" }\n',
    "model.regent-<type> set inline",
    { explore: "a/m" },
  ],
])(
  "Grok Build's Connect refuses a file it would break: %j",
  async (config, advice, subagentModels) => {
    write(grokConfig, config);
    const before = everyFile();
    const response = await connect(grokBuild, { subagentModels });
    expect(response.status).toBe(409);
    const { error } = await response.json();
    expect(error).toContain(grokConfig());
    expect(error).toContain(advice);
    expect(everyFile()).toEqual(before);
  },
);
