import { describe, it, expect, vi, afterEach } from "vite-plus/test";
import {
  buildModelGroups,
  collectModelValues,
  liveModelCaps,
} from "@/shared/utils/selectableModels.js";
import { loadActiveModelValues } from "@/app/(dashboard)/dashboard/cli-tools/connect/activeModels";
import { initPiExtra, piBody } from "@/app/(dashboard)/dashboard/cli-tools/connect/piCaps";

const noConnections = {
  connections: [],
  allConnections: [],
  modelAliases: {},
  customModels: [],
  disabledModels: {},
};
const active = (id, provider) => ({ id, provider, isActive: true });
const valuesFor = (input) => collectModelValues(buildModelGroups({ ...noConnections, ...input }));

describe("buildModelGroups / collectModelValues for Add All Active Models", () => {
  it("includes a no-auth free provider that has no connection row", () => {
    const values = valuesFor({});

    expect(values).toContain("oc/union-alpha");
    expect(values).toContain("oc/muse-spark-1.2-contributor-free");
    expect(values).not.toContain("oc/jev-1.13-free");
  });

  it("includes custom models registered under the provider alias", () => {
    const customModels = [
      { providerAlias: "oc", id: "big-pickle", type: "llm", name: "big-pickle" },
      { providerAlias: "oc", id: "glm-5.3-flash-free", type: "llm", name: "glm-5.3-flash-free" },
    ];

    const values = valuesFor({ customModels });

    expect(values).toContain("oc/big-pickle");
    expect(values).toContain("oc/glm-5.3-flash-free");
  });

  it("includes user aliases for a passthrough provider", () => {
    expect(valuesFor({ modelAliases: { "oc/beam-free": "oc/beam-free" } })).toContain(
      "oc/beam-free",
    );
  });

  it("skips models disabled for the provider", () => {
    const values = valuesFor({
      customModels: [{ providerAlias: "oc", id: "big-pickle", type: "llm" }],
      disabledModels: { oc: ["big-pickle", "union-alpha"] },
    });

    expect(values).not.toContain("oc/big-pickle");
    expect(values).not.toContain("oc/union-alpha");
    expect(values).toContain("oc/muse-spark-1.2-contributor-free");
  });

  it("offers an auth-requiring provider only once it has an active connection, under its routing alias", () => {
    const withoutConnection = valuesFor({});
    const connection = [active("c1", "claude")];
    const withConnection = valuesFor({ connections: connection, allConnections: connection });
    const added = withConnection.filter((value) => !withoutConnection.includes(value));

    expect(withoutConnection.some((value) => value.startsWith("cc/"))).toBe(false);
    expect(added.length).toBeGreaterThan(0);
    expect(added.every((value) => value.startsWith("cc/"))).toBe(true);
    expect(withConnection.some((value) => value.startsWith("claude/"))).toBe(false);
  });

  it("drops providers whose connections are all deactivated", () => {
    const values = valuesFor({
      allConnections: [{ id: "c1", provider: "gemini", isActive: false }],
    });

    expect(values.some((value) => value.startsWith("gemini/"))).toBe(false);
  });

  it("returns unique values only", () => {
    const customModels = [
      { providerAlias: "oc", id: "jev-1.13-free", type: "llm" },
      { providerAlias: "oc", id: "jev-1.13-free", type: "llm" },
    ];

    const values = valuesFor({ customModels });

    expect(values.filter((value) => value === "oc/jev-1.13-free")).toHaveLength(1);
  });

  it("treats missing inputs like empty ones and an empty group map as no values", () => {
    expect(buildModelGroups()).toEqual(buildModelGroups(noConnections));
    expect(collectModelValues(buildModelGroups())).toContain("oc/union-alpha");
    expect(collectModelValues({})).toEqual([]);
  });
});

describe("loadActiveModelValues (connect panel's Add all active)", () => {
  const responses = (overrides = {}) => ({
    "/api/providers": { connections: [] },
    "/api/models/alias": { aliases: {} },
    "/api/models/custom": { models: [] },
    "/api/models/disabled": { disabled: {} },
    ...overrides,
  });
  const stubFetch = (map) => {
    const calls = [];
    vi.stubGlobal("fetch", async (url) => {
      calls.push(url);
      const body = map[url];
      return body === undefined
        ? { ok: false, json: async () => ({}) }
        : { ok: true, json: async () => body };
    });
    return calls;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("resolves at click time from providers, aliases, custom and disabled models", async () => {
    const calls = stubFetch(
      responses({
        "/api/models/custom": { models: [{ providerAlias: "oc", id: "big-pickle", type: "llm" }] },
        "/api/models/disabled": { disabled: { oc: ["union-alpha"] } },
      }),
    );
    const values = await loadActiveModelValues();
    expect(calls).toEqual(
      expect.arrayContaining([
        "/api/providers",
        "/api/models/alias",
        "/api/models/custom",
        "/api/models/disabled",
      ]),
    );
    expect(values).toContain("oc/muse-spark-1.2-contributor-free");
    expect(values).toContain("oc/big-pickle");
    expect(values).not.toContain("oc/union-alpha");
  });

  it("reads live per-account catalogs for active connections only", async () => {
    const calls = stubFetch(
      responses({
        "/api/providers": {
          connections: [active("c1", "cursor"), { id: "c2", provider: "cursor", isActive: false }],
        },
        "/api/providers/c1/models": { models: [{ id: "cursor-live-1", name: "Cursor Live" }] },
      }),
    );
    const values = await loadActiveModelValues();
    expect(calls).toContain("/api/providers/c1/models");
    expect(calls).not.toContain("/api/providers/c2/models");
    expect(values.filter((v) => v.startsWith("cu/"))).toEqual(["cu/cursor-live-1"]);
  });

  it("falls back to the always-offered no-auth models when every endpoint fails", async () => {
    stubFetch({});
    await expect(loadActiveModelValues()).resolves.toEqual(valuesFor({}));
  });
});

describe("Pi body keeps per-model caps", () => {
  const base = {
    baseUrl: "http://localhost:20128/v1",
    apiKey: "",
    slots: {},
    options: {},
    scope: "",
  };

  it("sends picked caps and leaves unknown models to the route's merge", () => {
    const extra = initPiExtra({
      modelCaps: {
        "cc/a": { contextWindow: 1000000, maxTokens: 128000 },
        "cc/b": { contextWindow: 16384120000 },
      },
    });
    const body = piBody({ ...base, models: ["cc/a", "cc/b", "cc/new"], extra });
    expect(body.models).toEqual([
      { id: "cc/a", name: "cc/a", contextWindow: 1000000, maxTokens: 128000 },
      { id: "cc/b", name: "cc/b", contextWindow: 200000, maxTokens: 64000 },
      { id: "cc/new", name: "cc/new" },
    ]);
  });
});

describe("live per-account catalogs", () => {
  const commandcode = [
    {
      id: "deepseek/deepseek-v4.1-flash-fast",
      name: "DeepSeek V4.1 Flash Fast (latest)",
      contextLength: 1000000,
      isVL: true,
      isReasoning: true,
    },
  ];

  it("surfaces a commandcode model under its alias", () => {
    const connection = [active("conn-1", "commandcode")];
    const groups = buildModelGroups({
      ...noConnections,
      connections: connection,
      allConnections: connection,
      liveModels: { commandcode },
    });

    expect(collectModelValues(groups)).toContain("cmc/deepseek/deepseek-v4.1-flash-fast");

    const row = groups.commandcode.models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-fast");
    expect(row.caps).toEqual({
      vision: true,
      reasoning: true,
      contextWindow: 1000000,
      maxOutput: undefined,
    });
  });

  it("keeps providers whose catalog rows carry no capability fields", () => {
    const connection = [active("conn-2", "zed")];
    const values = valuesFor({
      connections: connection,
      allConnections: connection,
      liveModels: { zed: [{ id: "zed-model", name: "Zed Model" }] },
    });

    expect(values).toContain("zd/zed-model");
    expect(liveModelCaps({ id: "zed-model", name: "Zed Model" })).toBeUndefined();
  });
});

describe("live rows carry the provider's capability data through to caps", () => {
  it("passes thinking_levels on, so a card can map real levels", () => {
    const connection = [active("c1", "commandcode")];
    const groups = buildModelGroups({
      connections: connection,
      allConnections: connection,
      liveModels: {
        commandcode: [
          {
            id: "deepseek/deepseek-v4.1-flash-fast",
            name: "DeepSeek V4.1 Flash Fast",
            contextLength: 1000000,
            isVL: true,
            isReasoning: true,
            thinking_levels: ["none", "low", "high", "max"],
          },
        ],
      },
    });

    const row = groups.commandcode.models.find(
      (m) => m.value === "cmc/deepseek/deepseek-v4.1-flash-fast",
    );
    expect(row.caps.thinking_levels).toEqual(["none", "low", "high", "max"]);
  });

  it("reports caps for a row that only carries levels", () => {
    expect(liveModelCaps({ id: "m", thinking_levels: ["low", "high"] })).toEqual({
      vision: false,
      reasoning: false,
      contextWindow: undefined,
      maxOutput: undefined,
      thinking_levels: ["low", "high"],
    });
  });
});
