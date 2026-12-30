import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
const headroomFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));
vi.mock("../../open-sse/shared/zedAuth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveZedModels: async () => ({
    rawById: new Map([[MODEL, { provider: "anthropic" }]]),
    models: [],
  }),
  zedLlmFetch: async (_credentials, path, { fetchOptions }) => ({
    response: await providerFetch(path, fetchOptions),
    token: "invented-llm-token",
  }),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const MODEL = "claude-sonnet-4.5";
const LONG_OUTPUT = "npm ERR! missing script: build\n".repeat(40);

const failed = (id) => ({ id, failed: true });
const successful = (id) => ({ id, failed: false });

const CLAUDE_CLIENT = {
  format: "claude",
  endpoint: "/v1/messages",
  turn: (results) => [
    {
      role: "assistant",
      content: results.map(({ id }) => ({ type: "tool_use", id, name: "run", input: {} })),
    },
    {
      role: "user",
      content: results.map((result) => ({
        type: "tool_result",
        tool_use_id: result.id,
        content: LONG_OUTPUT,
        is_error: result.failed,
      })),
    },
  ],
  body: (turns) => ({
    max_tokens: 64,
    messages: [{ role: "user", content: "Build it" }, ...turns],
  }),
};
const RESPONSES_CLIENT = {
  format: "openai-responses",
  endpoint: "/v1/responses",
  turn: (results) => [
    ...results.map(({ id }) => ({
      type: "function_call",
      call_id: id,
      name: "run",
      arguments: "{}",
    })),
    ...results.map((result) => ({
      type: "function_call_output",
      call_id: result.id,
      output: LONG_OUTPUT,
      status: result.failed ? "error" : "completed",
    })),
  ],
  body: (turns) => ({ input: [{ role: "user", content: "Build it" }, ...turns] }),
};

const isResult = ({ role }) => role === "tool";
const shortened = (message) => (isResult(message) ? { ...message, content: "short" } : message);
const unchanged = (messages) => messages;

async function resultsClaudeGets({
  provider = "github",
  client = CLAUDE_CLIENT,
  turns,
  headroomAnswer,
}) {
  headroomFetch.mockImplementation(async (_url, { body }) =>
    Response.json({ messages: headroomAnswer(JSON.parse(body).messages) }),
  );
  const body = { model: MODEL, stream: true, ...client.body(turns.flatMap(client.turn)) };
  await handleChatCore({
    body,
    modelInfo: { provider, model: MODEL },
    credentials: { accessToken: "invented-token", copilotToken: "invented-token" },
    sourceFormatOverride: client.format,
    clientRawRequest: { endpoint: client.endpoint, body, headers: {} },
    connectionId: "test-connection",
    headroomEnabled: true,
    headroomUrl: "http://headroom.test",
  });
  expect(headroomFetch).toHaveBeenCalledOnce();
  expect(providerFetch).toHaveBeenCalledOnce();
  const sent = JSON.parse(providerFetch.mock.lastCall[1].body);
  return (sent.provider_request ?? sent).messages
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .filter(({ type }) => type === "tool_result");
}

const flagsById = (results) => results.map(({ tool_use_id, is_error }) => [tool_use_id, is_error]);
const hasOutput = ({ content }) => JSON.stringify(content).includes("npm ERR!");
const flags = (results) => results.map(({ is_error }) => is_error);

beforeEach(() => {
  headroomFetch.mockReset();
  providerFetch
    .mockReset()
    .mockImplementation(async () =>
      Response.json({ error: { message: "Refused" } }, { status: 400 }),
    );
  vi.stubGlobal("fetch", headroomFetch);
});
afterEach(async () => {
  await settleRequestBackgroundWork();
  vi.unstubAllGlobals();
});

describe("A failed tool result that went through Headroom", () => {
  describe.each([
    ["GitHub Copilot", "github"],
    ["Zed", "zed"],
  ])("to a Claude model on %s", (_label, provider) => {
    it.each([
      ["Claude", CLAUDE_CLIENT],
      ["Responses", RESPONSES_CLIENT],
    ])("is still a failure for a %s client, also when shortened", async (_client, client) => {
      const results = await resultsClaudeGets({
        provider,
        client,
        turns: [[failed("call_bad"), successful("call_good")]],
        headroomAnswer: (messages) => messages.map(shortened),
      });

      expect(flagsById(results)).toEqual([
        ["call_bad", true],
        ["call_good", false],
      ]);
      expect(JSON.stringify(results)).not.toContain("npm ERR!");
    });
  });

  const twoTurns = [[failed("call_bad")], [successful("call_good")]];

  const withoutResult = (id) => (messages) => messages.filter((m) => m.tool_call_id !== id);
  const withoutCall = (id) => (messages) =>
    messages.filter((m) => !m.tool_calls?.some((call) => call.id === id));
  const withoutTurn = (id) => (messages) => withoutCall(id)(withoutResult(id)(messages));

  it.each([
    ["drops the failed one", withoutTurn("call_bad"), [["call_good", false]]],
    ["drops the successful one", withoutTurn("call_good"), [["call_bad", true]]],
    [
      "adds messages before them",
      (messages) => [{ role: "user", content: "Summary" }, ...messages],
      [
        ["call_bad", true],
        ["call_good", false],
      ],
    ],
    [
      "swaps the turns",
      ([question, ...turns]) => [question, ...turns.slice(2), ...turns.slice(0, 2)],
      [
        ["call_good", false],
        ["call_bad", true],
      ],
    ],
  ])("keeps its failure to itself when Headroom %s", async (_case, headroomAnswer, expected) => {
    const results = await resultsClaudeGets({ turns: twoTurns, headroomAnswer });

    expect(flagsById(results.filter(hasOutput))).toEqual(expected);
  });

  const renamedCall = (id) => (id === "call_bad" ? "call_new" : id);
  const withAddedMessage = (message) => (messages) => [...messages, message];

  describe.each([
    ["GitHub Copilot", "github"],
    ["Zed", "zed"],
  ])("goes to %s as the client sent it when Headroom's answer", (_label, provider) => {
    it.each([
      ["is empty", () => []],
      [
        "leaves out the call ids",
        (messages) => messages.map(({ tool_call_id: _id, ...message }) => message),
      ],
      [
        "has another id for a call and its result",
        (messages) =>
          messages.map((message) => ({
            ...message,
            tool_call_id: renamedCall(message.tool_call_id),
            tool_calls: message.tool_calls?.map((call) => ({ ...call, id: renamedCall(call.id) })),
          })),
      ],
      ["has a call without its result", withoutResult("call_bad")],
      ["has a result without its call", withoutCall("call_bad")],
      [
        "has a message between a call and its result",
        (messages) =>
          messages.flatMap((message) =>
            isResult(message) ? [{ role: "user", content: "Summary" }, message] : [message],
          ),
      ],
      ["has null as a message", withAddedMessage(null)],
      ["has text as a message", withAddedMessage("text")],
      ["has a list as a message", withAddedMessage([])],
      ["has null in a user message", withAddedMessage({ role: "user", content: [null] })],
      ["has null in a system message", withAddedMessage({ role: "system", content: [null] })],
      [
        "has null as a call",
        withAddedMessage({ role: "assistant", content: "", tool_calls: [null] }),
      ],
      [
        "has a call without its function",
        withAddedMessage({
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call_bad", type: "function" }],
        }),
      ],
    ])("%s", async (_case, brokenAnswer) => {
      const results = await resultsClaudeGets({
        provider,
        turns: twoTurns,
        headroomAnswer: (messages) => brokenAnswer(messages.map(shortened)),
      });

      expect(flagsById(results)).toEqual([
        ["call_bad", true],
        ["call_good", false],
      ]);
      expect(results.every(hasOutput)).toBe(true);
    });
  });

  it("is still shortened beside a call that had no result when it was sent", async () => {
    const chatClientWithOpenCall = {
      format: "openai",
      endpoint: "/v1/chat/completions",
      turn: (results) => [
        {
          role: "assistant",
          content: "",
          tool_calls: [...results.map(({ id }) => id), "call_open"].map((id) => ({
            id,
            type: "function",
            function: { name: "run", arguments: "{}" },
          })),
        },
        ...results.map((result) => ({
          role: "tool",
          tool_call_id: result.id,
          content: LONG_OUTPUT,
          is_error: result.failed,
        })),
      ],
      body: CLAUDE_CLIENT.body,
    };
    const results = await resultsClaudeGets({
      provider: "zed",
      client: chatClientWithOpenCall,
      turns: [[failed("call_bad"), successful("call_good")]],
      headroomAnswer: (messages) => messages.map(shortened),
    });

    expect(flagsById(results)).toEqual([
      ["call_bad", true],
      ["call_good", false],
    ]);
    expect(results.some(hasOutput)).toBe(false);
  });

  describe("for a chat client that sends calls and results as content blocks", () => {
    const blockChatClient = {
      ...CLAUDE_CLIENT,
      format: "openai",
      endpoint: "/v1/chat/completions",
      turn: (results) => {
        const [calls, answers] = CLAUDE_CLIENT.turn(results);
        return [{ ...calls, tool_calls: [] }, answers];
      },
    };
    const mapResultBlocks = (change) => (messages) =>
      messages.map((message) =>
        Array.isArray(message.content)
          ? {
              ...message,
              content: message.content.flatMap((block) =>
                block.type === "tool_result" ? change(block) : [block],
              ),
            }
          : message,
      );
    const shortenedBlock = (block) => ({ ...block, content: "short" });

    it.each([
      ["is shortened when the answer fits", (block) => [shortenedBlock(block)], false],
      [
        "goes out as sent when the answer drops a result",
        (block) => (block.tool_use_id === "call_bad" ? [] : [shortenedBlock(block)]),
        true,
      ],
    ])("%s", async (_case, change, outputIsKept) => {
      const results = await resultsClaudeGets({
        provider: "zed",
        client: blockChatClient,
        turns: [[failed("call_bad"), successful("call_good")]],
        headroomAnswer: mapResultBlocks(change),
      });

      expect(flagsById(results)).toEqual([
        ["call_bad", true],
        ["call_good", false],
      ]);
      expect(results.map(hasOutput)).toEqual([outputIsKept, outputIsKept]);
    });
  });

  it.each([
    ["before", [[failed("call_0")], [successful("call_0")]]],
    ["after", [[successful("call_0")], [failed("call_0")]]],
  ])("is not marked %s a successful one with the same call id", async (_order, turns) => {
    const results = await resultsClaudeGets({ turns, headroomAnswer: unchanged });

    expect(flags(results)).toEqual([false, false]);
  });

  it("is not reported to Headroom", async () => {
    await resultsClaudeGets({ turns: twoTurns, headroomAnswer: unchanged });

    const { messages } = JSON.parse(headroomFetch.mock.lastCall[1].body);
    expect(messages.filter(isResult)).toEqual([
      { role: "tool", tool_call_id: "call_bad", content: LONG_OUTPUT },
      { role: "tool", tool_call_id: "call_good", content: LONG_OUTPUT },
    ]);
  });
});
