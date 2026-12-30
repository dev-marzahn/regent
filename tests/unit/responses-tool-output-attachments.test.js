import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
const zedFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));
vi.mock("../../open-sse/shared/zedAuth.js", async (importActual) => ({
  ...(await importActual()),
  resolveZedModels: async () => ({ rawById: new Map(), models: [] }),
  zedLlmFetch: (...args) => zedFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { GithubExecutor } = await import("../../open-sse/executors/github.js");
const { translateRequest } = await import("../../open-sse/translator/index.js");
const { openaiToOpenAIResponsesRequest } =
  await import("../../open-sse/translator/request/openai-responses.js");

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";
const PDF = "JVBERi0xLjQKJcfsj6IKNSAwIG9iago8PC9MZW5ndGg=";
const LINK = "https://example.com/screen.png";

const text = (value) => ({ type: "input_text", text: value });
const inlineImage = { type: "input_image", image_url: `data:image/png;base64,${PNG}` };
const linkedImage = { type: "input_image", image_url: LINK };
const pdf = {
  type: "input_file",
  filename: "report.pdf",
  file_data: `data:application/pdf;base64,${PDF}`,
};

const ask = { type: "message", role: "user", content: [text("Take a screenshot")] };
const call = (call_id) => ({
  type: "function_call",
  call_id,
  name: "screenshot",
  arguments: "{}",
});
const result = (call_id, output, fields) => ({
  type: "function_call_output",
  call_id,
  output,
  ...fields,
});
const customCall = (call_id) => ({
  type: "custom_tool_call",
  call_id,
  name: "browser",
  input: "shot",
});
const customResult = (call_id, output) => ({
  type: "custom_tool_call_output",
  call_id,
  output,
});

const tools = [
  { type: "function", name: "screenshot", parameters: { type: "object", properties: {} } },
  { type: "custom", name: "browser" },
];

async function bodySentTo({ provider, model }, input) {
  const body = { model, stream: false, tools, input: structuredClone(input) };
  await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "invented-key", copilotToken: "invented-token" },
    sourceFormatOverride: "openai-responses",
    clientRawRequest: {
      endpoint: "/v1/responses",
      body,
      headers: { "user-agent": "demo-client/1.0" },
    },
    connectionId: "test-connection",
  });
  if (provider !== "zed") return JSON.parse(providerFetch.mock.lastCall[1].body);
  const { provider_request } = JSON.parse(zedFetch.mock.lastCall[2].fetchOptions.body);
  return provider_request;
}

const chatMessages = (input) =>
  translateRequest("openai-responses", "openai", "demo", { input: structuredClone(input) })
    .messages;

const withoutCacheMarker = ({ cache_control: _marker, ...block }) => block;
const lastTurn = ({ messages }) => messages.at(-1).content.map(withoutCacheMarker);

const claude = { provider: "claude", model: "claude-sonnet-4-5" };
const customAnthropic = { provider: "anthropic-compatible-demo", model: "claude-sonnet-4-5" };
const copilotClaude = { provider: "github", model: "claude-sonnet-4.5" };
const zedClaude = { provider: "zed", model: "claude-sonnet-4-5" };
const claudeProviders = [
  ["Claude", claude],
  ["a custom Anthropic provider", customAnthropic],
  ["Copilot's Claude models", copilotClaude],
  ["Zed's Claude models", zedClaude],
];

const refusal = () => Response.json({ error: { message: "Refused" } }, { status: 400 });

beforeEach(() => {
  providerFetch.mockReset().mockImplementation(async () => refusal());
  zedFetch.mockReset().mockImplementation(async () => ({
    response: refusal(),
    token: "invented-llm-token",
  }));
});
afterEach(settleRequestBackgroundWork);

describe.each(claudeProviders)("A Responses client's tool output for %s", (_label, target) => {
  const toolResult = (tool_use_id, content, is_error = false) => ({
    type: "tool_result",
    tool_use_id,
    content,
    is_error,
  });
  const inlineBlock = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: PNG },
  };
  const linkedBlock = { type: "image", source: { type: "url", url: LINK } };
  const label = (id) => ({ type: "text", text: `[Image from tool result ${id}]` });

  it("keeps every result behind its call and names the result of each image", async () => {
    const sent = await bodySentTo(target, [
      ask,
      call("call_1"),
      customCall("call_2"),
      call("call_3"),
      result("call_1", [text("Home page"), inlineImage]),
      customResult("call_2", [text("Login page"), linkedImage]),
      result("call_3", "done"),
    ]);

    expect(lastTurn(sent)).toEqual([
      toolResult("call_1", "Home page"),
      toolResult("call_2", "Login page"),
      toolResult("call_3", "done"),
      label("call_1"),
      inlineBlock,
      label("call_2"),
      linkedBlock,
    ]);
  });

  it("tells Claude that a call failed and still shows its image", async () => {
    const failed = { is_error: true };
    const sent = await bodySentTo(target, [
      ask,
      call("call_1"),
      call("call_2"),
      result("call_1", [text("Page crashed"), inlineImage], failed),
      result("call_2", [inlineImage], failed),
    ]);

    expect(lastTurn(sent)).toEqual([
      toolResult("call_1", "Page crashed", true),
      toolResult("call_2", "(attached below)", true),
      label("call_1"),
      inlineBlock,
      label("call_2"),
      inlineBlock,
    ]);
  });
});

describe("A Responses client's tool output for the other formats", () => {
  const input = [ask, call("call_1"), result("call_1", [text("Home page"), inlineImage])];
  const sentIn = (format) =>
    translateRequest("openai-responses", format, "demo", { tools, input: structuredClone(input) });

  const imageLocations = [
    ["openai", (sent) => sent.messages.at(-1).content.at(-1).image_url.url],
    ["gemini", (sent) => sent.contents.at(-1).parts.at(-1).inlineData.data],
    [
      "kiro",
      (sent) => sent.conversationState.currentMessage.userInputMessage.images[0].source.bytes,
    ],
    ["ollama", (sent) => sent.messages.at(-1).images[0]],
    ["commandcode", (sent) => sent.params.messages.at(-1).content.at(-1).image],
  ];

  it.each(imageLocations)("puts the image where %s takes a user's image", (format, imageIn) => {
    const sent = sentIn(format);

    expect(imageIn(sent)).toContain(PNG);
    expect(JSON.stringify(sent).split(PNG)).toHaveLength(2);
    expect(JSON.stringify(sent)).toContain("Home page");
  });

  it("sends Cursor, which takes no image, the text alone", () => {
    const sent = JSON.stringify(sentIn("cursor"));

    expect(sent).toContain("Home page");
    expect(sent).not.toContain(PNG);
  });

  it("sends Ollama a result that holds only an image", () => {
    const imageOnly = [ask, call("call_1"), result("call_1", [inlineImage])];
    const { messages } = translateRequest("openai-responses", "ollama", "demo", {
      input: imageOnly,
    });

    expect(messages.map(({ role }) => role)).toEqual(["user", "assistant", "tool", "user"]);
  });

  it.each([
    ["an empty list", [], "[]"],
    ["a list with only empty text", [text("")], '[{"type":"input_text","text":""}]'],
  ])("sends Ollama a result for %s", (_label, output, expected) => {
    const { messages } = translateRequest("openai-responses", "ollama", "demo", {
      input: [ask, call("call_1"), result("call_1", output)],
    });

    expect(messages.slice(2)).toEqual([
      { role: "tool", tool_name: "screenshot", content: expected },
    ]);
  });
});

describe("The chat messages made from a Responses client's tool outputs", () => {
  const history = (output) => [ask, call("call_1"), result("call_1", output)];
  const resultText = (output) =>
    chatMessages(history(output)).find(({ role }) => role === "tool").content;

  it("show the images of a turn before the next call and before the user's next message", () => {
    const shot = [text("Home page"), inlineImage];
    const messages = chatMessages([
      ...history(shot),
      call("call_2"),
      result("call_2", shot),
      { type: "message", role: "user", content: [text("Go on")] },
    ]);

    const roles = ["user", "assistant", "tool", "user", "assistant", "tool", "user", "user"];
    expect(messages.map(({ role }) => role)).toEqual(roles);
    expect(messages[3].content[0].text).toBe("[Image from tool result call_1]");
    expect(messages[6].content[0].text).toBe("[Image from tool result call_2]");
    expect(messages[7].content).toEqual([{ type: "text", text: "Go on" }]);
  });

  it("carry an inline file as a chat client's file", () => {
    expect(chatMessages(history([text("Report"), pdf])).slice(2)).toEqual([
      { role: "tool", tool_call_id: "call_1", content: "Report" },
      {
        role: "user",
        content: [
          { type: "text", text: "[File from tool result call_1]" },
          { type: "file", file: { filename: "report.pdf", file_data: pdf.file_data } },
        ],
      },
    ]);
  });

  it.each([
    ["a string", ' {"ok": true}\n', ' {"ok": true}\n'],
    ["text parts", [text("one"), { type: "output_text", text: "two" }, "three"], "one\ntwo\nthree"],
    ["an object", { ok: true }, '{"ok":true}'],
    ["null", null, "null"],
    [
      "unknown parts",
      [text("one"), { type: "chart", points: [1, 2] }, null, 7],
      'one\n{"type":"chart","points":[1,2]}\nnull\n7',
    ],
    [
      "an image only its provider can open",
      [{ type: "input_image", file_id: "file-1" }],
      '{"type":"input_image","file_id":"file-1"}',
    ],
    [
      "a linked file",
      [{ type: "input_file", file_url: "https://example.com/a.pdf" }],
      '{"type":"input_file","file_url":"https://example.com/a.pdf"}',
    ],
    [
      "an inline image that isn't base64",
      [{ type: "input_image", image_url: "data:image/svg+xml,%3Csvg%3E" }],
      '{"type":"input_image","image_url":"data:image/svg+xml,%3Csvg%3E"}',
    ],
    [
      "an image address in capitals",
      [{ type: "input_image", image_url: "HTTPS://example.com/a.png" }],
      '{"type":"input_image","image_url":"HTTPS://example.com/a.png"}',
    ],
  ])("keep %s as text", (_label, output, expected) => {
    const messages = chatMessages(history(output));

    expect(messages).toHaveLength(3);
    expect(resultText(output)).toBe(expected);
  });

  it("leave the base64 of an unknown part out", () => {
    const sent = resultText([{ type: "image", mimeType: "image/png", data: `${PNG}`.repeat(4) }]);

    expect(sent).toContain("image/png");
    expect(sent).not.toContain(PNG);
  });
});

describe("A tool output's image for a model without vision", () => {
  const blindChat = { provider: "deepseek", model: "deepseek-v4-pro" };
  const input = [
    ask,
    call("call_0"),
    result("call_0", [text("Old page"), inlineImage]),
    call("call_1"),
    call("call_2"),
    result("call_1", [text("Home page"), inlineImage]),
    result("call_2", "done"),
  ];

  it("becomes the note a user's image becomes", async () => {
    const { messages } = await bodySentTo(blindChat, input);
    const results = messages.filter(({ role }) => role === "tool").map(({ content }) => content);

    expect(results).toEqual([
      "Old page\n[Previous image omitted from context.]",
      "Home page\n[image omitted: model has no vision support]",
      "done",
    ]);
    expect(JSON.stringify(messages)).not.toContain(PNG);
  });

  it("is still in the client's request for the next model of a combo", async () => {
    const body = { model: blindChat.model, stream: false, input: structuredClone(input) };
    const attempt = { ...body };
    await handleChatCore({
      body: attempt,
      modelInfo: blindChat,
      credentials: { apiKey: "invented-key" },
      sourceFormatOverride: "openai-responses",
      connectionId: "test-connection",
    });

    expect(body.input).toEqual(input);
  });
});

describe("A tool output for a provider in the Responses format", () => {
  const codex = { provider: "codex", model: "gpt-5.4" };
  const outputs = ({ input }) => input.filter(({ output }) => output).map(({ output }) => output);

  it("goes out as sent, a file the model isn't known to read included", async () => {
    const output = [text("Home page"), inlineImage, pdf];

    expect(
      outputs(await bodySentTo(codex, [ask, call("call_1"), result("call_1", output)])),
    ).toEqual([output]);
  });

  it("loses only its image for a model without vision", async () => {
    const blind = { provider: "codex", model: "gpt-oss-120b" };
    const sent = await bodySentTo(blind, [
      ask,
      call("call_1"),
      result("call_1", [text("Home page"), inlineImage, pdf]),
    ]);

    expect(outputs(sent)).toEqual([
      [text("Home page"), pdf, text("[image omitted: model has no vision support]")],
    ]);
  });
});

describe("A file part in a chat request", () => {
  const file = { filename: "report.pdf", file_data: pdf.file_data };
  const messages = [{ role: "user", content: [{ type: "file", file }] }];

  it("reaches the Responses format as a file", () => {
    const { input } = openaiToOpenAIResponsesRequest("gpt-5.4", { messages }, true, {});

    expect(input[0].content).toEqual([{ type: "input_file", ...file }]);
  });

  it("reaches Copilot's chat endpoint, which takes no files, without its base64", () => {
    const sent = new GithubExecutor().sanitizeMessagesForChatCompletions({ messages });

    expect(sent.messages[0].content[0].text).toContain("report.pdf");
    expect(sent.messages[0].content[0].text).not.toContain(PDF);
  });
});
