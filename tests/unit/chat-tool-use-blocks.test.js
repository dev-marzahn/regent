import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));
vi.mock("../../open-sse/shared/zedAuth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveZedModels: async () => ({
    rawById: new Map([["claude-sonnet-4.5", { provider: "anthropic" }]]),
    models: [],
  }),
  zedLlmFetch: async (_credentials, path, { fetchOptions }) => ({
    response: await providerFetch(path, fetchOptions),
    token: "invented-llm-token",
  }),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { openaiToClaudeRequest } =
  await import("../../open-sse/translator/request/openai-to-claude.js");

const SEES_IMAGES = { provider: "openai", model: "gpt-4o" };
const READS_TEXT_ONLY = { provider: "deepseek", model: "deepseek-chat" };
const CLAUDE_TARGETS = [
  ["a provider in Claude's format", { provider: "anthropic", model: "claude-sonnet-4.5" }],
  ["GitHub Copilot", { provider: "github", model: "claude-sonnet-4.5" }],
  ["Zed", { provider: "zed", model: "claude-sonnet-4.5" }],
];

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";
const PDF = "JVBERi0xLjQKJcfsj6IKNSAwIG9iago8PC9MZW5ndGg=";
const image = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } };
const pdf = {
  type: "document",
  title: "report.pdf",
  source: { type: "base64", media_type: "application/pdf", data: PDF },
};

const text = (value) => ({ type: "text", text: value });
const user = (...content) => ({ role: "user", content });
const assistant = (...content) => ({ role: "assistant", content });
const call = (id, input = {}) => ({ type: "tool_use", id, name: `run_${id}`, input });
const result = (id, content, fields = {}) => ({
  type: "tool_result",
  tool_use_id: id,
  content,
  ...fields,
});
const chatCall = (id, args = "{}") => ({
  id,
  type: "function",
  function: { name: `run_${id}`, arguments: args },
});
const toolMessage = (id, content) => ({ role: "tool", tool_call_id: id, content });
const TASK = { role: "user", content: "List the files" };

const messagesSentTo = (target, ...messages) =>
  messagesOfAttempt(target, { stream: true, messages: structuredClone([TASK, ...messages]) });

async function messagesOfAttempt({ provider, model }, clientBody) {
  const body = { ...clientBody, model };
  providerFetch.mockClear();
  await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: {
      apiKey: "invented-key",
      accessToken: "invented-token",
      copilotToken: "invented-token",
    },
    sourceFormatOverride: "openai",
    clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: {} },
    connectionId: "test-connection",
  });
  expect(providerFetch).toHaveBeenCalledOnce();
  const sent = JSON.parse(providerFetch.mock.lastCall[1].body);
  return (sent.provider_request ?? sent).messages;
}

const turnSentTo = async (target, ...messages) =>
  (await messagesSentTo(target, ...messages)).slice(1);

const blocksOfType = (messages, wanted) =>
  messages
    .flatMap(({ content }) => (Array.isArray(content) ? content : []))
    .filter(({ type }) => type === wanted);

beforeEach(() => {
  providerFetch
    .mockReset()
    .mockImplementation(async () =>
      Response.json({ error: { message: "Refused" } }, { status: 400 }),
    );
});
afterEach(settleRequestBackgroundWork);

describe("tool_use blocks of a chat client, to a provider in the chat format", () => {
  it("become tool calls, each answered by one tool message", async () => {
    const sent = await turnSentTo(
      SEES_IMAGES,
      assistant(text("Looking"), call("a", { path: "/" }), call("b")),
      user(result("b", [text("two")]), result("a", "one"), text("Go on")),
    );

    expect(sent).toEqual([
      {
        role: "assistant",
        content: "Looking",
        tool_calls: [chatCall("a", '{"path":"/"}'), chatCall("b")],
      },
      toolMessage("a", "one"),
      toolMessage("b", "two"),
      { role: "user", content: "Go on" },
    ]);
  });

  it.each([
    ["only some results are there", [user(result("a", "one"))], ["one", ""]],
    [
      "a user's text comes before the results",
      [user(text("Wait")), user(result("a", "one"), result("b", "two"))],
      ["one", "two"],
    ],
    [
      "the results come in separate messages",
      [user(result("a", "one"), text("Wait")), user(result("b", "two"))],
      ["one", "two"],
    ],
    [
      "one result is a tool message",
      [user(result("a", "one"), text("Wait")), toolMessage("b", "two")],
      ["one", "two"],
    ],
    ["a result has no content", [user(result("a"), result("b", "two"))], ["", "two"]],
  ])("have one answer each when %s", async (_case, answers, [one, two]) => {
    const [, ...afterCalls] = await turnSentTo(
      SEES_IMAGES,
      assistant(call("a"), call("b")),
      ...answers,
    );

    expect(afterCalls.slice(0, 2)).toEqual([toolMessage("a", one), toolMessage("b", two)]);
    expect(afterCalls.slice(2).filter(({ role }) => role === "tool")).toEqual([]);
  });

  it("keep their own results when a later turn uses the same ids", async () => {
    const sent = await turnSentTo(
      SEES_IMAGES,
      assistant(call("a")),
      user(result("a", "first")),
      assistant(call("a")),
      user(result("a", "second")),
      { role: "assistant", content: null, tool_calls: [chatCall("a")] },
      toolMessage("a", "third"),
    );

    expect(sent.map(({ role, content }) => (role === "tool" ? content : role))).toEqual([
      "assistant",
      "first",
      "assistant",
      "second",
      "assistant",
      "third",
    ]);
  });

  it("keep the images and files inside and beside a result", async () => {
    const [, answer, attached] = await turnSentTo(
      { provider: "openrouter", model: "anthropic/claude-sonnet-4.5" },
      assistant(call("a")),
      user(result("a", [text("Done"), image, { type: "search_result", title: "Found" }]), pdf),
    );

    expect(answer.content).toBe('Done\n{"type":"search_result","title":"Found"}');
    expect(attached.content).toMatchObject([
      text("[Image from tool result a]"),
      { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
      {
        type: "file",
        file: { filename: "report.pdf", file_data: `data:application/pdf;base64,${PDF}` },
      },
    ]);
  });

  it("tell a model that reads only text what was left out", async () => {
    const sent = await turnSentTo(
      READS_TEXT_ONLY,
      assistant(call("a")),
      user(result("a", [text("Done"), image]), pdf),
    );

    expect(sent.slice(1)).toEqual([
      toolMessage("a", "Done\n[image omitted: model has no vision support]"),
      { role: "user", content: "[file omitted: model has no document support]" },
    ]);
  });

  it("keep the text of documents inside and beside a result for a model that reads only text", async () => {
    const note = {
      type: "document",
      title: "n.txt",
      source: { type: "text", media_type: "text/plain", data: "hello doc" },
    };
    const page = { type: "document", source: { type: "content", content: [text("Page"), image] } };

    const sent = await turnSentTo(
      READS_TEXT_ONLY,
      assistant(call("a")),
      user(result("a", [text("Done"), note, page]), note),
    );

    const noteText = '<file name="n.txt">\nhello doc\n</file>';
    expect(sent.slice(1)).toEqual([
      toolMessage("a", `Done\n${noteText}\nPage\n[image omitted: model has no vision support]`),
      { role: "user", content: noteText },
    ]);
  });

  it("keep a result's image for a combo's next model when the first reads only text", async () => {
    const clientBody = {
      stream: true,
      messages: [TASK, assistant(call("a")), user(result("a", [text("Done"), image]), image)],
    };

    await messagesOfAttempt(READS_TEXT_ONLY, clientBody);
    const sent = await messagesOfAttempt(
      { provider: "claude", model: "claude-sonnet-4.5" },
      clientBody,
    );

    const [answer] = blocksOfType(sent, "tool_result");
    expect(answer.content).toMatchObject([text("Done"), image]);
    expect(blocksOfType(sent, "image")).toMatchObject([image]);
  });

  it("leave a message that has tool_calls, and its results, as they were sent", async () => {
    const messages = [
      { role: "assistant", content: [text("Looking")], tool_calls: [chatCall("a")] },
      user(result("a", "one"), text("Go on")),
    ];

    expect(await turnSentTo(SEES_IMAGES, ...messages)).toEqual(messages);
  });
});

describe("tool_use blocks of a chat client, to a Claude model", () => {
  it.each(CLAUDE_TARGETS)(
    "reach %s with their results, failed ones as failed",
    async (_name, target) => {
      const sent = await messagesSentTo(
        target,
        assistant(text("Looking"), call("a", { path: "/" }), call("b")),
        user(result("a", "one"), result("b", "no such file", { is_error: true }), text("Go on")),
      );

      expect(blocksOfType(sent, "tool_use")).toMatchObject([
        { id: "a", name: "run_a", input: { path: "/" } },
        { id: "b", name: "run_b", input: {} },
      ]);
      expect(blocksOfType(sent, "tool_result")).toMatchObject([
        { tool_use_id: "a", is_error: false },
        { tool_use_id: "b", is_error: true },
      ]);
      expect(JSON.stringify(blocksOfType(sent, "tool_result"))).toMatch(/one.*no such file/);
      expect(blocksOfType(sent, "text").map((block) => block.text)).toEqual(
        expect.arrayContaining(["Looking", "Go on"]),
      );
    },
  );

  it.each(CLAUDE_TARGETS)("reach %s behind the text that follows them", async (_name, target) => {
    const sent = await messagesSentTo(
      target,
      assistant(text("Before"), call("a"), text("Between"), call("b"), text("After")),
      user(result("a", "one"), result("b", "two")),
    );

    const turn = sent.find(({ role }) => role === "assistant").content;
    const callsStart = turn.findIndex(({ type }) => type === "tool_use");
    const said = turn.slice(0, callsStart).map((block) => block.text);
    expect(said.join("\n").split(/\n+/)).toEqual(["Before", "Between", "After"]);
    expect(turn.slice(callsStart).map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("keep the thinking before them in its place when text follows them", () => {
    const thinking = { type: "thinking", thinking: "Hm", signature: "invented" };
    const { messages } = openaiToClaudeRequest("claude-sonnet-4.5", {
      messages: [TASK, assistant(thinking, call("a"), text("After"))],
    });

    expect(messages[1].content.map(({ type }) => type)).toEqual(["thinking", "text", "tool_use"]);
  });

  it("keep the text of a document beside a result for a model that takes no documents", async () => {
    const sent = await messagesSentTo(
      { provider: "anthropic-compatible-test", model: "glm-5.2" },
      assistant(call("a")),
      user(result("a", "one"), { type: "document", source: { type: "text", data: "hello doc" } }),
    );

    expect(blocksOfType(sent, "text")).toContainEqual(
      expect.objectContaining({ text: "<file>\nhello doc\n</file>" }),
    );
  });
});
