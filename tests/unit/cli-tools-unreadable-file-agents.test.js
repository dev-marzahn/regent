import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import * as cowork from "../../src/app/api/cli-tools/cowork-settings/route.js";
import * as hermesProfiles from "../../src/app/api/cli-tools/hermes-profiles/route.js";
import * as hermes from "../../src/app/api/cli-tools/hermes-settings/route.js";
import * as openclaw from "../../src/app/api/cli-tools/openclaw-settings/route.js";
import * as opencode from "../../src/app/api/cli-tools/opencode-settings/route.js";

const SECRET = "sk-demo-next-to-the-mistake";
const REGENT_URL = "http://localhost:20128/v1";
const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";

const APP_SUPPORT = process.platform === "darwin" ? "Library/Application Support" : ".config";
const COWORK_ROOT = `${APP_SUPPORT}/Claude-3p`;
const COWORK_META = `${COWORK_ROOT}/configLibrary/_meta.json`;
const COWORK_APPLIED = `${COWORK_ROOT}/configLibrary/mine.json`;
const COWORK_APP = `${COWORK_ROOT}/config.json`;
const COWORK_DESKTOP = `${APP_SUPPORT}/Claude/claude_desktop_config.json`;
const AGENT_FILE = "agents/writer/models.json";

const jsonMistakes = {
  "a syntax error": (text) => text.replace("{", `{ "note" "${SECRET}",`),
  "a comment": (text) => text.replace("{", `{ // ${SECRET}\n`),
};
const yamlMistakes = { "a syntax error": (text) => `${text}\nnote: "${SECRET}\n` };
const OWN_JSON = '{ "theme": "dark" }';

let home;
let logged;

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

const DASHBOARD = "http://localhost/";
const post = (route, options) => {
  const connection = { baseUrl: REGENT_URL, apiKey: REGENT_KEY, model: "a/m", models: ["a/m"] };
  const body = JSON.stringify({ ...connection, ...options });
  return route.POST(new Request(DASHBOARD, { method: "POST", body }));
};
const connect = ({ route }) => post(route);
const update = ({ route }) => post(route, { model: "a/next", models: ["a/next"] });
const disconnect = ({ route }) => route.DELETE(new Request(DASHBOARD, { method: "DELETE" }));
const removeOneModel = ({ route }) =>
  route.DELETE(new Request(`${DASHBOARD}?model=a/m`, { method: "DELETE" }));
const clearActiveModel = ({ route }) =>
  route.PATCH(new Request(DASHBOARD, { method: "PATCH", body: '{ "clearActiveModel": true }' }));
const status = async ({ route }) => (await route.GET(new Request(DASHBOARD))).json();

const EVERY_ACTION = [update, disconnect];

const OPENCODE = {
  name: "OpenCode",
  route: opencode,
  file: ".config/opencode/opencode.json",
  own: OWN_JSON,
  mistakes: jsonMistakes,
  actions: [...EVERY_ACTION, clearActiveModel, removeOneModel],
};
const OPENCLAW = {
  name: "OpenClaw",
  route: openclaw,
  file: ".openclaw/openclaw.json",
  own: OWN_JSON,
  mistakes: jsonMistakes,
  actions: EVERY_ACTION,
};
const COWORK = {
  name: "Cowork",
  route: cowork,
  file: COWORK_APPLIED,
  own: OWN_JSON,
  mistakes: jsonMistakes,
  actions: EVERY_ACTION,
  setUp: () => write(COWORK_META, '{ "appliedId": "mine" }'),
};
const HERMES = {
  name: "Hermes",
  route: hermes,
  file: ".hermes/config.yaml",
  own: "agent:\n  max_turns: 60\n",
  mistakes: yamlMistakes,
  actions: EVERY_ACTION,
};
const TOOLS = [OPENCODE, OPENCLAW, COWORK, HERMES];

async function expectNothingChanges(tool, unreadableFile, actions = tool.actions) {
  const before = everyFile();
  for (const act of actions) {
    const response = await act(tool);
    expect(response.status).toBe(409);
    const { error } = await response.json();
    expect(error).toContain(inHome(unreadableFile));
    expect(error).toContain("left as it was");
    expect(error + logged.join("\n")).not.toContain(SECRET);
    expect(everyFile()).toEqual(before);
  }
}

async function connectAndBreak(tool, file, breakText) {
  expect((await connect(tool)).status).toBe(200);
  write(file, breakText(read(file)));
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "cli-tools-unreadable-agents-"));
  for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, home);
  vi.stubEnv("DATA_DIR", inHome("data"));
  logged = [];
  for (const level of ["log", "info", "warn", "error"]) {
    vi.spyOn(console, level).mockImplementation((...args) => logged.push(inspect(args)));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.each(TOOLS)("$name, when its settings file can't be read", (tool) => {
  const { file, own, mistakes, setUp } = tool;
  beforeEach(() => setUp?.());

  it.each(Object.entries(mistakes))("leaves a file with %s alone", async (_, breakText) => {
    write(file, breakText(own));
    await expectNothingChanges(tool, file);

    write(file, own);
    await connectAndBreak(tool, file, breakText);
    await expectNothingChanges(tool, file);
    expect(await status(tool)).toMatchObject({ installed: true, hasRegent: false });
  });

  it.each([
    ["missing", null],
    ["empty", ""],
    ["blank", " \n\t\n"],
  ])("connects when the file is %s", async (_, text) => {
    if (text !== null) write(file, text);
    expect((await disconnect(tool)).status).toBe(200);
    expect(fs.existsSync(inHome(file)) ? read(file) : null).toBe(text);
    expect((await connect(tool)).status).toBe(200);
    expect(await status(tool)).toMatchObject({ installed: true, hasRegent: true });
  });
});

describe("OpenClaw with an agent of its own", () => {
  const agentDir = () => path.dirname(inHome(AGENT_FILE));
  beforeEach(() => {
    write(
      OPENCLAW.file,
      JSON.stringify({
        agents: {
          list: [
            { id: "main", agentDir: inHome("agents/main") },
            { id: "writer", agentDir: agentDir() },
          ],
        },
      }),
    );
  });

  it.each(Object.entries(jsonMistakes))(
    "changes nothing when an agent's file has %s",
    async (_, breakText) => {
      write(AGENT_FILE, breakText(OWN_JSON));
      await expectNothingChanges(OPENCLAW, AGENT_FILE);

      write(AGENT_FILE, OWN_JSON);
      await connectAndBreak(OPENCLAW, AGENT_FILE, breakText);
      await expectNothingChanges(OPENCLAW, AGENT_FILE);
      expect(await status(OPENCLAW)).toMatchObject({
        installed: true,
        hasRegent: true,
        agents: [
          { id: "main", model: null, configurable: true },
          { id: "writer", model: null, configurable: true },
        ],
      });
    },
  );

  it("changes nothing on Connect when an agent's folder is a file", async () => {
    write("agents/writer", "not a folder");
    await expectNothingChanges(OPENCLAW, AGENT_FILE, [connect]);
  });

  it.each([
    ["is gone", () => {}],
    ["is a file", () => write("agents/writer", "not a folder")],
  ])("disconnects when an agent's folder %s", async (_, replaceFolder) => {
    await connect(OPENCLAW);
    fs.rmSync(agentDir(), { recursive: true });
    replaceFolder();
    expect((await disconnect(OPENCLAW)).status).toBe(200);
    expect(read(OPENCLAW.file)).not.toContain(REGENT_KEY);
    expect(fs.existsSync(inHome("agents/main/models.json"))).toBe(false);
  });
});

describe("Cowork's files beside the applied config", () => {
  it.each([COWORK_META, COWORK_APP, COWORK_DESKTOP])(
    "keep all of them as they were when %s can't be read",
    async (file) => {
      COWORK.setUp();
      write(COWORK_APPLIED, OWN_JSON);
      const own = file === COWORK_META ? read(COWORK_META) : OWN_JSON;
      for (const breakText of Object.values(jsonMistakes)) {
        write(file, breakText(own));
        await expectNothingChanges(COWORK, file);
        write(file, own);
        await connectAndBreak(COWORK, file, breakText);
        await expectNothingChanges(COWORK, file);
      }
      expect(await status(COWORK)).toMatchObject({ installed: true });
    },
  );

  it.each([COWORK_APP, COWORK_DESKTOP])(
    "keep all of them as they were without an applied config when %s can't be read",
    async (file) => {
      for (const breakText of Object.values(jsonMistakes)) {
        write(file, breakText(OWN_JSON));
        await expectNothingChanges(COWORK, file);
      }
    },
  );

  it.each(["_meta.json", "mine.json"])(
    "keep all of them as they were when %s can't be read in the first-party folder",
    async (name) => {
      const firstPartyLibrary = `${APP_SUPPORT}/Claude/configLibrary`;
      write(`${firstPartyLibrary}/_meta.json`, '{ "appliedId": "mine" }');
      write(`${firstPartyLibrary}/mine.json`, OWN_JSON);
      const file = `${firstPartyLibrary}/${name}`;
      const own = read(file);
      for (const breakText of Object.values(jsonMistakes)) {
        write(file, breakText(own));
        await expectNothingChanges(COWORK, file);
      }
    },
  );

  it.each([
    [COWORK_META, { entries: SECRET }],
    [COWORK_APPLIED, { managedMcpServers: JSON.stringify([{ name: SECRET }]) }],
    [COWORK_APP, { operonSkipMcpApprovals: [SECRET] }],
  ])("keep all of them as they were when Connect can't add to %s", async (file, unexpected) => {
    if (file !== COWORK_META) COWORK.setUp();
    write(file, JSON.stringify(unexpected));
    await expectNothingChanges(COWORK, file, [connect]);
    expect((await (await connect(COWORK)).json()).error).toContain(
      `can't add to "${Object.keys(unexpected)[0]}"`,
    );
  });

  it.each(Object.entries(jsonMistakes))(
    "stop Disconnect but not Connect when an entry that isn't applied has %s",
    async (_, breakText) => {
      const other = `${COWORK_ROOT}/configLibrary/other.json`;
      COWORK.setUp();
      write(other, breakText(OWN_JSON));
      const broken = read(other);
      expect((await connect(COWORK)).status).toBe(200);
      expect((await update(COWORK)).status).toBe(200);
      expect(await status(COWORK)).toMatchObject({ hasRegent: true });
      await expectNothingChanges(COWORK, other, [disconnect]);
      expect(read(other)).toBe(broken);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "still show the applied entry but stop Disconnect when their folder can't be listed",
    async () => {
      COWORK.setUp();
      await connect(COWORK);
      const before = everyFile();
      const library = path.dirname(inHome(COWORK_APPLIED));
      fs.chmodSync(library, 0o300);
      try {
        expect(await status(COWORK)).toMatchObject({ installed: true, hasRegent: true });
        const response = await disconnect(COWORK);
        expect(response.status).toBe(409);
        expect((await response.json()).error).toContain(library);
      } finally {
        fs.chmodSync(library, 0o700);
      }
      expect(everyFile()).toEqual(before);
    },
  );

  it("read as not connected and stop Disconnect when their folder is a file", async () => {
    write(path.dirname(COWORK_APPLIED), "not a folder");
    expect(await status(COWORK)).toMatchObject({ installed: true, hasRegent: false });
    await expectNothingChanges(COWORK, COWORK_META, [disconnect]);
  });

  it("keep all of them as they were when Connect can't copy another entry", async () => {
    const firstPartyLibrary = `${APP_SUPPORT}/Claude/configLibrary`;
    write(`${firstPartyLibrary}/_meta.json`, '{ "appliedId": "mine" }');
    write(`${firstPartyLibrary}/mine.json`, OWN_JSON);
    const other = `${firstPartyLibrary}/other.json`;
    fs.symlinkSync(inHome("gone.json"), inHome(other));
    await expectNothingChanges(COWORK, other, [connect]);
  });

  it("connect when all of them are empty", async () => {
    for (const file of [COWORK_META, COWORK_APP, COWORK_DESKTOP]) write(file, "");
    expect((await connect(COWORK)).status).toBe(200);
    expect(await status(COWORK)).toMatchObject({ installed: true, hasRegent: true });
  });
});

describe("Hermes", () => {
  const profileFile = (profile) => `.hermes/profiles/${profile}/config.yaml`;

  it("changes nothing when .env isn't valid UTF-8", async () => {
    await connect(HERMES);
    const env = read(".hermes/.env");
    write(".hermes/.env", Buffer.from(`# sch\u00f6n\n${env}`, "latin1"));
    await expectNothingChanges(HERMES, ".hermes/.env");
    expect(await status(HERMES)).toMatchObject({ installed: true, hasRegent: false });
  });

  it("connects a config.yaml that repeats a key", async () => {
    write(HERMES.file, "agent:\n  max_turns: 60\nagent:\n  max_turns: 90\n");
    expect((await connect(HERMES)).status).toBe(200);
    expect(await status(HERMES)).toMatchObject({ hasRegent: true });
  });

  it("reports the profile it can't read by its file and connects the others", async () => {
    write(HERMES.file, HERMES.own);
    const broken = yamlMistakes["a syntax error"](HERMES.own);
    write(profileFile("broken"), broken);
    write(".hermes/profiles/broken/profile.yaml", "display_name: Broken Bot\n");
    write(profileFile("coder"), HERMES.own);

    const response = await post(hermes, { applyToAll: true });
    const { results } = await response.json();
    expect(results.map(({ profile, status }) => [profile, status])).toEqual([
      ["default", "updated"],
      ["broken", "failed"],
      ["coder", "updated"],
    ]);
    expect(results[1].reason).toContain(inHome(profileFile("broken")));
    expect(JSON.stringify(results)).not.toContain(SECRET);
    expect(read(profileFile("broken"))).toBe(broken);
    expect(fs.existsSync(inHome(".hermes/profiles/broken/.env"))).toBe(false);

    const { profiles } = await (await hermesProfiles.GET(new Request("http://localhost/"))).json();
    expect(
      profiles.map(({ name, displayName, hasRegent }) => [name, displayName, hasRegent]),
    ).toEqual([
      ["default", null, true],
      ["broken", "Broken Bot", false],
      ["coder", null, true],
    ]);
  });
});
