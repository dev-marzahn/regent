import { describe, it, expect, beforeEach, afterEach, vi } from "vite-plus/test";
import {
  codexCurrent,
  opencodeCurrent,
  droidCurrent,
  crushCurrent,
  clineCurrent,
  piCurrent,
} from "../../src/app/api/cli-tools/currentSummary.js";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const connect = require("../../cli/src/cli/commands/connect.js");
const tools = require("../../cli/src/cli/commands/connectTools.js");

const CTX = {
  baseUrl: "http://gw.test:20128",
  apiKey: "sk-unit-test-key-0000",
  model: "cc/claude-opus-5",
  claudeModels: { ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/claude-opus-5" },
};
const tool = (id) => tools.TOOLS.find((t) => t.id === id);
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

describe("connect tool resolution", () => {
  it("resolveTools handles aliases, all, and unknown names", () => {
    expect(tools.resolveTools(["claude-code", "factory"]).map((t) => t.id)).toEqual([
      "claude",
      "droid",
    ]);
    expect(tools.resolveTools(["all"]).map((t) => t.id)).toEqual(tools.TOOL_IDS);
    expect(() => tools.resolveTools(["bogus"])).toThrow(/Unknown tool/);
  });
});

describe("connect tool writers", () => {
  let home;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "9r-connect-"));
    vi.spyOn(os, "homedir").mockReturnValue(home);
    vi.stubEnv("XDG_CONFIG_HOME", "");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("every tool applies then resets cleanly on an empty home", async () => {
    for (const t of tools.TOOLS) {
      const written = await t.apply(CTX);
      expect(written.length).toBeGreaterThan(0);
      expect(written.some((f) => fs.readFileSync(f, "utf8").includes(CTX.apiKey))).toBe(true);
      if (process.platform !== "win32") {
        for (const f of written) expect(fs.statSync(f).mode & 0o777).toBe(0o600);
      }
      await t.reset();
      for (const f of written) expect(fs.readFileSync(f, "utf8")).not.toContain(CTX.apiKey);
    }
  });

  it("claude merges env and keeps unrelated settings; reset removes only our keys", async () => {
    const f = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ theme: "dark", env: { KEEP: "1" } }));
    await tool("claude").apply(CTX);
    const cfg = readJson(f);
    expect(cfg.theme).toBe("dark");
    expect(cfg.env).toMatchObject({
      KEEP: "1",
      ANTHROPIC_BASE_URL: "http://gw.test:20128/v1",
      ANTHROPIC_AUTH_TOKEN: CTX.apiKey,
    });
    expect(fs.existsSync(`${f}.bak-regent`)).toBe(true);
    await tool("claude").reset();
    expect(readJson(f)).toEqual({ theme: "dark", env: { KEEP: "1" } });
  });

  it("claude reads JSON with trailing commas while preserving commas inside strings", async () => {
    const f = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{"a":"x,}","b":[1,2,],}');
    await tool("claude").apply(CTX);
    const cfg = readJson(f);
    expect(cfg.a).toBe("x,}");
    expect(cfg.b).toEqual([1, 2]);
    expect(cfg.env.ANTHROPIC_AUTH_TOKEN).toBe(CTX.apiKey);
  });

  it("codex keeps other TOML tables and drops empty ones on reset", async () => {
    const f = path.join(home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '[mcp_servers.x]\ncommand = "foo"\n');
    await tool("codex").apply(CTX);
    const text = fs.readFileSync(f, "utf8");
    expect(text).toContain('model_provider = "regent"');
    expect(text).toContain("[mcp_servers.x]");
    await tool("codex").reset();
    const after = fs.readFileSync(f, "utf8");
    expect(after).toContain("[mcp_servers.x]");
    expect(after).not.toMatch(/regent|9router|model_providers|\[agents\]/);
  });

  it("droid keeps user models and puts ours first", async () => {
    const f = path.join(home, ".factory", "settings.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const own = {
      customModels: [
        { id: "mine", model: "m" },
        { id: "mine-too", model: "n", index: 4 },
      ],
    };
    fs.writeFileSync(f, JSON.stringify(own));
    await tool("droid").apply(CTX);
    await tool("droid").apply(CTX);
    expect(readJson(f).customModels.map((m) => m.id)).toEqual([
      "custom:regent-0",
      "mine",
      "mine-too",
    ]);
    await tool("droid").reset();
    expect(readJson(f)).toEqual(own);
  });

  it("serverModel extractors read the server's `current` summary (never the raw config)", async () => {
    const wrap = (current) => ({ current });
    expect(
      await tool("codex").serverModel(
        wrap(
          codexCurrent(
            'model = "a"\nmodel_provider = "9router"\n[model_providers.9router]\nbase_url = "http://x"\n',
          ),
        ),
      ),
    ).toBe("a");
    expect(
      await tool("codex").serverModel(
        wrap(
          codexCurrent(
            'model = "gpt-6"\nmodel_provider = "openai"\n[model_providers.9router]\nbase_url = "http://x"\n',
          ),
        ),
      ),
    ).toBeNull();
    expect(await tool("codex").serverModel(wrap(null))).toBeNull();
    expect(
      tool("opencode").serverModel(
        wrap(opencodeCurrent({ model: "9router/b", provider: { "9router": {} } })),
      ),
    ).toBe("b");
    expect(
      tool("opencode").serverModel(
        wrap(opencodeCurrent({ model: "anthropic/c", provider: { "9router": {} } })),
      ),
    ).toBeNull();
    expect(
      tool("droid").serverModel(wrap(droidCurrent({ customModels: [{ id: "x", model: "n" }] }))),
    ).toBeNull();
    expect(
      tool("crush").serverModel(
        wrap(
          crushCurrent({
            providers: { "9router": { base_url: "http://x", models: [{ id: "d" }] } },
          }),
        ),
      ),
    ).toBe("d");
    expect(
      tool("cline").serverModel(
        wrap(clineCurrent({ actModeApiProvider: "cline", openAiModelId: "e" })),
      ),
    ).toBeNull();
    expect(tool("kilo").serverModel).toBeUndefined();
    expect(
      tool("pi").serverModel(
        wrap(
          piCurrent({ providers: { "9router": { baseUrl: "http://x", models: [{ id: "f" }] } } }),
        ),
      ),
    ).toBe("f");
    expect(
      tool("pi").serverModel(wrap(piCurrent({ providers: { other: { models: [{ id: "f" }] } } }))),
    ).toBeNull();
    expect(tool("opencode").serverModel({ config: { model: "9router/b" } })).toBeNull();
  });

  it("pi keeps other providers and writes our model list", async () => {
    const f = path.join(home, ".pi", "agent", "models.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ providers: { mine: { baseUrl: "http://x" } } }));
    await tool("pi").apply(CTX);
    const p = readJson(f).providers;
    expect(p.mine).toEqual({ baseUrl: "http://x" });
    expect(p.regent).toMatchObject({
      baseUrl: "http://gw.test:20128/v1",
      apiKey: CTX.apiKey,
      api: "openai-completions",
    });
    expect(p.regent.models.map((m) => m.id)).toEqual([CTX.model]);
    await tool("pi").reset();
    expect(readJson(f)).toEqual({ providers: { mine: { baseUrl: "http://x" } } });
  });

  it("pi uses a legacy ~/.pi/models.json when only that exists", async () => {
    const legacy = path.join(home, ".pi", "models.json");
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, "{}");
    expect(await tool("pi").apply(CTX)).toEqual([legacy]);
  });

  it("omp writes a proxy-discovery provider to models.yml, keeps other YAML", async () => {
    const f = path.join(home, ".omp", "agent", "models.yml");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "providers:\n  mine:\n    baseUrl: http://x\ntheme: dark\n");
    await tool("omp").apply(CTX);
    const text = fs.readFileSync(f, "utf8");
    expect(text).toContain("theme: dark");
    expect(text).toMatch(/regent:\n\s+baseUrl: http:\/\/gw\.test:20128\/v1/);
    expect(text).toMatch(/discovery:\n\s+type: proxy/);
    await tool("omp").reset();
    const after = fs.readFileSync(f, "utf8");
    expect(after).not.toMatch(/regent|9router/);
    expect(after).toContain("mine:");
    expect(after).toContain("theme: dark");
  });

  it("cline uses base URL without /v1 and reset reports both files", async () => {
    await tool("cline").apply(CTX);
    const state = readJson(path.join(home, ".cline", "data", "globalState.json"));
    expect(state.openAiBaseUrl).toBe("http://gw.test:20128");
    expect((await tool("cline").reset()).length).toBe(2);
  });
});

describe("connect run()", () => {
  let home;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "9r-connect-run-"));
    vi.spyOn(os, "homedir").mockReturnValue(home);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const SERVER_KEY = "sk-server-side-key-9999";
  const MY_KEY = "sk-mine-0000000000000";

  function mockServer() {
    const json = (body) =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json", "set-cookie": "auth_token=t; Path=/" },
        }),
      );
    return vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
      const u = String(url);
      if (u.endsWith("/api/auth/login")) return json({ success: true });
      if (u.endsWith("/api/keys"))
        return json({ keys: [{ name: `cli-${os.hostname()}`, key: MY_KEY, isActive: true }] });
      if (u.endsWith("/api/cli-tools/claude-settings")) {
        return json({
          installed: true,
          current: {
            baseUrl: "http://127.0.0.1:20128/v1",
            hasKey: true,
            models: { opus: "srv/opus", sonnet: "srv/sonnet[1m]", haiku: null, fable: null },
          },
        });
      }
      if (u.endsWith("/api/cli-tools/opencode-settings")) {
        return json({
          installed: true,
          current: {
            baseUrl: "http://127.0.0.1:20128/v1",
            hasKey: true,
            models: { models: ["srv/default"], active: "srv/default", subagent: null },
          },
        });
      }
      if (u.endsWith("/v1/models"))
        return json({ data: [{ id: "srv/opus" }, { id: "srv/sonnet" }, { id: "srv/default" }] });
      return json({});
    });
  }

  function unreadableServer() {
    return mockServer().mockImplementation((url) => {
      const u = String(url);
      const json = (b, h) =>
        Promise.resolve(
          new Response(JSON.stringify(b), {
            status: 200,
            headers: { "content-type": "application/json", ...h },
          }),
        );
      if (u.endsWith("/api/auth/login"))
        return json({ success: true }, { "set-cookie": "auth_token=t" });
      if (u.endsWith("/api/keys"))
        return json({ keys: [{ name: `cli-${os.hostname()}`, key: MY_KEY, isActive: true }] });
      if (u.includes("/api/cli-tools/"))
        return Promise.resolve(new Response("nope", { status: 500 }));
      return json({ data: [] });
    });
  }

  it("rejects unknown options, missing values, and --no-inherit before any network call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(connect.run(["--nope"])).rejects.toThrow(/Unknown option/);
    await expect(connect.run(["--tools"])).rejects.toThrow(/Missing value/);
    await expect(connect.run(["http://gw.test", "--no-inherit"])).rejects.toThrow(/Unknown option/);
    await expect(
      connect.run(["http://gw.test", "--tools", "bogus", "--password", "x"]),
    ).rejects.toThrow(/Unknown tool/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("prints the server's error body on 421 or 401 across login, keys, and models", async () => {
    const body = { error: '"regent.lan" is not in ALLOWED_HOSTS. Set ALLOWED_HOSTS=regent.lan' };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify(body), { status: 421 }));

    await expect(
      connect.run(["http://regent.lan:20128", "--password", "pw", "--tools", "claude"]),
    ).rejects.toThrow(/421.*ALLOWED_HOSTS=regent\.lan/);

    fetchSpy.mockImplementation(async (url) => {
      if (String(url).endsWith("/api/auth/login")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "set-cookie": "auth_token=t; Path=/" },
        });
      }
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    });
    await expect(
      connect.run(["http://regent.lan:20128", "--password", "pw", "--tools", "claude"]),
    ).rejects.toThrow(/session rejected: Unauthorized/);

    fetchSpy.mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/api/auth/login")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "set-cookie": "auth_token=t; Path=/" },
        });
      }
      if (u.endsWith("/api/keys")) {
        return new Response(
          JSON.stringify({ keys: [{ name: `cli-${os.hostname()}`, key: MY_KEY, isActive: true }] }),
          { status: 200 },
        );
      }
      if (u.endsWith("/v1/models")) return new Response(JSON.stringify(body), { status: 421 });
      return new Response(JSON.stringify({}), { status: 200 });
    });
    await expect(
      connect.run(["http://regent.lan:20128", "--password", "pw", "--tools", "claude"]),
    ).rejects.toThrow(/421.*ALLOWED_HOSTS=regent\.lan/);
  });

  it("normalizes server URLs, extracts auth_token from multiple Set-Cookie headers, and masks logged keys", async () => {
    const fetchSpy = mockServer();
    const base = fetchSpy.getMockImplementation();
    const keyHeaders = [];
    fetchSpy.mockImplementation((url, init) => {
      const u = String(url);
      if (u.endsWith("/api/auth/login")) {
        const headers = new Headers({ "content-type": "application/json" });
        headers.append("set-cookie", "other=1; Path=/");
        headers.append("set-cookie", "auth_token=abc.def.ghi; Path=/; HttpOnly");
        return Promise.resolve(
          new Response(JSON.stringify({ success: true }), { status: 200, headers }),
        );
      }
      if (u.endsWith("/api/keys")) {
        keyHeaders.push(init?.headers?.cookie || init?.headers?.Cookie);
      }
      return base(url, init);
    });

    expect(
      await connect.run(["gw.test:20128/extra/path/", "--password", "x", "--tools", "claude"]),
    ).toBe(0);
    expect(fetchSpy.mock.calls[0][0]).toBe("http://gw.test:20128/api/auth/login");
    expect(keyHeaders).toEqual(["auth_token=abc.def.ghi"]);
    expect(readJson(path.join(home, ".claude", "settings.json")).env.ANTHROPIC_BASE_URL).toBe(
      "http://gw.test:20128/v1",
    );

    const logged = console.log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("sk-min…0000");
    expect(logged).not.toContain(MY_KEY);

    console.log.mockClear();
    fetchSpy.mockImplementation((url, init) => {
      if (String(url).endsWith("/api/keys")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              keys: [{ name: `cli-${os.hostname()}`, key: "shortkey", isActive: true }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return base(url, init);
    });
    expect(
      await connect.run(["https://gw.test:20128/a/b/", "--password", "x", "--tools", "claude"]),
    ).toBe(0);
    expect(readJson(path.join(home, ".claude", "settings.json")).env.ANTHROPIC_BASE_URL).toBe(
      "https://gw.test:20128/v1",
    );
    const shortLogged = console.log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(shortLogged).toContain("(****)");
    expect(shortLogged).not.toContain("shortkey");
  });

  it("takes models from the server — nothing hardcoded", async () => {
    mockServer();
    expect(
      await connect.run(["http://gw.test", "--password", "x", "--tools", "claude,opencode"]),
    ).toBe(0);

    const env = readJson(path.join(home, ".claude", "settings.json")).env;
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("srv/opus");
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe("srv/sonnet[1m]");
    expect(env).not.toHaveProperty("ANTHROPIC_DEFAULT_HAIKU_MODEL");
    expect(env).not.toHaveProperty("ANTHROPIC_DEFAULT_FABLE_MODEL");
    expect(readJson(path.join(home, ".config", "opencode", "opencode.json")).model).toBe(
      "regent/srv/default",
    );

    const written = fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8");
    expect(written).toContain(MY_KEY);
    expect(written).not.toContain(SERVER_KEY);
    expect(env.ANTHROPIC_BASE_URL).toBe("http://gw.test/v1");
    const warnings = console.log.mock.calls
      .map((c) => c[0])
      .filter((l) => String(l).includes("not listed by server"));
    expect(warnings).toEqual([]);
  });

  it("clears a stale Claude tier the server no longer sets", async () => {
    const f = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const earlierRun = {
      ANTHROPIC_BASE_URL: "http://gw.test/v1",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "old/haiku",
    };
    fs.writeFileSync(f, JSON.stringify({ env: { ...earlierRun, KEEP: "1" } }));
    mockServer();
    await connect.run(["http://gw.test", "--password", "x", "--tools", "claude"]);
    const env = readJson(f).env;
    expect(env).not.toHaveProperty("ANTHROPIC_DEFAULT_HAIKU_MODEL");
    expect(env.KEEP).toBe("1");
  });

  it("each tool inherits its OWN server model, falling back to OpenCode's", async () => {
    const fetchSpy = mockServer();
    const base = fetchSpy.getMockImplementation();
    const json = (b) =>
      Promise.resolve(
        new Response(JSON.stringify(b), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    fetchSpy.mockImplementation((url) => {
      const u = String(url);
      const cur = (models) => ({
        installed: true,
        current: { baseUrl: "http://127.0.0.1:20128/v1", hasKey: true, models },
      });
      if (u.endsWith("/api/cli-tools/codex-settings"))
        return json(cur({ model: "srv/codex", subagent: null }));
      if (u.endsWith("/api/cli-tools/droid-settings"))
        return json(cur({ models: ["srv/droid"], active: "srv/droid" }));
      if (u.endsWith("/api/cli-tools/cline-settings")) return json(cur({ model: "srv/cline" }));
      if (u.endsWith("/api/cli-tools/crush-settings"))
        return json({ installed: false, config: null });
      return base(url);
    });

    expect(
      await connect.run([
        "http://gw.test",
        "--password",
        "x",
        "--tools",
        "codex,droid,cline,crush,kilo",
      ]),
    ).toBe(0);

    expect(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8")).toContain(
      'model = "srv/codex"',
    );
    expect(readJson(path.join(home, ".factory", "settings.json")).customModels[0].model).toBe(
      "srv/droid",
    );
    expect(readJson(path.join(home, ".cline", "data", "globalState.json")).openAiModelId).toBe(
      "srv/cline",
    );
    expect(
      readJson(path.join(home, ".config", "crush", "crush.json")).providers.regent.models[0].id,
    ).toBe("srv/default");
    expect(
      readJson(path.join(home, ".local", "share", "kilo", "auth.json"))["openai-compatible"].model,
    ).toBe("srv/default");

    for (const f of [
      path.join(home, ".codex", "config.toml"),
      path.join(home, ".factory", "settings.json"),
      path.join(home, ".cline", "data", "secrets.json"),
    ]) {
      const text = fs.readFileSync(f, "utf8");
      expect(text).toContain(MY_KEY);
      expect(text).not.toContain(SERVER_KEY);
    }
  });

  it("omp needs no model: configured even when the server has none", async () => {
    unreadableServer();
    expect(await connect.run(["http://gw.test", "--password", "x", "--tools", "omp"])).toBe(0);
    const text = fs.readFileSync(path.join(home, ".omp", "agent", "models.yml"), "utf8");
    expect(text).toContain(MY_KEY);
    expect(text).not.toContain(SERVER_KEY);
  });

  it("--model overrides every non-Claude tool's server value", async () => {
    mockServer();
    await connect.run([
      "http://gw.test",
      "--password",
      "x",
      "--tools",
      "opencode,kilo",
      "--model",
      "mine/all",
    ]);
    expect(readJson(path.join(home, ".config", "opencode", "opencode.json")).model).toBe(
      "regent/mine/all",
    );
    expect(
      readJson(path.join(home, ".local", "share", "kilo", "auth.json"))["openai-compatible"].model,
    ).toBe("mine/all");
  });

  it("an explicit tier flag beats the server's value", async () => {
    mockServer();
    await connect.run([
      "http://gw.test",
      "--password",
      "x",
      "--tools",
      "claude",
      "--opus",
      "mine/opus",
    ]);
    expect(
      readJson(path.join(home, ".claude", "settings.json")).env.ANTHROPIC_DEFAULT_OPUS_MODEL,
    ).toBe("mine/opus");
  });

  it("server config unreadable: Claude still gets URL + key, tiers left unset", async () => {
    unreadableServer();
    expect(await connect.run(["http://gw.test", "--password", "x", "--tools", "claude"])).toBe(0);
    const env = readJson(path.join(home, ".claude", "settings.json")).env;
    expect(env.ANTHROPIC_BASE_URL).toBe("http://gw.test/v1");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(MY_KEY);
    for (const m of tools.CLAUDE_MODELS) expect(env).not.toHaveProperty(m.envKey);
  });

  it("a non-Claude tool with no model anywhere is skipped and exits 1", async () => {
    unreadableServer();
    expect(await connect.run(["http://gw.test", "--password", "x", "--tools", "opencode"])).toBe(1);
    expect(fs.existsSync(path.join(home, ".config", "opencode", "opencode.json"))).toBe(false);
    expect(console.log.mock.calls.map((c) => c[0]).some((l) => String(l).includes("skipped"))).toBe(
      true,
    );
    expect(
      await connect.run([
        "http://gw.test",
        "--password",
        "x",
        "--tools",
        "opencode",
        "--model",
        "mine/m",
      ]),
    ).toBe(0);
    expect(readJson(path.join(home, ".config", "opencode", "opencode.json")).model).toBe(
      "regent/mine/m",
    );
  });

  describe("saved password", () => {
    let dataDir;

    beforeEach(() => {
      dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "9r-connect-data-"));
      vi.stubEnv("NINE_ROUTER_PASSWORD", "");
      vi.stubEnv("APPDATA", path.join(home, "AppData", "Roaming"));
    });
    afterEach(() => {
      fs.rmSync(dataDir, { recursive: true, force: true });
    });

    const storage = [
      { name: "an explicit data dir", root: () => dataDir, useDataDir: true },
      { name: "the user's home", root: () => home, useDataDir: false },
    ];

    const selectStorage = ({ useDataDir }) => vi.stubEnv("DATA_DIR", useDataDir ? dataDir : "");
    const savedFiles = (root) =>
      fs
        .readdirSync(root, { recursive: true })
        .filter((f) => path.basename(String(f)) === "connect.env")
        .map((f) => path.join(root, String(f)));
    const loginPasswords = (fetchSpy) =>
      fetchSpy.mock.calls
        .filter(([u]) => String(u).endsWith("/api/auth/login"))
        .map(([, init]) => JSON.parse(init.body).password);

    it.each(storage)(
      "--save stores the password owner-only under $name and later runs reuse it",
      async (where) => {
        selectStorage(where);
        const fetchSpy = mockServer();
        expect(
          await connect.run([
            "http://gw.test",
            "--password",
            's3cr"et',
            "--save",
            "--tools",
            "claude",
          ]),
        ).toBe(0);

        const files = savedFiles(where.root());
        expect(files).toHaveLength(1);
        if (process.platform !== "win32") expect(fs.statSync(files[0]).mode & 0o777).toBe(0o600);

        fetchSpy.mockClear();
        expect(await connect.run(["http://gw.test", "--tools", "claude"])).toBe(0);
        expect(loginPasswords(fetchSpy)).toEqual(['s3cr"et']);
      },
    );

    it("a saved password is bound to its server and never offered to another host", async () => {
      selectStorage(storage[0]);
      const fetchSpy = mockServer();
      await connect.run(["http://gw.test", "--password", "s3cret", "--save", "--tools", "claude"]);

      fetchSpy.mockClear();
      await expect(connect.run(["http://evil.test", "--tools", "claude"])).rejects.toThrow(
        /Password required/,
      );
      expect(loginPasswords(fetchSpy)).toEqual([]);
    });

    it("without --save nothing is written", async () => {
      selectStorage(storage[0]);
      mockServer();
      expect(await connect.run(["http://gw.test", "--password", "x", "--tools", "claude"])).toBe(0);
      expect(savedFiles(dataDir)).toEqual([]);
    });

    it("a hand-edited saved file with a bare value doesn't crash", async () => {
      selectStorage(storage[0]);
      const fetchSpy = mockServer();
      await connect.run(["http://gw.test", "--password", "x", "--save", "--tools", "claude"]);
      const [file] = savedFiles(dataDir);
      fs.writeFileSync(
        file,
        "NINE_ROUTER_SERVER=http://gw.test\nNINE_ROUTER_PASSWORD=bare-value\n",
      );

      fetchSpy.mockClear();
      expect(await connect.run(["http://gw.test", "--tools", "claude"])).toBe(0);
      expect(loginPasswords(fetchSpy)).toEqual(["bare-value"]);
    });
  });

  it("reset keeps going when one tool fails and returns 1", async () => {
    const f = path.join(home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "this is = = not toml [[[");
    const code = await connect.run(["--reset", "--tools", "codex,claude"]);
    expect(code).toBe(1);
    const lines = console.log.mock.calls.map((c) => c[0]);
    expect(lines.some((l) => l.startsWith("❌ OpenAI Codex CLI"))).toBe(true);
    expect(lines.some((l) => l.includes("Claude Code"))).toBe(true);
  });
});
