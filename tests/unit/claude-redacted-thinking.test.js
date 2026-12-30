import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));

import { DEFAULT_THINKING_CLAUDE_SIGNATURE } from "../../open-sse/config/defaultThinkingSignature.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import {
  clearClaudeThinkingStore,
  storeClaudeThinking,
} from "../../open-sse/services/claudeThinkingStore.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { prepareClaudeRequest } from "../../open-sse/translator/formats/claude.js";
import { prepareTranslatedRequest } from "../../open-sse/utils/claudeTranslated.js";

const MODEL = "claude-sonnet-4-5";
const CONNECTION = "connection-1";
const GATEWAY_KEY = "key-1";
const CLAUDE_DATA = Buffer.from([0x12, 0x04, 0x01, 0x02, 0x03, 0x04]).toString("base64");
const MORE_CLAUDE_DATA = Buffer.from([0x12, 0x04, 0x05, 0x06, 0x07, 0x08]).toString("base64");
const UNKNOWN_SHAPE_DATA = "data-in-a-shape-of-its-own";

const redacted = (data) => ({ type: "redacted_thinking", data });
const signed = { type: "thinking", thinking: "plan", signature: CLAUDE_DATA };
const placeholder = {
  type: "thinking",
  thinking: ".",
  signature: DEFAULT_THINKING_CLAUDE_SIGNATURE,
};
const toolUse = { type: "tool_use", id: "toolu_1", name: "get_time", input: {} };

const CLAUDE_CODE = {
  provider: "claude",
  headers: { "user-agent": "claude-cli/2.1.0 (external, cli)" },
};
const OTHER_CLIENT = { provider: "claude", headers: {} };
const CUSTOM_PROVIDER = { provider: "anthropic-compatible-lab", headers: {} };
const CLAUDE_CODE_TO_CUSTOM_PROVIDER = { ...CLAUDE_CODE, provider: CUSTOM_PROVIDER.provider };
const ROUTES = [
  ["Claude Code to claude", CLAUDE_CODE],
  ["another Claude client to claude", OTHER_CLIENT],
  ["a client to a custom Anthropic provider", CUSTOM_PROVIDER],
];

const TRANSLATED_ROUTES = ROUTES.slice(1);

const remember = (content) =>
  storeClaudeThinking({
    content,
    provider: "claude",
    model: MODEL,
    connectionId: CONNECTION,
    apiKeyId: GATEWAY_KEY,
  });

const followUp = (...assistantMessages) => ({
  model: MODEL,
  max_tokens: 4096,
  stream: false,
  thinking: { type: "enabled", budget_tokens: 2048 },
  messages: [
    { role: "user", content: "what time is it" },
    ...structuredClone(assistantMessages).map((content) => ({ role: "assistant", content })),
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "12:00" }] },
  ],
});

const reply = (content) =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: MODEL,
    content,
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  });

const send = (route, assistantContent, replyContent) =>
  sendSplit(route, [assistantContent], replyContent);

async function sendSplit(
  { provider, headers, baseUrl = "https://claude.example/v1" },
  assistantMessages,
  replyContent = [{ type: "text", text: "It is noon." }],
) {
  fetchMock.mockResolvedValueOnce(reply(replyContent));
  const body = followUp(...assistantMessages);
  const result = await handleChatCore({
    body,
    modelInfo: { provider, model: MODEL },
    credentials: {
      apiKey: "sk-ant-api03-fake",
      connectionId: CONNECTION,
      providerSpecificData: { baseUrl },
    },
    clientRawRequest: { endpoint: "/v1/messages", body, headers },
    connectionId: CONNECTION,
    apiKey: "sk-client-test",
    apiKeyId: GATEWAY_KEY,
    sourceFormatOverride: FORMATS.CLAUDE,
  });
  expect(result.success).toBe(true);
  await result.response.text();
  const upstream = JSON.parse(fetchMock.mock.lastCall[1].body).messages[1].content;
  return upstream.map(({ cache_control: _marker, ...block }) => block);
}

beforeEach(() => {
  clearClaudeThinkingStore();
  fetchMock.mockReset();
});

describe("signed thinking without text from Claude Code to a custom Anthropic provider", () => {
  const turn = [{ ...signed, thinking: "" }, toolUse];

  it("stays as it came at Anthropic's own address", async () => {
    const route = { ...CLAUDE_CODE_TO_CUSTOM_PROVIDER, baseUrl: "https://api.anthropic.com/v1" };
    expect(await send(route, turn)).toEqual(turn);
  });

  it("gives way to the placeholder at another address", async () => {
    expect(await send(CLAUDE_CODE_TO_CUSTOM_PROVIDER, turn)).toEqual([placeholder, toolUse]);
  });
});

describe("redacted_thinking in a follow-up", () => {
  it.each(ROUTES)("reaches the provider in its place: %s", async (_name, route) => {
    const rest = [redacted(CLAUDE_DATA), redacted(MORE_CLAUDE_DATA), toolUse];
    const [first, ...others] = await send(route, [signed, ...rest]);
    expect(first).toMatchObject({ type: "thinking", thinking: "plan" });
    expect(others).toEqual(rest);
  });

  it.each(ROUTES)("needs no placeholder as the only thinking: %s", async (_name, route) => {
    const turn = [redacted(CLAUDE_DATA), toolUse];
    expect(await send(route, turn)).toEqual(turn);
  });

  it.each(ROUTES)("gives way to the placeholder when foreign: %s", async (_name, route) => {
    for (const data of ["gAAAAABforeign", "", undefined, 7]) {
      expect(await send(route, [redacted(data), toolUse])).toEqual([placeholder, toolUse]);
    }
  });

  it.each(TRANSLATED_ROUTES)(
    "joins its turn when sent as a message of its own: %s",
    async (_name, route) => {
      const emptyText = { type: "text", text: "" };
      const split = [[redacted(CLAUDE_DATA), emptyText], [toolUse]];
      expect(await sendSplit(route, split)).toEqual([redacted(CLAUDE_DATA), toolUse]);
    },
  );

  it.each(TRANSLATED_ROUTES)(
    "leaves no trace of a message that held only a foreign one: %s",
    async (_name, route) => {
      const split = [[redacted("gAAAAABforeign")], [toolUse]];
      expect(await sendSplit(route, split)).toEqual([placeholder, toolUse]);
    },
  );

  it.each(TRANSLATED_ROUTES)(
    "leaves the cache marker on the turn before when it is a whole turn: %s",
    (_name, { provider }) => {
      const body = followUp([toolUse]);
      body.messages.push(
        { role: "assistant", content: [redacted(CLAUDE_DATA)] },
        { role: "user", content: "go on" },
      );
      const { messages } = prepareTranslatedRequest(body, provider);
      expect(messages[1].content.at(-1)).toEqual({
        ...toolUse,
        cache_control: { type: "ephemeral" },
      });
      expect(messages[3].content).toEqual([redacted(CLAUDE_DATA)]);
    },
  );

  it("is not doubled by the copy Regent stored", async () => {
    const turn = [redacted(CLAUDE_DATA), toolUse];
    remember(turn);
    expect(await send(OTHER_CLIENT, turn)).toEqual(turn);
  });

  it("does not keep Regent from restoring the signed thinking the client lost", async () => {
    const secondToolUse = { ...toolUse, id: "toolu_2" };
    const turn = [
      signed,
      redacted(CLAUDE_DATA),
      toolUse,
      redacted(MORE_CLAUDE_DATA),
      secondToolUse,
    ];
    remember(turn);
    const unsigned = { type: "thinking", thinking: "plan" };
    const allRedacted = [redacted(CLAUDE_DATA), redacted(MORE_CLAUDE_DATA)];
    expect(await send(OTHER_CLIENT, [unsigned, ...turn.slice(1)])).toEqual(turn);
    expect(await send(OTHER_CLIENT, [...allRedacted, toolUse, secondToolUse])).toEqual(turn);
  });

  it("stays when the stored copy lacks it", async () => {
    remember([signed, toolUse]);
    expect(await send(OTHER_CLIENT, [redacted(MORE_CLAUDE_DATA), toolUse])).toEqual([
      signed,
      redacted(MORE_CLAUDE_DATA),
      toolUse,
    ]);
  });

  it("is kept in any shape once Claude has sent it", async () => {
    const turn = [redacted(UNKNOWN_SHAPE_DATA), toolUse];
    expect(await send(CLAUDE_CODE, turn, turn)).toEqual([placeholder, toolUse]);
    expect(await send(CLAUDE_CODE, turn)).toEqual(turn);
  });

  it("is still dropped for DeepSeek and left alone for opencode", () => {
    const sent = (provider) =>
      prepareClaudeRequest(followUp([redacted(CLAUDE_DATA), toolUse]), provider).messages[1]
        .content;
    expect(sent("deepseek")).toMatchObject([{ type: "thinking", thinking: "." }, toolUse]);
    expect(sent("opencode")).toMatchObject([redacted(CLAUDE_DATA), toolUse]);
  });
});
