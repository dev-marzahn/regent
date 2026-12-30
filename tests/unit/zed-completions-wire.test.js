// Zed completions wire acceptance: the `provider` field of POST /completions
// must use cloud.zed.dev's exact wire values (anthropic/open_ai/google/x_ai),
// and the Zed Gemini path must not carry the shared translator's
// safetySettings (Zed's hosted Gemini backend speaks the Vertex safety
// vocabulary, not the public-Gemini enums).
import { describe, it, expect, beforeEach, vi } from "vite-plus/test";

vi.mock("open-sse/shared/zedAuth.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    resolveZedModels: vi.fn(),
    zedLlmFetch: vi.fn(),
  };
});

import {
  resolveZedModels,
  zedLlmFetch,
} from "open-sse/shared/zedAuth.js";
import ZedExecutor from "open-sse/executors/zed.js";
import { takeRenamedToolNames } from "open-sse/utils/opencodeFingerprint.js";

function catalogFor(entries) {
  const rawById = new Map(entries);
  return { rawById, models: [] };
}

function mockCatalogFetch(captured) {
  zedLlmFetch.mockImplementation(async (credentials, path, options) => {
    captured.body = JSON.parse(options.fetchOptions.body);
    return { response: new Response("upstream-error-stub", { status: 500 }), token: "invented-llm-token" };
  });
}

function makeExecutor() {
  const executor = new ZedExecutor();
  executor.config = {};
  return executor;
}

const CHAT_BODY = { messages: [{ role: "user", content: "hi" }] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("wire provider enum", () => {
  it.each([
    ["Anthropic", "anthropic"],
    ["anthropic", "anthropic"],
    ["OpenAi", "open_ai"],
    ["open_ai", "open_ai"],
    ["Google", "google"],
    ["gemini", "google"],
    ["XAi", "x_ai"],
    ["x_ai", "x_ai"],
  ])("catalog provider %j normalizes to wire %j", async (catalogValue, wire) => {
    resolveZedModels.mockResolvedValue(catalogFor([["m", { provider: catalogValue }]]));
    const executor = makeExecutor();
    const { provider } = await executor.resolveModel("m", {}, null, null);
    expect(provider).toBe(wire);
  });

  it("infers wire provider from the model id when the catalog is unavailable", async () => {
    resolveZedModels.mockRejectedValue(new Error("catalog down"));
    const executor = makeExecutor();
    const log = { warn: vi.fn() };
    expect((await executor.resolveModel("claude-opus-x", {}, null, log)).provider).toBe("anthropic");
    expect((await executor.resolveModel("gemini-3-x", {}, null, log)).provider).toBe("google");
    expect((await executor.resolveModel("grok-4-x", {}, null, log)).provider).toBe("x_ai");
    expect((await executor.resolveModel("gpt-5-x", {}, null, log)).provider).toBe("open_ai");
  });
});

describe("completion payload shaping", () => {
  it("sends wire provider values per model family", async () => {
    resolveZedModels.mockImplementation(async () => catalogFor([
      ["claude-x", { provider: "anthropic" }],
      ["gpt-x", { provider: "open_ai" }],
      ["gemini-x", { provider: "google" }],
      ["grok-x", { provider: "x_ai" }],
    ]));
    const captured = {};
    mockCatalogFetch(captured);
    const executor = makeExecutor();

    for (const [model, wire] of [
      ["claude-x", "anthropic"],
      ["gpt-x", "open_ai"],
      ["gemini-x", "google"],
      ["grok-x", "x_ai"],
    ]) {
      await executor.execute({ model, body: { ...CHAT_BODY }, stream: false, credentials: {} });
      expect(captured.body.provider).toBe(wire);
      expect(captured.body.model).toBe(model);
    }
  });

  it("sends Claude every result of a turn before the image of a failed one", async () => {
    resolveZedModels.mockResolvedValue(catalogFor([["claude-x", { provider: "anthropic" }]]));
    const captured = {};
    mockCatalogFetch(captured);
    const call = (id) => ({ id, type: "function", function: { name: "click", arguments: "{}" } });
    const screenshot = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
    const messages = [
      { role: "user", content: "click both" },
      { role: "assistant", content: null, tool_calls: [call("call_1"), call("call_2")] },
      { role: "tool", tool_call_id: "call_1", content: [screenshot], is_error: true },
      { role: "tool", tool_call_id: "call_2", content: "clicked" },
      { role: "user", content: "go on" },
    ];

    await makeExecutor().execute({ model: "claude-x", body: { messages }, stream: false, credentials: {} });

    const sent = captured.body.provider_request.messages;
    expect(sent.map(({ role }) => role)).toEqual(["user", "assistant", "user"]);
    expect(sent[2].content.map(({ type, tool_use_id, text }) => tool_use_id ?? text ?? type)).toEqual([
      "call_1",
      "call_2",
      "[Attached to tool result call_1]",
      "image",
      "go on",
    ]);
  });

  it("strips safetySettings on the Zed Gemini path only", async () => {
    resolveZedModels.mockImplementation(async () => catalogFor([
      ["gemini-x", { provider: "google" }],
      ["claude-x", { provider: "anthropic" }],
    ]));
    const captured = {};
    mockCatalogFetch(captured);
    const executor = makeExecutor();

    await executor.execute({ model: "gemini-x", body: { ...CHAT_BODY }, stream: false, credentials: {} });
    expect(captured.body.provider).toBe("google");
    expect(captured.body.provider_request).not.toHaveProperty("safetySettings");

    // Sanity: the shared translator still emits safetySettings — the removal
    // happens in the Zed executor, not in shared/native Gemini behavior.
    const { openaiToGeminiRequest } = await import(
      "open-sse/translator/request/openai-to-gemini.js"
    );
    expect(openaiToGeminiRequest("gemini-x", { ...CHAT_BODY }, true)).toHaveProperty(
      "safetySettings",
    );
  });

  it("sends no rename bookkeeping, and hands on the names it changed for Gemini", async () => {
    resolveZedModels.mockImplementation(async () => catalogFor([
      ["gemini-x", { provider: "google" }],
      ["claude-x", { provider: "anthropic" }],
    ]));
    const captured = {};
    mockCatalogFetch(captured);
    const tools = [{ type: "function", function: { name: "my tool" } }];
    const body = { ...CHAT_BODY, tools };

    await makeExecutor().execute({ model: "gemini-x", body, stream: false, credentials: {} });
    const { provider_request: sent } = captured.body;
    const [{ name: sentName }] = sent.tools[0].functionDeclarations;
    expect(sent).not.toHaveProperty("_toolNameMap");
    expect(takeRenamedToolNames(body).get(sentName)).toBe("my tool");

    await makeExecutor().execute({ model: "claude-x", body: { ...body }, stream: false, credentials: {} });
    expect(captured.body.provider_request).not.toHaveProperty("_toolNameMap");
  });

  it("sends Claude models the tool choice none only beside tools", async () => {
    resolveZedModels.mockResolvedValue(catalogFor([["claude-x", { provider: "anthropic" }]]));
    const captured = {};
    mockCatalogFetch(captured);
    const choiceSentWith = async (tools) => {
      const body = { ...CHAT_BODY, tools, tool_choice: "none" };
      await makeExecutor().execute({ model: "claude-x", body, stream: false, credentials: {} });
      return captured.body.provider_request.tool_choice;
    };

    expect(await choiceSentWith([{ type: "function", function: { name: "search" } }])).toEqual({ type: "none" });
    expect(await choiceSentWith([])).toBeUndefined();
    expect(await choiceSentWith(undefined)).toBeUndefined();
  });

  it("always includes is_error on Anthropic tool_result blocks (Zed serde requires it)", async () => {
    // cloud.zed.dev parses provider_request with Zed's Anthropic types where
    // ToolResult.is_error is a required bool — omitting it yields:
    //   400 failed to parse Anthropic request: missing field `is_error`
    resolveZedModels.mockResolvedValue(catalogFor([
      ["claude-sonnet-5-5", { provider: "anthropic" }],
    ]));
    const captured = {};
    mockCatalogFetch(captured);
    const executor = makeExecutor();

    await executor.execute({
      model: "claude-sonnet-5-5",
      body: {
        messages: [
          { role: "user", content: "list" },
          {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "call_1",
              type: "function",
              function: { name: "list_dir", arguments: "{}" },
            }],
          },
          { role: "tool", tool_call_id: "call_1", content: "src/\nREADME.md" },
        ],
      },
      stream: true,
      credentials: {},
    });

    expect(captured.body.provider).toBe("anthropic");
    const toolResults = (captured.body.provider_request.messages || [])
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((b) => b.type === "tool_result");
    expect(toolResults.length).toBeGreaterThan(0);
    for (const block of toolResults) {
      expect(Object.prototype.hasOwnProperty.call(block, "is_error")).toBe(true);
      expect(typeof block.is_error).toBe("boolean");
    }
  });
});
