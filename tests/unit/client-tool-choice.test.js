import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const parameters = { type: "object", properties: { query: { type: "string" } } };
const messages = [{ role: "user", content: "Find it" }];

const CHAT = {
  format: "openai",
  endpoint: "/v1/chat/completions",
  tool: (name) => ({ type: "function", function: { name, parameters } }),
  force: (name) => ({ type: "function", function: { name } }),
  choices: { auto: "auto", none: "none", required: "required" },
};
const CLAUDE = {
  format: "claude",
  endpoint: "/v1/messages",
  tool: (name) => ({ name, input_schema: parameters }),
  force: (name) => ({ type: "tool", name }),
  choices: { auto: { type: "auto" }, none: { type: "none" }, required: { type: "any" } },
};
const CLIENTS = [
  ["chat", CHAT],
  ["Claude", CLAUDE],
];

const CODEX = { provider: "codex", model: "gpt-5.5" };
const GROK_CLI = { provider: "grok-cli", model: "grok-4.5" };
const COPILOT = { provider: "github", model: "gpt-5.5" };
const ZEN = { provider: "opencode-zen", model: "muse-spark-1.3" };
const ZEN_GPT = { provider: "opencode-zen", model: "gpt-5.5" };
const GO = { provider: "opencode-go", model: "muse-spark-1.3-contributor" };
const FREE = { provider: "opencode", model: "muse-spark-1.2-contributor-free" };
const FREE_AUTO_ONLY = { provider: "opencode", model: "muse-spark-1.3-contributor-free" };
const ZEN_FREE = { provider: "opencode-zen", model: "muse-spark-1.2-contributor-free" };
const ZEN_FREE_AUTO_ONLY = { provider: "opencode-zen", model: "muse-spark-1.3-contributor-free" };
const PROVIDERS_TAKING_EVERY_CHOICE = [
  ["Codex", CODEX],
  ["Codex's Responses Lite", { provider: "codex", model: "gpt-6-luna" }],
  ["Grok CLI", GROK_CLI],
  ["GitHub Copilot's /responses", COPILOT],
  ["Muse Spark on OpenCode Zen", ZEN],
  ["a GPT model on OpenCode Zen", ZEN_GPT],
  ["OpenCode Go", GO],
];
const PROVIDERS_TAKING_HOSTED_TOOLS = [
  ["Codex", CODEX],
  ["Grok CLI", GROK_CLI],
  ["GitHub Copilot's /responses", COPILOT],
  ["a GPT model on OpenCode Zen", ZEN_GPT],
];

async function sentFor(client, { provider, model }, request) {
  const { names, tools = names?.map(client.tool), tool_choice, headers = {} } = request;
  const body = {
    model,
    stream: false,
    max_tokens: 100,
    messages,
    ...(tools && { tools: structuredClone(tools) }),
    ...(tool_choice && { tool_choice }),
  };
  await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented", accessToken: "invented", providerSpecificData: {} },
    sourceFormatOverride: client.format,
    clientRawRequest: { endpoint: client.endpoint, body, headers },
    connectionId: "test-connection",
  });
  return JSON.parse(providerFetch.mock.lastCall[1].body);
}

beforeEach(() => {
  providerFetch.mockReset();
  providerFetch.mockImplementation(async (url) =>
    url.endsWith("/chat/completions")
      ? new Response("The requested model is not supported", { status: 400 })
      : new Response("no quota", { status: 402 }),
  );
});

const isDeclared = (sent, name) => {
  const prefixed = sent.input.flatMap((item) => item.tools ?? []);
  return [...(sent.tools ?? []), ...prefixed].some((tool) => tool.name === name);
};

describe.each(CLIENTS)("a %s client's tool choice", (_, client) => {
  it.each([...PROVIDERS_TAKING_EVERY_CHOICE, ["OpenCode Free", FREE], ["free Zen", ZEN_FREE]])(
    "names the forced tool as %s has it declared",
    async (_, upstream) => {
      const long = "open_terminal_".padEnd(140, "n");
      for (const name of ["search", long]) {
        const sent = await sentFor(client, upstream, {
          names: ["fetch", ` ${name}`],
          tool_choice: client.force(`${name} `),
        });

        expect(sent.tool_choice).toEqual({ type: "function", name: expect.any(String) });
        expect(sent.tool_choice.name.length).toBeLessThanOrEqual(128);
        expect(sent.tool_choice.name).not.toBe("fetch");
        expect(isDeclared(sent, sent.tool_choice.name)).toBe(true);
      }
    },
  );

  it.each(PROVIDERS_TAKING_EVERY_CHOICE)("reaches %s as a mode", async (_, upstream) => {
    for (const [mode, tool_choice] of Object.entries(client.choices)) {
      const sent = await sentFor(client, upstream, { names: ["search"], tool_choice });
      expect(sent.tool_choice).toBe(mode);
    }
  });

  it.each([
    ["none on OpenCode Free", FREE, client.choices.none],
    ["none on a free Zen model", ZEN_FREE, client.choices.none],
    ["a forced tool on an auto-only model", FREE_AUTO_ONLY, client.force("search")],
    ["a forced tool on an auto-only Zen model", ZEN_FREE_AUTO_ONLY, client.force("search")],
    ["required on an auto-only Zen model", ZEN_FREE_AUTO_ONLY, client.choices.required],
  ])("leaves the model free to choose instead of sending %s", async (_, upstream, tool_choice) => {
    const sent = await sentFor(client, upstream, { names: ["search"], tool_choice });
    expect(sent.tool_choice ?? "auto").toBe("auto");
  });

  it.each([
    ["OpenCode Free", { provider: "opencode", model: "big-pickle" }],
    ["OpenCode Zen", { provider: "opencode-zen", model: "mimo-v2.5-free" }],
  ])("is not sent to the free chat models of %s when it is none", async (_, upstream) => {
    const sent = await sentFor(client, upstream, {
      names: ["search"],
      tool_choice: client.choices.none,
    });
    expect(sent.messages.length).toBeGreaterThan(0);
    expect(sent).not.toHaveProperty("tool_choice");
  });

  it("reaches a paid chat model when it is none", async () => {
    const sent = await sentFor(
      client,
      { provider: "opencode-zen", model: "glm-5.3" },
      { names: ["search"], tool_choice: client.choices.none },
    );
    expect(sent.messages.length).toBeGreaterThan(0);
    expect(sent.tool_choice).toBe("none");
  });

  it("keeps the forced built-in tool declared beside the MCP tool that replaces it", async () => {
    const names = ["mcp__exa__web_search_exa", "WebSearch", "WebFetch"];
    const sent = await sentFor(client, ZEN_GPT, {
      names,
      tool_choice: client.force("WebSearch"),
      headers: { "user-agent": "claude-cli/2.0" },
    });
    expect(sent.tool_choice).toEqual({ type: "function", name: "WebSearch" });
    expect(names.map((name) => isDeclared(sent, name))).toEqual([true, true, false]);
  });

  it.each([
    ["Muse Spark", ZEN],
    ["a GPT model", ZEN_GPT],
  ])("keeps Zen's own tools from being called by %s when it is none", async (_, upstream) => {
    for (const names of [undefined, []]) {
      const sent = await sentFor(client, upstream, { names, tool_choice: client.choices.none });
      expect(sent.tools.map(({ name }) => name)).toEqual(["bash", "glob", "grep", "read"]);
      expect(sent.tool_choice).toBe("none");
    }
  });

  it.each([
    ["required on Zen", ZEN_GPT, client.choices.required],
    ["a forced tool on Zen", ZEN_GPT, client.force("search")],
    ["none on OpenCode Free", FREE, client.choices.none],
    ["none on a free Zen model", ZEN_FREE, client.choices.none],
  ])(
    "sends no %s when only the provider's own tools are there",
    async (_, upstream, tool_choice) => {
      const sent = await sentFor(client, upstream, { tool_choice });
      expect(sent.tools.length).toBeGreaterThan(0);
      expect(sent.tool_choice ?? "auto").toBe("auto");
    },
  );

  it.each([
    ["the request declares no tools", undefined, client.choices.required],
    ["the request declares no tools and forbids calls", undefined, client.choices.none],
    ["the tool list is empty", [], client.choices.none],
    ["the forced tool isn't declared", ["search"], client.force("fetch")],
    ["the client makes none", ["search"], undefined],
  ])("is left out when %s", async (_, names, tool_choice) => {
    for (const upstream of [CODEX, COPILOT]) {
      const sent = await sentFor(client, upstream, { names, tool_choice });
      expect(sent).not.toHaveProperty("tool_choice");
    }
  });
});

describe("a chat client's tool choice beside tools that are not functions", () => {
  const webSearch = { type: "web_search" };
  const patch = { type: "custom", name: "patch" };
  const nestedPatch = { type: "custom", custom: { name: "patch" } };
  const search = CHAT.tool("search");

  it.each(PROVIDERS_TAKING_HOSTED_TOOLS)("reaches %s as a mode", async (_, upstream) => {
    for (const tool of [webSearch, patch]) {
      for (const mode of ["auto", "none", "required"]) {
        const sent = await sentFor(CHAT, upstream, { tools: [tool], tool_choice: mode });
        expect(sent.tools.length).toBeGreaterThan(0);
        expect(sent.tool_choice).toBe(mode);
      }
    }
  });

  const PROVIDERS_BY_CUSTOM_TOOL_TYPE = [
    ["Codex", CODEX, "custom"],
    ["GitHub Copilot's /responses", COPILOT, "custom"],
    ["a GPT model on OpenCode Zen", ZEN_GPT, "custom"],
    ["Grok CLI", GROK_CLI, "function"],
    ["Muse Spark on OpenCode Zen", ZEN, "function"],
    ["OpenCode Go", GO, "function"],
  ];

  it.each(PROVIDERS_BY_CUSTOM_TOOL_TYPE)(
    "names the forced custom tool as %s has it declared",
    async (_, upstream, type) => {
      for (const tool_choice of [patch, nestedPatch]) {
        const sent = await sentFor(CHAT, upstream, { tools: [search, patch], tool_choice });
        expect(sent.tool_choice).toEqual({ type, name: "patch" });
        expect(sent.tools).toContainEqual(expect.objectContaining({ type, name: "patch" }));
      }
    },
  );

  it.each(PROVIDERS_BY_CUSTOM_TOOL_TYPE)(
    "reaches %s the same whether the custom tool is declared nested or with a top-level name",
    async (_, upstream, type) => {
      const syntax = "lark";
      const definition = "start: /.+/";
      for (const name of ["patch", " patch ", "patch_".padEnd(140, "n")]) {
        const tool_choice = { type: "custom", custom: { name } };
        const flat = await sentFor(CHAT, upstream, {
          tools: [
            search,
            { type: "custom", name, format: { type: "grammar", syntax, definition } },
          ],
          tool_choice,
        });
        const format = { type: "grammar", grammar: { syntax, definition } };
        const nested = await sentFor(CHAT, upstream, {
          tools: [search, { type: "custom", custom: { name, format } }],
          tool_choice,
        });

        expect(nested.tools).toEqual(flat.tools);
        expect(nested.tool_choice).toEqual(flat.tool_choice);
        expect(nested.tool_choice).toEqual({ type, name: expect.stringMatching(/^\S{1,128}$/) });
        expect(isDeclared(nested, nested.tool_choice.name)).toBe(true);
      }
    },
  );

  it.each([
    ["Codex", CODEX],
    ["GitHub Copilot's /responses", COPILOT],
  ])("declares nested custom tools to %s in the Responses shape", async (_, upstream) => {
    const nested = (name, format) => ({
      type: "custom",
      custom: { name, description: "Edit a file", format },
    });
    const grammar = { syntax: "regex", definition: ".+" };
    const sent = await sentFor(CHAT, upstream, {
      tools: [
        nested("patch", { type: "grammar", grammar }),
        nested("note", { type: "text" }),
        nestedPatch,
      ],
    });
    expect(sent.tools).toEqual([
      {
        type: "custom",
        name: "patch",
        description: "Edit a file",
        format: { type: "grammar", syntax: "regex", definition: ".+" },
      },
      { type: "custom", name: "note", description: "Edit a file", format: { type: "text" } },
      { type: "custom", name: "patch" },
    ]);
  });

  it.each([
    ["Codex", CODEX],
    ["Grok CLI", GROK_CLI],
    ["OpenCode Go", GO],
    ["Muse Spark on OpenCode Zen", ZEN],
    ["OpenCode Free", FREE],
  ])("forces no tool on %s when it takes none of the client's", async (_, upstream) => {
    for (const mode of ["auto", "required"]) {
      const sent = await sentFor(CHAT, upstream, {
        tools: [{ type: "unknown_hosted_tool" }],
        tool_choice: mode,
      });
      expect(sent.tool_choice ?? "auto").toBe("auto");
    }
  });

  it("still keeps Zen's own tools from being called when it is none", async () => {
    const sent = await sentFor(CHAT, ZEN, { tools: [webSearch], tool_choice: "none" });
    expect(sent.tools.map(({ name }) => name)).toContain("read");
    expect(sent.tool_choice).toBe("none");
  });
});

const ANTHROPIC = { provider: "anthropic", model: "claude-opus-5" };
const ZEN_CLAUDE = { provider: "opencode-zen", model: "claude-opus-5" };
const COPILOT_CLAUDE = { provider: "github", model: "claude-opus-5" };

const expectNeitherToolsNorChoice = (sent) => {
  expect(sent.messages.length).toBeGreaterThan(0);
  expect(sent).not.toHaveProperty("tools");
  expect(sent).not.toHaveProperty("tool_choice");
};

const toolSearch = { type: "tool_search_tool_regex_20251119", name: "tool_search_tool_regex" };

describe.each([
  ["chat", CHAT, { type: "web_search" }, [ANTHROPIC, COPILOT_CLAUDE]],
  ["Claude", CLAUDE, toolSearch, [ANTHROPIC]],
])(
  "a %s client's tool choice none in Claude's format",
  (_, client, hosted, upstreamsDroppingHosted) => {
    const tool_choice = client.choices.none;

    it.each([
      ["declares no tools", undefined],
      ["has an empty tool list", []],
      ["declares only a tool Zen doesn't get", [hosted]],
    ])("keeps Zen's own tools from being called when the request %s", async (_, tools) => {
      const sent = await sentFor(client, ZEN_CLAUDE, { tools, tool_choice });
      expect(sent.tools.map(({ name }) => name)).toEqual(["bash", "glob", "grep", "read"]);
      expect(sent.tool_choice).toEqual({ type: "none" });
    });

    it.each([
      ["Anthropic", ANTHROPIC],
      ["GitHub Copilot", COPILOT_CLAUDE],
    ])("is left out for %s when the request has no tools", async (_, upstream) => {
      for (const tools of [undefined, []]) {
        expectNeitherToolsNorChoice(await sentFor(client, upstream, { tools, tool_choice }));
      }
    });

    it("is left out when the provider gets none of the request's tools", async () => {
      for (const upstream of upstreamsDroppingHosted) {
        expectNeitherToolsNorChoice(
          await sentFor(client, upstream, { tools: [hosted], tool_choice }),
        );
      }
    });
  },
);

describe("a Claude client's tool choice beside Anthropic's web search", () => {
  const webSearch = { type: "web_search_20250305", name: "web_search" };
  const ownWebSearch = CLAUDE.tool("web_search");
  const search = CLAUDE.tool("search");
  const forceWebSearch = CLAUDE.force("web_search");
  const namesOf = (sent) => sent.tools.map(({ name }) => name);

  it("is left out for OpenCode Zen when it forces the search that is left out", async () => {
    const sent = await sentFor(CLAUDE, ZEN_CLAUDE, {
      tools: [webSearch, search],
      tool_choice: forceWebSearch,
    });
    expect(namesOf(sent)).toContain("search");
    expect(namesOf(sent)).not.toContain("web_search");
    expect(sent).not.toHaveProperty("tool_choice");
  });

  it("still forces the client's own tool of the same name", async () => {
    const sent = await sentFor(CLAUDE, ZEN_CLAUDE, {
      tools: [webSearch, ownWebSearch],
      tool_choice: forceWebSearch,
    });
    expect(namesOf(sent).filter((name) => name === "web_search")).toHaveLength(1);
    expect(sent.tool_choice).toEqual(forceWebSearch);
  });

  it.each([
    ["the claude provider", { provider: "claude", model: "claude-opus-5" }],
    ["Anthropic's API", ANTHROPIC],
    ["DeepSeek", { provider: "deepseek", model: "deepseek-v4-pro" }],
  ])("still forces the search for %s, which gets it", async (_, upstream) => {
    const sent = await sentFor(CLAUDE, upstream, {
      tools: [webSearch, search],
      tool_choice: forceWebSearch,
    });
    expect(sent.tools).toContainEqual(expect.objectContaining(webSearch));
    expect(sent.tool_choice).toEqual(forceWebSearch);
  });

  it("reaches OpenCode Zen as the client made it when it doesn't force the search", async () => {
    for (const tool_choice of [
      ...Object.values(CLAUDE.choices),
      CLAUDE.force("search"),
      CLAUDE.force("undeclared"),
      undefined,
    ]) {
      const sent = await sentFor(CLAUDE, ZEN_CLAUDE, { tools: [webSearch, search], tool_choice });
      expect(sent.tool_choice).toEqual(tool_choice);
    }
  });
});

describe("a chat client's tool choice in Claude's format", () => {
  const search = CHAT.tool("search");

  it.each([
    ["Anthropic", ANTHROPIC],
    ["OpenCode Zen", ZEN_CLAUDE],
    ["GitHub Copilot", COPILOT_CLAUDE],
  ])("reaches %s as the client made it", async (_, upstream) => {
    for (const [tool_choice, expected] of [
      ["none", { type: "none" }],
      ["auto", { type: "auto" }],
      ["required", { type: "any" }],
      [CHAT.force("search"), { type: "tool", name: "search" }],
      [undefined, undefined],
    ]) {
      const sent = await sentFor(CHAT, upstream, { tools: [search], tool_choice });
      expect(sent.tools.map(({ name }) => name)).toContain("search");
      expect(sent.tool_choice).toEqual(expected);
    }
  });

  it("is not sent to OpenCode's free tier when it is none", async () => {
    const free = { provider: "opencode", model: "union-alpha" };
    const sent = await sentFor(CHAT, free, { tools: [search], tool_choice: "none" });
    expect(sent.tools.map(({ name }) => name)).toContain("search");
    expect(sent).not.toHaveProperty("tool_choice");
  });
});
