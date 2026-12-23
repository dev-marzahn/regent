import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseYAML } from "confbox";
import { DELETE, GET, POST } from "../../src/app/api/cli-tools/omp-settings/route.js";

const OLD_KEY = "sk-demo-old-0123456789";
const NEW_KEY = "sk-demo-new-9876543210";
const BASE_URL = "http://localhost:20128/v1";

const REGENT = {
  baseUrl: BASE_URL,
  apiKey: NEW_KEY,
  api: "openai-completions",
  authHeader: true,
  disableStrictTools: true,
  discovery: { type: "proxy" },
};

const ORPHANS = `    baseUrl: "${BASE_URL}"
    apiKey: "${OLD_KEY}"
    api: openai-completions
    authHeader: true
    disableStrictTools: true
    discovery:
      type: proxy
`;

const USER_FILE = `# my models
theme: dark
providers:
  # work account
  acme:
    baseUrl: https://acme.example/v1
    apiKey: user-key
    api: openai-completions
    models:
      - id: acme-large

  other:
    baseUrl: https://other.example/v1
equivalence:
  overrides:
    regent: keep-me
`;

let home;
let modelsYml;
let agentDb;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "regent-omp-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const dir = path.join(home, ".omp", "agent");
  fs.mkdirSync(dir, { recursive: true });
  modelsYml = path.join(dir, "models.yml");
  agentDb = path.join(dir, "agent.db");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const connect = (apiKey = NEW_KEY) =>
  POST(
    new Request("http://localhost/api", {
      method: "POST",
      body: JSON.stringify({ baseUrl: "http://localhost:20128", apiKey }),
    }),
  );
const read = () => fs.readFileSync(modelsYml, "utf-8");

function createAgentDb() {
  const db = new DatabaseSync(agentDb);
  db.exec(`CREATE TABLE auth_credentials (
    id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, credential_type TEXT NOT NULL,
    data TEXT NOT NULL, disabled_cause TEXT, identity_key TEXT, created_at INTEGER, updated_at INTEGER)`);
  const insert = db.prepare(
    "INSERT INTO auth_credentials (provider, credential_type, data) VALUES (?, 'api_key', ?)",
  );
  insert.run("anthropic", '{"apiKey":"user-key"}');
  insert.run("9router", JSON.stringify({ apiKey: OLD_KEY }));
  db.close();
}

function skipSqliteBusyWaits() {
  const exec = DatabaseSync.prototype.exec;
  vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (sql) {
    return exec.call(this, sql.replace(/busy_timeout = \d+/, "busy_timeout = 0"));
  });
}

function storedProviders() {
  const db = new DatabaseSync(agentDb);
  const rows = db.prepare("SELECT provider FROM auth_credentials ORDER BY id").all();
  db.close();
  return rows.map((row) => row.provider);
}

describe("Oh My Pi settings", () => {
  it("connect then disconnect gives the user's file back byte for byte", async () => {
    for (const original of [USER_FILE, USER_FILE.replaceAll("\n", "\r\n"), "theme: dark\n"]) {
      fs.writeFileSync(modelsYml, original);
      expect((await connect()).status).toBe(200);
      const user = parseYAML(original);
      expect(parseYAML(read())).toEqual({
        ...user,
        providers: { ...user.providers, regent: REGENT },
      });
      expect((await DELETE()).status).toBe(200);
      expect(read()).toBe(original);
    }
  });

  it("disconnect removes a file that only Regent wrote", async () => {
    await connect();
    expect((await DELETE()).status).toBe(200);
    expect(fs.existsSync(modelsYml)).toBe(false);
    expect((await DELETE()).status).toBe(200);
    expect(fs.existsSync(modelsYml)).toBe(false);
  });

  it("the old key leaves models.yml and every byte of agent.db", async () => {
    createAgentDb();
    await connect(OLD_KEY);
    expect((await connect(NEW_KEY)).status).toBe(200);
    expect(parseYAML(read())).toEqual({ providers: { regent: REGENT } });
    expect(storedProviders()).toEqual(["anthropic", "regent"]);
    expect(fs.readFileSync(agentDb).includes(OLD_KEY)).toBe(false);

    expect((await DELETE()).status).toBe(200);
    expect(storedProviders()).toEqual(["anthropic"]);
    expect(fs.readFileSync(agentDb).includes(NEW_KEY)).toBe(false);
  });

  it("disconnect reports an agent.db it could not clean", async () => {
    await connect();
    fs.writeFileSync(agentDb, "this is not a database, but it is long enough to be read as one");
    const response = await DELETE();
    expect(response.status).toBe(500);
    expect((await response.json()).error.message).toContain("agent.db may still hold");
  });

  it("disconnect reports the old key while another program keeps it in agent.db", async () => {
    skipSqliteBusyWaits();
    createAgentDb();
    const reader = new DatabaseSync(agentDb);
    reader.exec("PRAGMA journal_mode = WAL");
    reader.exec("BEGIN");
    reader.prepare("SELECT * FROM auth_credentials").all();

    for (const blocked of [await DELETE(), await DELETE()]) {
      expect(blocked.status).toBe(500);
      expect((await blocked.json()).error.message).toContain("Close Oh My Pi and try again");
    }

    reader.exec("COMMIT");
    expect((await DELETE()).status).toBe(200);
    expect(fs.readFileSync(agentDb).includes(OLD_KEY)).toBe(false);
    reader.close();
  });

  it("disconnect succeeds while Oh My Pi is open when agent.db never held Regent's key", async () => {
    createAgentDb();
    const user = new DatabaseSync(agentDb);
    user.exec("PRAGMA journal_mode = WAL");
    user.exec("DELETE FROM auth_credentials WHERE provider = '9router'");
    user.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE)");
    user.exec("UPDATE auth_credentials SET updated_at = 1");
    user.exec("BEGIN");
    user.prepare("SELECT * FROM auth_credentials").all();
    expect((await DELETE()).status).toBe(200);
    user.exec("COMMIT");
    user.close();
    expect(storedProviders()).toEqual(["anthropic"]);
  });

  it("disconnect cleans agent.db when models.yml is refused", async () => {
    createAgentDb();
    fs.writeFileSync(modelsYml, "providers:\n  - other\n");
    const response = await DELETE();
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).not.toContain("agent.db");
    expect(storedProviders()).toEqual(["anthropic"]);
  });

  describe("on a Node.js without node:sqlite", () => {
    beforeEach(() => {
      createAgentDb();
      vi.doMock("node:sqlite", () => {
        throw new Error("No such built-in module: node:sqlite");
      });
    });

    afterEach(() => {
      vi.doUnmock("node:sqlite");
      vi.doUnmock("better-sqlite3");
      vi.unstubAllGlobals();
    });

    const runOnNode = (node) =>
      vi.stubGlobal(
        "process",
        Object.create(process, { versions: { value: { ...process.versions, node } } }),
      );

    it("removes the key through better-sqlite3", async () => {
      runOnNode("22.12.0");
      vi.doMock("better-sqlite3", () => ({ default: DatabaseSync }));
      expect((await DELETE()).status).toBe(200);
      expect(storedProviders()).toEqual(["anthropic"]);
    });

    it("says that no driver loads when better-sqlite3 is missing too", async () => {
      runOnNode("22.12.0");
      vi.doMock("better-sqlite3", () => {
        throw new Error("Cannot find package 'better-sqlite3'");
      });
      const response = await DELETE();
      expect(response.status).toBe(500);
      const { message } = (await response.json()).error;
      expect(message).toContain("no SQLite driver loads on Node.js 22.12.0");
      expect(message).not.toContain("Close Oh My Pi");
    });
  });

  it("shows as connected only while models.yml holds something of Regent's", async () => {
    const connected = async () => (await (await GET()).json()).hasRegent;
    fs.writeFileSync(modelsYml, USER_FILE);
    expect(await connected()).toBe(false);
    await connect();
    expect(await connected()).toBe(true);
    await DELETE();
    expect(await connected()).toBe(false);
    const regentInline = `{ regent: { apiKey: ${OLD_KEY} } }`;
    for (const held of [
      `providers:\n${ORPHANS}`,
      `providers:\n  other:\n    name: Other\n${ORPHANS}`,
      `providers: ${regentInline}\n`,
      `providers:\n  ${regentInline}\n`,
      `"providers":\n  regent:\n    apiKey: ${OLD_KEY}\n`,
    ]) {
      fs.writeFileSync(modelsYml, held);
      expect(await connected(), held).toBe(true);
    }
    fs.writeFileSync(modelsYml, "providers: { other: [\n");
    expect(await connected()).toBe(false);
  });

  it("keeps the user's comments around the leftovers it removes", async () => {
    const own =
      "providers:\n  other:\n    baseUrl: https://other.example/v1\n    apiKey: user-key\n";
    const commented = ORPHANS.replace("    api:", "    # mine\n\n    api:");
    fs.writeFileSync(modelsYml, `${own}${commented}    # note\n`);
    expect((await DELETE()).status).toBe(200);
    expect(read()).toBe(`${own}    # mine\n\n    # note\n`);
  });

  const other = "  other:\n    baseUrl: https://other.example/v1\n    apiKey: user-key\n";
  const wide = "    other:\n        baseUrl: https://other.example/v1\n        apiKey: user-key\n";
  const otherConfig = { other: { baseUrl: "https://other.example/v1", apiKey: "user-key" } };
  const damagedFiles = [
    { name: "orphans under providers", section: ORPHANS, userProviders: {} },
    {
      name: "orphans with an unquoted key",
      section: ORPHANS.replaceAll('"', ""),
      userProviders: {},
    },
    {
      name: "orphans before another provider",
      section: ORPHANS + other,
      userProviders: otherConfig,
    },
    {
      name: "orphans with a comment and a blank line among them before another provider",
      section: ORPHANS.replace("    api:", "    # mine\n\n    api:") + other,
      userProviders: otherConfig,
    },
    {
      name: "orphans after another provider",
      section: other + ORPHANS,
      userProviders: otherConfig,
    },
    {
      name: "orphans twice after another provider",
      section: other + ORPHANS + ORPHANS,
      userProviders: otherConfig,
    },
    {
      name: "orphans doubled inside the Regent entry",
      section: `  regent:\n${ORPHANS}${ORPHANS}${other}`,
      userProviders: otherConfig,
    },
    {
      name: "current and legacy entries",
      section: `  regent:\n${ORPHANS}${other}  9router:\n${ORPHANS}`,
      userProviders: otherConfig,
    },
    {
      name: "a wider-indented provider caught inside the Regent entry",
      section: `  regent:\n${ORPHANS}${wide}`,
      userProviders: otherConfig,
    },
  ];

  for (const { name, section, userProviders } of damagedFiles) {
    it(`update and disconnect clean up ${name}`, async () => {
      const file = `theme: dark\nproviders:\n${section}`;
      fs.writeFileSync(modelsYml, file);
      expect((await connect()).status).toBe(200);
      expect(parseYAML(read())).toEqual({
        theme: "dark",
        providers: { ...userProviders, regent: REGENT },
      });

      fs.writeFileSync(modelsYml, file);
      expect((await DELETE()).status).toBe(200);
      expect(read()).not.toContain(OLD_KEY);
      expect(parseYAML(read())).toEqual({
        theme: "dark",
        ...(Object.keys(userProviders).length && { providers: userProviders }),
      });
    });
  }

  it("keeps a user's provider that has the same fields as Regent's", async () => {
    const file = `providers:\n  my-proxy:\n${ORPHANS}`;
    fs.writeFileSync(modelsYml, file);
    await connect();
    await DELETE();
    expect(read()).toBe(file);
  });

  const refusedFiles = {
    "a list of providers": "providers:\n  - other\n",
    "an inline Regent entry": `providers: { regent: { apiKey: ${OLD_KEY} } }\n`,
    "orphans that could be the user's own": `providers:\n  other:\n    name: Other\n${ORPHANS}`,
    "such orphans with a comment after them": `providers:\n  other:\n    name: Other\n${ORPHANS}    # note\n`,
  };

  for (const [name, file] of Object.entries(refusedFiles)) {
    it(`refuses ${name} and leaves the file alone`, async () => {
      fs.writeFileSync(modelsYml, file);
      for (const response of [await connect(), await DELETE()]) {
        expect(response.status).toBe(400);
        const body = await response.text();
        expect(body).toContain(`${modelsYml} was left as it was`);
        expect(body).not.toContain(OLD_KEY);
        expect(read()).toBe(file);
      }
    });
  }

  const unreadableFiles = {
    "an open quote in the user's provider": `providers:\n  other: "${OLD_KEY}\n`,
    "an open quote inside the Regent entry": `theme: dark\nproviders:\n  regent:\n    baseUrl: "${BASE_URL}\n    apiKey: "${OLD_KEY}"\n    note: mine\n${other}`,
    "an open quote in the leftovers of an earlier disconnect": `providers:\n${ORPHANS.replace(`${OLD_KEY}"`, OLD_KEY)}${other}`,
    "an open list after fields that look like Regent's": `providers:\n  other:\n    name: Other\n${ORPHANS}note: [broken\n`,
    "a repeated key of the user's": `theme: dark\ntheme: light\nproviders:\n  regent:\n${ORPHANS}`,
  };

  it.each(Object.entries(unreadableFiles))(
    "leaves every file alone when models.yml has %s",
    async (_, file) => {
      createAgentDb();
      fs.writeFileSync(modelsYml, file);
      const agentDir = path.dirname(modelsYml);
      const everyFile = () =>
        fs
          .readdirSync(agentDir)
          .map((name) => [name, fs.readFileSync(path.join(agentDir, name), "latin1")]);
      const before = everyFile();
      for (const act of [connect, DELETE]) {
        const response = await act();
        expect(response.status).toBe(409);
        expect(await response.text()).not.toContain(OLD_KEY);
        expect(everyFile()).toEqual(before);
      }
      expect(await (await GET()).json()).toMatchObject({ installed: true, hasRegent: false });
    },
  );

  it("connects into an empty inline mapping and refuses a filled one", async () => {
    fs.writeFileSync(modelsYml, "providers: {}\n");
    expect((await connect()).status).toBe(200);
    expect(parseYAML(read())).toEqual({ providers: { regent: REGENT } });

    const inline = "providers: { other: { baseUrl: https://other.example/v1 } }\n";
    fs.writeFileSync(modelsYml, inline);
    expect((await connect()).status).toBe(400);
    expect(read()).toBe(inline);
  });
});
