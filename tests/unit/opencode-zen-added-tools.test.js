import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const ADDED = ["bash", "glob", "grep", "read"];
const noParameters = { type: "object", properties: {} };
const ownParameters = { type: "object", properties: { path: { type: "string" } } };

const claudeTool = (name, description, input_schema) => ({ name, description, input_schema });
const responsesTool = (name, description, parameters) => ({
  type: "function",
  name,
  description,
  parameters,
});
const chatTool = (name, description, parameters) => ({
  type: "function",
  function: { name, description, parameters },
});

const ownTool = (shape, name) => shape(name, "Declared by the client", ownParameters);
const addedTools = (shape, names = ADDED) =>
  names.map((name) => shape(name, `OpenCode built-in ${name} tool`, noParameters));

const CLAUDE_CLIENT = { format: "claude", endpoint: "/v1/messages" };
const CHAT_CLIENT = { format: "openai", endpoint: "/v1/chat/completions" };

async function sentToZen({ format, endpoint }, request) {
  const body = {
    max_tokens: 100,
    stream: false,
    messages: [{ role: "user", content: "Run pwd" }],
    ...request,
  };
  await handleChatCore({
    body,
    modelInfo: { provider: "opencode-zen", model: body.model },
    credentials: { apiKey: "sk-invented" },
    sourceFormatOverride: format,
    clientRawRequest: { endpoint, body, headers: {} },
    connectionId: "test-connection",
  });
  const [url, { body: sent }] = providerFetch.mock.lastCall;
  return { path: new URL(url).pathname, ...JSON.parse(sent) };
}

const withoutMarker = ({ cache_control: _marker, ...tool }) => tool;

beforeEach(() => {
  providerFetch.mockReset();
  providerFetch.mockImplementation(async () => new Response("no quota", { status: 402 }));
});

describe.each(["claude-opus-5", "qwen3.6-plus"])(
  "a Claude client's request to Zen's %s",
  (model) => {
    it("carries the added tools in Claude's shape when the client has none", async () => {
      const { path, tools } = await sentToZen(CLAUDE_CLIENT, { model });

      expect(path).toBe("/zen/v1/messages");
      expect(tools).toEqual(addedTools(claudeTool));
    });

    it("carries the client's own tools once, then the added tools it lacks", async () => {
      const tools = ["search", "bash"].map((name) => ownTool(claudeTool, name));
      const request = { model, tools };
      const before = structuredClone(request);

      const sent = await sentToZen(CLAUDE_CLIENT, request);

      expect(sent.tools.map(withoutMarker)).toEqual([
        ownTool(claudeTool, "search"),
        ownTool(claudeTool, "bash"),
        ...addedTools(claudeTool, ["glob", "grep", "read"]),
      ]);
      expect(request).toEqual(before);
    });
  },
);

it("a Claude request keeps the cache marker on the client's last tool and four markers at most", async () => {
  const cache_control = { type: "ephemeral" };
  const text = (words) => [{ type: "text", text: words, cache_control }];

  const sent = await sentToZen(CLAUDE_CLIENT, {
    model: "claude-opus-5",
    system: text("Be brief"),
    tools: ["search", "fetch"].map((name) => ({ ...ownTool(claudeTool, name), cache_control })),
    messages: [
      { role: "user", content: text("Run pwd") },
      { role: "assistant", content: text("Done") },
      { role: "user", content: text("Again") },
    ],
  });

  const marked = sent.tools.filter((tool) => tool.cache_control).map(({ name }) => name);
  expect(marked).toEqual(["fetch"]);
  expect(JSON.stringify(sent).match(/"cache_control"/g).length).toBeLessThanOrEqual(4);
});

it.each([
  ["kimi-k3", "/zen/v1/chat/completions", chatTool],
  ["gpt-5.5", "/zen/v1/responses", responsesTool],
  ["muse-spark-1.3", "/zen/v1/responses", responsesTool],
])("%s on OpenCode Zen gets the added tools in the shape of %s", async (model, path, shape) => {
  const sent = await sentToZen(CHAT_CLIENT, { model, tools: [ownTool(chatTool, "search")] });

  expect(sent.path).toBe(path);
  expect(sent.tools).toEqual([
    expect.objectContaining(ownTool(shape, "search")),
    ...addedTools(shape),
  ]);
});
