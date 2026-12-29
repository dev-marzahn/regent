import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { isValidClaudeSignature } = await import("../../open-sse/utils/claudeSignature.js");

const ASKED = "Run pwd";
const SAID = "Running it";
const REASONED = "The user wants the directory";
const PRINTED = "/tmp";
const CALL_ID = "toolu_1";
const CLAUDE_SIGNATURE = Buffer.from([0x12, 0x04, 0x01, 0x02, 0x03, 0x04]).toString("base64");

const UNSIGNED = { type: "thinking", thinking: REASONED };
const SIGNED = { ...UNSIGNED, signature: CLAUDE_SIGNATURE };
const REDACTED = { type: "redacted_thinking", data: CLAUDE_SIGNATURE };
const FOREIGN_REDACTED = { type: "redacted_thinking", data: "gAAAAABforeign" };

const chatClient = (reasoning, options = {}) => ({
  format: "openai",
  endpoint: "/v1/chat/completions",
  request: {
    ...options,
    messages: [
      { role: "user", content: ASKED },
      {
        role: "assistant",
        content: SAID,
        ...reasoning,
        tool_calls: [
          { id: CALL_ID, type: "function", function: { name: "bash", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: CALL_ID, content: PRINTED },
    ],
  },
});

const RESPONSES_CLIENT = {
  format: "openai-responses",
  endpoint: "/v1/responses",
  request: {
    input: [
      { type: "message", role: "user", content: ASKED },
      { type: "reasoning", id: "rs_1", summary: [{ type: "summary_text", text: REASONED }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: SAID }] },
      { type: "function_call", call_id: CALL_ID, name: "bash", arguments: "{}" },
      { type: "function_call_output", call_id: CALL_ID, output: PRINTED },
    ],
  },
};

const THINKING_ON = { thinking: { type: "enabled", budget_tokens: 2000 } };

const claudeClient = (thinking, options = {}) => ({
  format: "claude",
  endpoint: "/v1/messages",
  request: {
    max_tokens: 4000,
    ...options,
    messages: [
      { role: "user", content: ASKED },
      {
        role: "assistant",
        content: [
          ...thinking,
          { type: "text", text: SAID },
          { type: "tool_use", id: CALL_ID, name: "bash", input: {} },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: CALL_ID, content: PRINTED }] },
    ],
  },
});

const redactedTurnClient = (redacted) => ({
  format: "claude",
  endpoint: "/v1/messages",
  request: {
    max_tokens: 4000,
    context_management: { edits: [{ type: "clear_thinking_20251015", keep: "all" }] },
    messages: [
      { role: "user", content: ASKED },
      { role: "assistant", content: [redacted] },
      { role: "user", content: "Go on" },
    ],
  },
});

const lastRequestSent = () => JSON.parse(providerFetch.mock.lastCall[1].body);

async function historySent({ format, endpoint, request }, provider, model) {
  const body = { model, stream: false, ...structuredClone(request) };
  await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented" },
    sourceFormatOverride: format,
    clientRawRequest: { endpoint, body, headers: {} },
    connectionId: "test-connection",
  });
  const [url] = providerFetch.mock.lastCall;
  expect(new URL(url).pathname).toMatch(/\/messages$/);
  return lastRequestSent().messages;
}

const historyWith = (...thinking) => [
  { role: "user", content: [expect.objectContaining({ type: "text", text: ASKED })] },
  {
    role: "assistant",
    content: [
      ...thinking,
      { type: "text", text: SAID },
      expect.objectContaining({ type: "tool_use", id: CALL_ID, name: "bash", input: {} }),
    ],
  },
  {
    role: "user",
    content: [
      expect.objectContaining({ type: "tool_result", tool_use_id: CALL_ID, content: PRINTED }),
    ],
  },
];

beforeEach(() => {
  providerFetch.mockReset();
  providerFetch.mockImplementation(async () => new Response("{}", { status: 400 }));
});

describe.each([
  ["opencode-zen", "claude-opus-5"],
  ["opencode-zen", "claude-unlisted-9"],
  ["opencode-go", "claude-haiku-5-5"],
  ["opencode-go", "claude-unlisted-9"],
])("the history sent to %s for %s", (provider, model) => {
  it.each([
    ["chat", chatClient({ reasoning_content: REASONED })],
    ["Responses", RESPONSES_CLIENT],
    ["Claude", claudeClient([UNSIGNED])],
  ])("has a %s client's text and tools without its unsigned reasoning", async (_name, client) => {
    expect(await historySent(client, provider, model)).toEqual(historyWith());
  });

  it.each([
    ["chat", chatClient({ reasoning_content: REASONED, reasoning_signature: CLAUDE_SIGNATURE })],
    ["Claude", claudeClient([SIGNED])],
  ])("keeps reasoning a %s client sends with Claude's signature", async (_name, client) => {
    expect(await historySent(client, provider, model)).toEqual(historyWith(SIGNED));
  });

  it("keeps redacted thinking with Claude's signature beside a tool call", async () => {
    const client = claudeClient([REDACTED]);
    expect(await historySent(client, provider, model)).toEqual(historyWith(REDACTED));
  });

  it("loses redacted thinking with unrecognised data", async () => {
    const client = claudeClient([FOREIGN_REDACTED]);
    expect(await historySent(client, provider, model)).toEqual(historyWith());
  });

  it("keeps an assistant turn of only signed redacted thinking", async () => {
    const history = await historySent(redactedTurnClient(REDACTED), provider, model);
    expect(history.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
    expect(history[1].content).toEqual([REDACTED]);
    expect(lastRequestSent()).not.toHaveProperty("context_management");
  });

  it("loses an assistant turn of only unrecognised redacted thinking", async () => {
    const history = await historySent(redactedTurnClient(FOREIGN_REDACTED), provider, model);
    expect(history.map(({ role }) => role)).toEqual(["user"]);
  });
});

describe("a model with a thinking budget", () => {
  it.each([
    [
      "a chat client's unsigned reasoning",
      chatClient({ reasoning_content: REASONED }, { reasoning_effort: "high" }),
    ],
    ["a Claude client's unsigned reasoning", claudeClient([UNSIGNED], THINKING_ON)],
    ["no reasoning from a Claude client", claudeClient([], THINKING_ON)],
  ])("gets signed thinking before a tool call that had %s", async (_name, client) => {
    const history = await historySent(client, "opencode-zen", "claude-sonnet-4-5");

    expect(history).toEqual(historyWith(expect.objectContaining({ type: "thinking" })));
    expect(isValidClaudeSignature(history[1].content[0].signature)).toBe(true);
  });

  it.each([
    ["signed reasoning", [SIGNED], THINKING_ON],
    ["thinking off and no reasoning", [], {}],
  ])("gets a Claude client's history with %s as it was sent", async (_name, thinking, options) => {
    const client = claudeClient(thinking, options);
    const [asked, answered, printed] = await historySent(
      client,
      "opencode-zen",
      "claude-sonnet-4-5",
    );
    const cache_control = { type: "ephemeral" };

    expect(asked).toEqual({ role: "user", content: [{ type: "text", text: ASKED }] });
    expect(answered).toEqual({
      role: "assistant",
      content: [
        ...thinking,
        { type: "text", text: SAID },
        { type: "tool_use", id: CALL_ID, name: "bash", input: {}, cache_control },
      ],
    });
    expect(printed).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: CALL_ID, content: PRINTED, cache_control }],
    });
  });
});

it.each([
  ["opencode-zen", "qwen3.6-plus"],
  ["opencode-zen", "union-alpha"],
  ["opencode-go", "minimax-m3"],
])("%s still gets unsigned reasoning for %s", async (provider, model) => {
  expect(await historySent(claudeClient([UNSIGNED]), provider, model)).toEqual(
    historyWith(UNSIGNED),
  );
});
