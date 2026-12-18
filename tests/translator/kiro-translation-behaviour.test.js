import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import "./registerAll.js";
import { translateRequest, translateResponse, initState } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { kiroToClaudeNonStreaming } from "../../open-sse/translator/response/kiro-to-claude.js";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const C2K = (body, credentials = null, model = "claude-sonnet-4.5") =>
  translateRequest(FORMATS.CLAUDE, FORMATS.KIRO, model, body, true, credentials, "kiro");

const O2K = (body, model = "claude-sonnet-4.5") =>
  translateRequest(FORMATS.OPENAI, FORMATS.KIRO, model, body, true, null, "kiro");

const R2K = (model, body) =>
  translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.KIRO, model, body, true, null, "kiro");

const contentOf = (result) => result.conversationState.currentMessage.userInputMessage.content;

describe("OpenAI and Responses to Kiro translation", () => {
  it("translates OpenAI image, tool call, tool result and tools into Kiro conversationState", () => {
    const out = O2K({
      messages: [
        { role: "system", content: "You are helpful." },
        {
          role: "user",
          content: [
            { type: "text", text: "What's in this image?" },
            { type: "image_url", image_url: { url: "data:image/png;base64,IMGDATA" } },
          ],
        },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"NYC"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "sunny" },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Get weather",
            parameters: {
              type: "object",
              properties: { city: { type: "string" } },
              required: ["city"],
            },
          },
        },
      ],
      temperature: 0.7,
    });

    const [userTurn, assistantTurn] = out.conversationState.history;
    expect(userTurn.userInputMessage.content).toContain("You are helpful.");
    expect(userTurn.userInputMessage.content).toContain("What's in this image?");
    expect(userTurn.userInputMessage.images).toEqual([
      { format: "png", source: { bytes: "IMGDATA" } },
    ]);
    expect(assistantTurn.assistantResponseMessage.toolUses).toEqual([
      { toolUseId: "call_1", name: "get_weather", input: { city: "NYC" } },
    ]);
    const currentCtx =
      out.conversationState.currentMessage.userInputMessage.userInputMessageContext;
    expect(currentCtx.tools[0].toolSpecification).toMatchObject({
      name: "get_weather",
      description: "Get weather",
    });
    expect(currentCtx.toolResults).toEqual([
      { toolUseId: "call_1", status: "success", content: [{ text: "sunny" }] },
    ]);
  });

  it("preserves Responses reasoning.effort on GPT-5.6 Kiro models without legacy prompt tags", () => {
    for (const [effort, model] of [
      ["high", "gpt-5.6-sol"],
      ["medium", "gpt-5.6-terra"],
      ["low", "gpt-5.6-luna"],
    ]) {
      const out = R2K(model, {
        input: "Use the requested effort",
        reasoning: { effort },
      });
      expect(out.additionalModelRequestFields).toEqual({ reasoning: { effort } });
      expect(out.systemPrompt || "").not.toContain("<thinking_mode>");
      expect(out.systemPrompt || "").not.toContain("<max_thinking_length>");
    }
  });

  it("falls back to an empty object input when tool call arguments are malformed JSON", () => {
    const out = O2K({
      tools: [
        {
          type: "function",
          function: {
            name: "f",
            description: "fn",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      messages: [
        { role: "user", content: "go" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            { id: "c1", type: "function", function: { name: "f", arguments: "{not json" } },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: "r" },
      ],
    });
    const assistantTurn = out.conversationState.history.find((h) => h.assistantResponseMessage);
    expect(assistantTurn.assistantResponseMessage.toolUses).toEqual([
      { toolUseId: "c1", name: "f", input: {} },
    ]);
    expect(
      out.conversationState.currentMessage.userInputMessage.userInputMessageContext.toolResults,
    ).toEqual([{ toolUseId: "c1", status: "success", content: [{ text: "r" }] }]);
  });

  it("respects max_completion_tokens over max_tokens and defaults to 32000", () => {
    void fc.assert(
      fc.property(
        fc.integer({ min: 16, max: 16000 }),
        fc.integer({ min: 16, max: 16000 }),
        (maxTokens, maxCompletionTokens) => {
          expect(
            O2K({ max_tokens: maxTokens, messages: [{ role: "user", content: "hi" }] })
              .inferenceConfig?.maxTokens,
          ).toBe(maxTokens);
          expect(
            O2K({
              max_completion_tokens: maxCompletionTokens,
              max_tokens: maxTokens,
              messages: [{ role: "user", content: "hi" }],
            }).inferenceConfig?.maxTokens,
          ).toBe(maxCompletionTokens);
        },
      ),
      { numRuns: 15 },
    );
    expect(O2K({ messages: [{ role: "user", content: "hi" }] }).inferenceConfig?.maxTokens).toBe(
      32000,
    );
  });
});

describe("Claude to Kiro direct translation", () => {
  it("translates a basic Claude user message into Kiro conversationState", () => {
    const basic = C2K({ messages: [{ role: "user", content: "hello" }] });
    expect(contentOf(basic)).toContain("hello");
  });

  it("replays frozen first user turn with system instructions across Kiro session turns", () => {
    const credentials = {
      rawHeaders: { "x-session-id": "hermes-session-123-claude-replay" },
      connectionId: "kiro-account-1",
    };
    const first = C2K(
      { system: "stable instruction", messages: [{ role: "user", content: "first" }] },
      credentials,
    );
    const second = C2K(
      {
        system: "stable instruction",
        messages: [
          { role: "user", content: "first" },
          { role: "assistant", content: "ok" },
          { role: "user", content: "second" },
        ],
      },
      credentials,
    );

    expect(first.conversationState.conversationId).toBe("hermes-session-123-claude-replay");
    expect(second.conversationState.conversationId).toBe("hermes-session-123-claude-replay");
    expect(first.conversationState).not.toHaveProperty("agentContinuationId");
    expect(second.conversationState).not.toHaveProperty("agentTaskType");
    expect(first).not.toHaveProperty("systemPrompt");
    expect(first.conversationState.currentMessage.userInputMessage).not.toHaveProperty(
      "systemInstruction",
    );
    expect(contentOf(first)).toContain("stable instruction");
    expect(second.conversationState.history[0].userInputMessage.content).toBe(contentOf(first));
    expect(second.conversationState.history[0].userInputMessage.modelId).toBe("claude-sonnet-4.5");
    expect(contentOf(second)).toContain("Current time");
    expect(contentOf(second)).toContain("second");
  });

  it("drops tool_results when no tools are declared on Claude to Kiro", () => {
    const noTools = C2K({
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "f", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "result" }] },
      ],
    });
    expect(
      noTools.conversationState.currentMessage.userInputMessage.userInputMessageContext
        ?.toolResults,
    ).toBeFalsy();
    expect(
      noTools.conversationState.history.every(
        (h) => !h.userInputMessage?.userInputMessageContext?.toolResults,
      ),
    ).toBe(true);
  });

  it("salvages orphaned tool_result text into user content when no matching tool_use exists", () => {
    const orphan = C2K({
      tools: [{ name: "f", description: "fn", input_schema: { type: "object", properties: {} } }],
      messages: [
        { role: "user", content: "go" },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "ghost", content: "salvage me" }],
        },
      ],
    });
    const cur = orphan.conversationState.currentMessage.userInputMessage;
    expect(cur.content).toContain("salvage me");
    expect(cur.userInputMessageContext?.toolResults?.length ?? 0).toBe(0);
  });

  it("forwards tool-result images to Kiro as user images", () => {
    const out = C2K({
      tools: [
        {
          name: "mcp__browser__computer",
          description: "browser",
          input_schema: { type: "object", properties: {} },
        },
      ],
      messages: [
        { role: "user", content: "take a screenshot" },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "mcp__browser__computer",
              input: { action: "screenshot" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content: [
                { type: "text", text: "Successfully captured screenshot (1x1, png)" },
                { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
              ],
            },
          ],
        },
      ],
    });
    const json = JSON.stringify(out.conversationState);
    expect(json).toContain(PNG);
    expect(json).toContain("Successfully captured screenshot");
  });

  it("injects legacy thinking tags for thinking-suffixed Kiro Claude models", () => {
    const thinkingModel = C2K(
      { messages: [{ role: "user", content: "hi" }] },
      null,
      "claude-sonnet-4.5-thinking",
    );
    expect(contentOf(thinkingModel)).toContain("<thinking_mode>enabled</thinking_mode>");
    expect(thinkingModel).not.toHaveProperty("agentMode");
  });

  it("maps Claude output_config.effort to thinking budget tags when model lacks native effort", () => {
    const noEffortSupport = C2K({
      output_config: { effort: "high" },
      messages: [{ role: "user", content: "think with adaptive effort" }],
    });
    expect(noEffortSupport.additionalModelRequestFields).toBeUndefined();
    expect(noEffortSupport.thinking).toBeUndefined();
    expect(contentOf(noEffortSupport)).toContain(
      "<max_thinking_length>24576</max_thinking_length>",
    );
  });

  it("strips thinking-agentic suffix to base modelId and includes chunked write protocol", () => {
    const agenticSuffix = C2K(
      { messages: [{ role: "user", content: "hello" }] },
      null,
      "claude-sonnet-4.5-thinking-agentic(high)",
    );
    expect(agenticSuffix.conversationState.currentMessage.userInputMessage.modelId).toBe(
      "claude-sonnet-4.5",
    );
    expect(agenticSuffix.additionalModelRequestFields).toBeUndefined();
    expect(contentOf(agenticSuffix)).toContain("CHUNKED WRITE PROTOCOL");
  });

  it("forwards adaptive thinking and effort in additionalModelRequestFields for Claude Sonnet 5", () => {
    const sonnet5 = C2K(
      {
        output_config: { effort: "high" },
        messages: [{ role: "user", content: "think with adaptive effort" }],
      },
      null,
      "claude-sonnet-5",
    );
    expect(sonnet5.additionalModelRequestFields).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    });
    expect(sonnet5.thinking).toBeUndefined();
    expect(contentOf(sonnet5)).toContain("<max_thinking_length>24576</max_thinking_length>");
  });

  it("maps explicit GPT-5.6 effort to additionalModelRequestFields without legacy tags", () => {
    const gpt56Low = C2K(
      {
        output_config: { effort: "low" },
        reasoning_effort: "high",
        messages: [{ role: "user", content: "honor the client effort" }],
      },
      null,
      "gpt-5.6-sol",
    );
    expect(gpt56Low.additionalModelRequestFields).toEqual({ reasoning: { effort: "low" } });
    expect(contentOf(gpt56Low)).not.toContain("<thinking_mode>");
    expect(contentOf(gpt56Low)).not.toContain("<max_thinking_length>");
  });

  it("falls back to legacy thinking tags for unsupported GPT-5.6 effort levels", () => {
    for (const effort of ["auto", "minimal", "ultra"]) {
      const out = C2K(
        { output_config: { effort }, messages: [{ role: "user", content: "Use legacy thinking" }] },
        null,
        "gpt-5.6-sol",
      );
      expect(out.additionalModelRequestFields).toBeUndefined();
      expect(contentOf(out)).toContain("<thinking_mode>enabled</thinking_mode>");
      expect(contentOf(out)).toContain("<max_thinking_length>");
    }
  });

  it("omits thinking fields and tags for disabled GPT-5.6 effort levels", () => {
    for (const effort of ["none", "off", "disabled"]) {
      const out = C2K(
        { output_config: { effort }, messages: [{ role: "user", content: "Do not reason" }] },
        null,
        "gpt-5.6-sol",
      );
      expect(out.additionalModelRequestFields).toBeUndefined();
      expect(contentOf(out)).not.toContain("<thinking_mode>");
      expect(contentOf(out)).not.toContain("<max_thinking_length>");
    }
  });
});

describe("Kiro tool name normalization and response round-trip", () => {
  it("keeps legal names untouched, deduplicates colliding illegal names, and restores them on Kiro responses", () => {
    const legalOut = O2K(
      {
        tools: [
          {
            type: "function",
            function: { name: "mcp__gitea__search_repos", description: "Search Gitea" },
          },
          { type: "function", function: { name: "bash_exec", description: "Run bash" } },
        ],
        messages: [{ role: "user", content: "hello" }],
      },
      "claude-sonnet-4.6",
    );
    expect(legalOut._toolNameMap).toBeUndefined();
    expect(JSON.stringify(legalOut.conversationState)).toContain("mcp__gitea__search_repos");

    const collidingTools = [
      { name: "my.tool/search", description: "tool 1" },
      { name: "my_tool_search", description: "tool 2" },
    ];
    const openaiOut = O2K(
      {
        tools: collidingTools.map((t) => ({ type: "function", function: t })),
        messages: [{ role: "user", content: "hello" }],
      },
      "claude-sonnet-4.6",
    );
    const claudeOut = C2K(
      { tools: collidingTools, messages: [{ role: "user", content: "hello" }] },
      null,
      "claude-sonnet-4.6",
    );

    expect(openaiOut._toolNameMap).toBeInstanceOf(Map);
    expect(openaiOut._toolNameMap.get("my_tool_search")).toBe("my.tool/search");
    expect(claudeOut._toolNameMap).toBeInstanceOf(Map);
    expect(claudeOut._toolNameMap.get("my_tool_search")).toBe("my.tool/search");
    expect(JSON.stringify(claudeOut.conversationState)).not.toContain("my.tool/search");

    const openaiState = { ...initState(FORMATS.OPENAI), toolNameMap: openaiOut._toolNameMap };
    const [restoredEvent] = translateResponse(
      FORMATS.KIRO,
      FORMATS.OPENAI,
      { toolUseEvent: { toolUseId: "call_123", name: "my_tool_search", input: { q: "test" } } },
      openaiState,
    );
    expect(restoredEvent.choices[0].delta.tool_calls[0].function.name).toBe("my.tool/search");

    const openaiChunk = {
      id: "c1",
      object: "chat.completion.chunk",
      created: 1,
      model: "claude-sonnet-4.5",
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "my_tool_search", arguments: "{}" },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    };
    const [restoredChunk] = translateResponse(
      FORMATS.KIRO,
      FORMATS.OPENAI,
      openaiChunk,
      openaiState,
    );
    expect(restoredChunk.choices[0].delta.tool_calls[0].function.name).toBe("my.tool/search");
    const [passthroughChunk] = translateResponse(
      FORMATS.KIRO,
      FORMATS.OPENAI,
      openaiChunk,
      initState(FORMATS.OPENAI),
    );
    expect(passthroughChunk).toBe(openaiChunk);

    const claudeState = { ...initState(FORMATS.CLAUDE), toolNameMap: claudeOut._toolNameMap };
    const claudeEvents = translateResponse(FORMATS.KIRO, FORMATS.CLAUDE, openaiChunk, claudeState);
    const start = claudeEvents.find(
      (e) => e.type === "content_block_start" && e.content_block?.type === "tool_use",
    );
    expect(start.content_block.name).toBe("my.tool/search");

    const unknownChunk = {
      ...openaiChunk,
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_2",
                type: "function",
                function: { name: "other_tool", arguments: "" },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    };
    const unknownEvents = translateResponse(FORMATS.KIRO, FORMATS.CLAUDE, unknownChunk, {
      ...initState(FORMATS.CLAUDE),
      toolNameMap: claudeOut._toolNameMap,
    });
    const unknownStart = unknownEvents.find(
      (e) => e.type === "content_block_start" && e.content_block?.type === "tool_use",
    );
    expect(unknownStart.content_block.name).toBe("other_tool");

    const nonStream = kiroToClaudeNonStreaming({
      choices: [
        {
          message: {
            tool_calls: [{ id: "call_123", function: { name: "my_tool_search", arguments: "{}" } }],
          },
        },
      ],
      toolNameMap: claudeOut._toolNameMap,
    });
    expect(nonStream.content[0].name).toBe("my.tool/search");
  });

  it("translates Kiro streaming text, reasoning, tool calls and finish events to Claude SSE", () => {
    const textState = {};
    const firstEvents = translateResponse(
      FORMATS.KIRO,
      FORMATS.CLAUDE,
      {
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        model: "claude-sonnet-4.5",
        choices: [{ index: 0, delta: { role: "assistant", content: "Hi" }, finish_reason: null }],
      },
      textState,
    );
    expect(firstEvents.map((e) => e.type)).toEqual(
      expect.arrayContaining(["message_start", "content_block_start", "content_block_delta"]),
    );
    expect(firstEvents.find((e) => e.type === "content_block_delta").delta).toEqual({
      type: "text_delta",
      text: "Hi",
    });

    const endEvents = translateResponse(
      FORMATS.KIRO,
      FORMATS.CLAUDE,
      {
        id: "chatcmpl-1",
        object: "chat.completion.chunk",
        model: "claude-sonnet-4.5",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 3 },
      },
      textState,
    );
    const md = endEvents.find((e) => e.type === "message_delta");
    expect(md.delta.stop_reason).toBe("end_turn");
    expect(md.usage).toEqual({ input_tokens: 5, output_tokens: 3 });
    expect(endEvents.some((e) => e.type === "message_stop")).toBe(true);

    const reasoningEvents = translateResponse(
      FORMATS.KIRO,
      FORMATS.CLAUDE,
      {
        id: "chatcmpl-2",
        object: "chat.completion.chunk",
        model: "m",
        choices: [{ index: 0, delta: { reasoning_content: "pondering" }, finish_reason: null }],
      },
      {},
    );
    expect(reasoningEvents.find((e) => e.type === "content_block_start").content_block.type).toBe(
      "thinking",
    );
    expect(reasoningEvents.find((e) => e.type === "content_block_delta").delta).toEqual({
      type: "thinking_delta",
      thinking: "pondering",
    });

    const toolState = {};
    translateResponse(
      FORMATS.KIRO,
      FORMATS.CLAUDE,
      {
        id: "c",
        object: "chat.completion.chunk",
        model: "m",
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "tu1",
                  type: "function",
                  function: { name: "search", arguments: "" },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      toolState,
    );
    translateResponse(
      FORMATS.KIRO,
      FORMATS.CLAUDE,
      {
        id: "c",
        object: "chat.completion.chunk",
        model: "m",
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: '{"q":"x"}' } }] },
            finish_reason: null,
          },
        ],
      },
      toolState,
    );
    const toolDone = translateResponse(
      FORMATS.KIRO,
      FORMATS.CLAUDE,
      {
        id: "c",
        object: "chat.completion.chunk",
        model: "m",
        choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      },
      toolState,
    );
    const jsonDelta = toolDone.find(
      (e) => e.type === "content_block_delta" && e.delta.type === "input_json_delta",
    );
    expect(jsonDelta.index).toBeDefined();
    expect(jsonDelta.delta.partial_json).toBe('{"q":"x"}');
    expect(toolDone.find((e) => e.type === "message_delta").delta.stop_reason).toBe("tool_use");
  });
});
