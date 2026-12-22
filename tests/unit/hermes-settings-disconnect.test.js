import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYAML } from "confbox";
import * as hermes from "../../src/app/api/cli-tools/hermes-settings/route.js";
import * as hermesProfiles from "../../src/app/api/cli-tools/hermes-profiles/route.js";
import { listProfiles } from "../../src/app/api/cli-tools/hermes-settings/hermesProfiles.js";

const REGENT_KEY = "sk-0123456789abcdef-abcdefghijklmnopqrstuvwx-89abcdef";
const OTHER_REGENT_KEY = "sk-fedcba9876543210-abcdefghijklmnopqrstuvwx-01234567";
const REGENT_URL = "http://localhost:20128/v1";
const OWN_KEY = "sk-other-vendor-token";
const OWN_SERVER = "http://localhost:11434/v1";
const KEY_REF = "${OPENAI_API_KEY}";

const EVERY_SLOT = {
  selections: [
    { role: "default", model: "a/main" },
    { role: "delegation", model: "a/sub" },
    { role: "vision", model: "a/eyes" },
    { role: "web-extract", model: "a/web" },
  ],
  audio: { enabled: true, model: "a/whisper" },
};

let home;
const homeOf = (profile) =>
  profile === "default"
    ? path.join(home, ".hermes")
    : path.join(home, ".hermes", "profiles", profile);
const configFile = (profile = "default") => path.join(homeOf(profile), "config.yaml");
const envFile = (profile = "default") => path.join(homeOf(profile), ".env");
const read = (file) => fs.readFileSync(file, "utf8");
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const edit = (file, from, to) => {
  expect(read(file)).toContain(from);
  write(file, read(file).replace(from, to));
};

async function connect(options = {}) {
  const body = JSON.stringify({
    baseUrl: REGENT_URL,
    apiKey: REGENT_KEY,
    model: "a/main",
    ...options,
  });
  const response = await hermes.POST(new Request("http://localhost/", { method: "POST", body }));
  expect(response.status).toBe(200);
}

async function disconnect(profile = "default") {
  const body = JSON.stringify({ profile });
  const response = await hermes.DELETE(
    new Request("http://localhost/", { method: "DELETE", body }),
  );
  expect(response.status).toBe(200);
}

const status = async () => (await hermes.GET(new Request("http://localhost/"))).json();

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-disconnect-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("DATA_DIR", path.join(home, "data"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const customBlock = ({ indent = "  ", modelField = "model", model, url, key = KEY_REF }) =>
  [`${modelField}: "${model}"`, `provider: "custom"`, `base_url: "${url}"`, `api_key: ${key}`]
    .map((line) => `${indent}${line}\n`)
    .join("");

describe("disconnecting Hermes", () => {
  it.each(["default", "coder"])(
    "leaves the %s profile's files as they were before connecting",
    async (profile) => {
      const config =
        '# my setup\nagent:\n  max_turns: 60 # plenty\n\nstt:\n  language: "de"\nauxiliary:\n  compression:\n    timeout: 30\n    # local only\n    provider: ollama\n';
      const env = "# bots\nTELEGRAM_BOT_TOKEN=mine\n";
      write(configFile(profile), config);
      write(envFile(profile), env);
      await connect({ ...EVERY_SLOT, profile });
      await connect({ ...EVERY_SLOT, profile, model: "a/next" });
      expect(read(envFile(profile))).toContain(REGENT_KEY);
      await disconnect(profile);
      expect(read(configFile(profile))).toBe(config);
      expect(read(envFile(profile))).toBe(env);
    },
  );

  it("leaves nothing in a home that Connect created", async () => {
    await connect(EVERY_SLOT);
    await disconnect();
    expect(read(configFile())).toBe("");
    expect(read(envFile())).toBe("");
  });

  it("keeps the other settings and comments inside a block that Connect filled", async () => {
    write(
      configFile(),
      "model:\n    provider: openrouter\n    default: mine\n    # my limit\n    context_length: 64000\n    extra:\n        model: kept\nauxiliary:\n  vision:\n    provider: auto\n    timeout: 30\n",
    );
    await connect(EVERY_SLOT);
    expect((await status()).current).toMatchObject({
      baseUrl: REGENT_URL,
      models: { model: "a/main" },
    });
    await disconnect();
    expect(read(configFile())).toBe(
      "model:\n    # my limit\n    context_length: 64000\n    extra:\n        model: kept\nauxiliary:\n  vision:\n    timeout: 30\n",
    );
  });

  it.each([
    [
      "comments on the headers",
      "model: # brain\n  context_length: 64000\ndelegation: # helpers\n  timeout: 5\nauxiliary: # roles\n  vision: # eyes\n    timeout: 3\nstt: # ears\n  language: de\n  openai: # cloud\n    language: de\n",
    ],
    [
      "children indented by four spaces",
      "model:\n    context_length: 64000\ndelegation:\n    timeout: 5\nauxiliary:\n    vision:\n        timeout: 3\nstt:\n    language: de\n    openai:\n        language: de\n",
    ],
    [
      "keys in quotes",
      '"model":\n  context_length: 64000\n"auxiliary":\n  "vision":\n    timeout: 3\n\'stt\':\n  language: de\n',
    ],
    [
      "comments but no settings",
      "auxiliary:\n  # my roles\ndelegation: # helpers\nagent:\n  max_turns: 60\n",
    ],
    [
      "comments and blank lines between roles",
      "auxiliary:\n    # eyes\n    vision:\n        timeout: 3\n\n    # hands\n    compression:\n        timeout: 30\n\n# agents\nagent:\n  max_turns: 60\n",
    ],
  ])("fills blocks with %s in place and restores them", async (_layout, config) => {
    write(configFile(), config);
    await connect(EVERY_SLOT);
    await connect(EVERY_SLOT);
    const { model, delegation, auxiliary, stt } = parseYAML(read(configFile()));
    expect([model.default, delegation.model, stt.openai.model]).toEqual([
      "a/main",
      "a/sub",
      "a/whisper",
    ]);
    expect([auxiliary.vision.model, auxiliary["web-extract"].model]).toEqual(["a/eyes", "a/web"]);
    await disconnect();
    expect(read(configFile())).toBe(config);
  });

  it.each([
    ["no model", "agent:\n  max_turns: 60\n"],
    ["a model below another key", "agent:\n  max_turns: 60\nmodel:\n  context_length: 64000\n"],
    ["a model on the first line", "model:\n  context_length: 64000\nagent:\n  max_turns: 60\n"],
    ["nothing else", ""],
  ])("restores a file that starts with a byte order mark and has %s", async (_layout, config) => {
    write(configFile(), `\uFEFF${config}`);
    await connect(EVERY_SLOT);
    const connected = read(configFile());
    expect(connected.lastIndexOf("\uFEFF")).toBe(0);
    expect(parseYAML(connected.slice(1)).model.default).toBe("a/main");
    await disconnect();
    expect(read(configFile())).toBe(`\uFEFF${config}`);
  });

  it("keeps Windows line endings in every line it writes", async () => {
    const config = "agent:\r\n  max_turns: 60\r\nstt:\r\n  language: de\r\n";
    write(configFile(), `model: ""\r\n${config}`);
    await connect(EVERY_SLOT);
    await connect({ ...EVERY_SLOT, model: "a/next" });
    expect(read(configFile())).not.toMatch(/(?<!\r)\n/);
    await disconnect();
    expect(read(configFile())).toBe(config);
  });

  it("keeps the user's own block when an earlier version added a second one below it", async () => {
    const own = "auxiliary:\n  vision: # eyes\n    provider: auto\n    timeout: 3\n";
    write(
      configFile(),
      `${own}  vision:\n${customBlock({ indent: "    ", model: "a/eyes", url: REGENT_URL })}`,
    );
    await disconnect();
    expect(read(configFile())).toBe(own);
  });

  it("removes values the user only annotated with a comment", async () => {
    await connect(EVERY_SLOT);
    edit(configFile(), KEY_REF, `${KEY_REF} # env`);
    edit(configFile(), "enabled: true", "enabled: true # voice");
    await disconnect();
    expect(read(configFile())).toBe("");
  });

  it("refuses to connect over settings written inline and leaves the file alone", async () => {
    const config = "auxiliary:\n  vision: { provider: auto, timeout: 3 }\n";
    write(configFile(), config);
    const body = JSON.stringify({ baseUrl: REGENT_URL, apiKey: REGENT_KEY, ...EVERY_SLOT });
    const response = await hermes.POST(new Request("http://localhost/", { method: "POST", body }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("auxiliary.vision");
    expect(read(configFile())).toBe(config);
  });

  it("keeps the other profiles working when one cannot be read", async () => {
    write(configFile("coder"), "agent:\n  max_turns: 60\n");
    fs.mkdirSync(envFile("broken"), { recursive: true });
    const body = JSON.stringify({ baseUrl: REGENT_URL, model: "a/main", applyToAll: true });
    const response = await hermes.POST(new Request("http://localhost/", { method: "POST", body }));
    const { results } = await response.json();
    expect(results.map(({ profile, status }) => [profile, status])).toEqual([
      ["default", "updated"],
      ["broken", "failed"],
      ["coder", "updated"],
    ]);
    const list = await hermesProfiles.GET(new Request("http://localhost/"));
    expect(list.status).toBe(200);
    expect((await list.json()).profiles.map(({ name, hasRegent }) => [name, hasRegent])).toEqual([
      ["default", true],
      ["broken", false],
      ["coder", true],
    ]);
  });

  it("keeps a block the user pointed at their own server, whole, and their own key", async () => {
    await connect(EVERY_SLOT);
    edit(configFile(), REGENT_URL, OWN_SERVER);
    edit(envFile(), REGENT_KEY, OWN_KEY);
    await disconnect();
    expect(read(configFile())).toBe(
      `model:\n${customBlock({ modelField: "default", model: "a/main", url: OWN_SERVER })}`,
    );
    expect(read(envFile())).toBe(`OPENAI_API_KEY=${OWN_KEY}\n`);
    expect(await status()).toMatchObject({ hasRegent: false, current: null });
    expect((await listProfiles())[0].hasRegent).toBe(false);
  });

  it("keeps only the model when that is all the user changed", async () => {
    await connect();
    edit(configFile(), "a/main", "mine");
    await disconnect();
    expect(read(configFile())).toBe('model:\n  default: "mine"\n');
  });

  it("keeps a speech-to-text setup that is the user's when connecting without audio", async () => {
    const stt = `stt:\n  provider: "openai"\n  openai:\n    base_url: "https://api.openai.com/v1"\n    api_key: ${KEY_REF}\n`;
    write(configFile(), stt);
    await connect({ audio: { enabled: false } });
    await disconnect();
    expect(read(configFile())).toBe(stt);
  });

  it("removes Regent's speech-to-text when audio is turned off", async () => {
    await connect(EVERY_SLOT);
    expect(await status()).toMatchObject({ hasRegentStt: true, stt: { model: "a/whisper" } });
    await connect({ ...EVERY_SLOT, audio: { enabled: false } });
    expect(await status()).toMatchObject({ hasRegentStt: false, hasRegent: true });
    expect(read(configFile())).not.toContain("stt:");
  });

  it.each([false, true])(
    "removes an earlier version's setup and keeps other hosts' blocks (updated: %s)",
    async (updated) => {
      const ownRoles = `auxiliary:\n  compression:\n${customBlock({ indent: "    ", model: "mine", url: OWN_SERVER, key: "ollama" })}`;
      const ownDelegation = `delegation:\n${customBlock({ model: "mine", url: "https://llm.example.com/v1", key: OWN_KEY })}`;
      const regentVision = `  vision:\n${customBlock({ indent: "    ", model: "a/eyes", url: REGENT_URL })}`;
      const regentModel = `model:\n${customBlock({ modelField: "default", model: "a/main", url: REGENT_URL })}`;
      write(configFile(), `${regentModel}${ownRoles}${regentVision}${ownDelegation}`);
      write(envFile(), `A=1\nOPENAI_API_KEY=${REGENT_KEY}\nB=2\n`);
      expect((await status()).hasRegent).toBe(true);
      if (updated) await connect({ model: "a/next" });
      await disconnect();
      expect(read(configFile())).toBe(`${ownRoles}${ownDelegation}`);
      expect(read(envFile())).toBe("A=1\nB=2\n");
      expect((await status()).hasRegent).toBe(false);
    },
  );

  it.each([false, true])(
    "keeps an own block that reads its key from .env next to an earlier version's setup (updated: %s)",
    async (updated) => {
      const regentUrl = "https://ai.example.com/v1";
      const regentModel = `model:\n${customBlock({ modelField: "default", model: "a/main", url: regentUrl })}`;
      const regentVision = `auxiliary:\n  vision:\n${customBlock({ indent: "    ", model: "a/eyes", url: regentUrl })}`;
      const ownDelegation = `delegation:\n${customBlock({ model: "mine", url: "https://llm.example.com/v1" })}`;
      write(configFile(), `${regentModel}${regentVision}${ownDelegation}`);
      write(envFile(), `OPENAI_API_KEY=${REGENT_KEY}\n`);
      if (updated) await connect({ model: "a/next" });
      await disconnect();
      expect(read(configFile())).toBe(ownDelegation);
      expect(read(envFile())).toBe("");
      expect((await status()).hasRegent).toBe(false);
    },
  );

  it("reads speech-to-text as off once turned off, next to the user's own setting", async () => {
    const ownStt = 'stt:\n  language: "de"\n';
    write(configFile(), ownStt);
    await connect(EVERY_SLOT);
    await connect({ audio: { enabled: false } });
    expect(read(configFile())).toContain(ownStt);
    expect(await status()).toMatchObject({ hasRegentStt: false, stt: { model: null } });
  });

  it("stays connected while only Regent's speech-to-text and key are left", async () => {
    await connect({ audio: EVERY_SLOT.audio });
    edit(configFile(), REGENT_URL, OWN_SERVER);
    expect(await status()).toMatchObject({ hasRegent: true, hasRegentStt: true, current: null });
    expect((await listProfiles())[0].hasRegent).toBe(true);
    await disconnect();
    expect(read(configFile())).not.toContain("stt:");
    expect(read(envFile())).toBe("");
    expect((await status()).hasRegent).toBe(false);
  });

  it("removes a key swapped for another one of the same server in .env", async () => {
    await connect(EVERY_SLOT);
    edit(envFile(), REGENT_KEY, OTHER_REGENT_KEY);
    await disconnect();
    expect(read(configFile())).toBe("");
    expect(read(envFile())).toBe("");
  });

  it("removes a swapped key and address written into a block", async () => {
    await connect();
    edit(configFile(), KEY_REF, OTHER_REGENT_KEY);
    edit(configFile(), "localhost:20128", "127.0.0.1:20128");
    await disconnect();
    expect(read(configFile())).toBe("");
  });

  it("removes a setup an earlier version wrote over a recorded one", async () => {
    await connect();
    const url = "https://ai.example.com/v1";
    write(configFile(), `model:\n${customBlock({ modelField: "default", model: "a/older", url })}`);
    write(envFile(), `OPENAI_API_KEY=${OTHER_REGENT_KEY}\n`);
    await disconnect();
    expect(read(configFile())).toBe("");
    expect(read(envFile())).toBe("");
  });

  it("recognises the address the dashboard is open on, in the panel and the profile list", async () => {
    const block = customBlock({
      modelField: "default",
      model: "a/main",
      url: "https://ai.example.com/v1",
      key: OWN_KEY,
    });
    write(configFile(), `model:\n${block}`);
    const request = new Request("https://ai.example.com/");
    const panel = await (await hermes.GET(request)).json();
    const { profiles } = await (await hermesProfiles.GET(request)).json();
    expect([panel.hasRegent, profiles[0].hasRegent]).toEqual([true, true]);
  });

  it("removes the key when only .env is left", async () => {
    write(envFile("coder"), `OPENAI_API_KEY=${REGENT_KEY}\n`);
    await disconnect("coder");
    expect(read(envFile("coder"))).toBe("");
    expect(fs.existsSync(configFile("coder"))).toBe(false);
  });

  it("removes what applying to all profiles wrote", async () => {
    write(configFile("coder"), "agent:\n  max_turns: 60\n");
    await connect({ applyToAll: true });
    expect((await listProfiles()).map((profile) => profile.hasRegent)).toEqual([true, true]);
    await disconnect("coder");
    expect(read(configFile("coder"))).toBe("agent:\n  max_turns: 60\n");
    expect(read(envFile("coder"))).toBe("");
  });

  it("keeps the backup of the connected setup when disconnecting twice", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await connect();
    const connected = read(configFile());
    await disconnect();
    vi.advanceTimersByTime(60_000);
    await disconnect();
    expect(read(`${configFile()}.regent.bak`)).toBe(connected);
  });
});
