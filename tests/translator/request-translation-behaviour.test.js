import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { PROVIDERS } from "../../open-sse/providers/index.js";
import { shouldDefaultClaudeToolType } from "../../open-sse/translator/concerns/toolCall.js";
import { selectAnthropicBeta } from "../../open-sse/providers/shared.js";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function fullOpenAIBody() {
  return {
    messages: [
      { role: "system", content: "You are helpful." },
      {
        role: "user",
        content: [
          { type: "text", text: "What's in this image?" },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,IMGDATA", detail: "high" },
          },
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
  };
}

function claudeScreenshotTurn() {
  return {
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
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: PNG },
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("request translation contracts", () => {
  it("translates OpenAI system, image, tool call, tool result and tools to Claude", () => {
    const out = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "claude-opus-4-6",
      fullOpenAIBody(),
      true,
      { apiKey: "sk-x" },
      "claude",
    );

    expect(out.model).toBe("claude-opus-4-6");
    expect(out.temperature).toBe(0.7);
    expect(out.system.some((b) => b.text?.includes("You are helpful."))).toBe(true);
    expect(out.tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "get_weather",
          description: "Get weather",
          input_schema: expect.objectContaining({ type: "object", required: ["city"] }),
        }),
      ]),
    );
    const userMsg = out.messages.find((m) => m.role === "user");
    expect(userMsg.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "text", text: "What's in this image?" }),
        expect.objectContaining({
          type: "image",
          source: { type: "base64", media_type: "image/png", data: "IMGDATA" },
        }),
      ]),
    );
    const assistantMsg = out.messages.find((m) => m.role === "assistant");
    expect(assistantMsg.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_use",
          id: "call_1",
          name: "get_weather",
          input: { city: "NYC" },
        }),
      ]),
    );
    const toolResultMsg = out.messages.at(-1);
    expect(toolResultMsg.role).toBe("user");
    expect(toolResultMsg.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call_1",
          content: "sunny",
        }),
      ]),
    );
  });

  it("maps OpenAI reasoning_effort to adaptive thinking and output_config on Claude 4.6+", () => {
    const out = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "claude-opus-4-6",
      { messages: [{ role: "user", content: "hi" }], reasoning_effort: "high" },
      true,
      { apiKey: "sk-x" },
      "anthropic",
    );

    expect(out.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(out.output_config).toEqual({ effort: "high" });
  });

  it("translates OpenAI system, image, tool call, tool result and tools to Gemini", () => {
    const out = translateRequest(
      FORMATS.OPENAI,
      FORMATS.GEMINI,
      "gemini-3-pro",
      fullOpenAIBody(),
      true,
      { apiKey: "k" },
      "gemini",
    );

    expect(out.systemInstruction.parts[0].text).toBe("You are helpful.");
    expect(out.generationConfig.temperature).toBe(0.7);
    expect(out.tools[0].functionDeclarations[0]).toMatchObject({
      name: "get_weather",
      description: "Get weather",
    });
    expect(out.contents[0].parts).toEqual(
      expect.arrayContaining([
        { text: "What's in this image?" },
        { inlineData: { mime_type: "image/png", data: "IMGDATA" } },
      ]),
    );
    expect(out.contents[1].parts[0].functionCall).toMatchObject({
      name: "get_weather",
      args: { city: "NYC" },
    });
    expect(out.contents[2].parts[0].functionResponse).toMatchObject({
      name: "get_weather",
    });
  });

  it("sets validated toolConfig, safetySettings and high-thinking output floor on Gemini CLI", () => {
    const out = translateRequest(
      FORMATS.OPENAI,
      FORMATS.GEMINI_CLI,
      "gemini-3.1-pro-preview",
      {
        messages: [{ role: "user", content: "Call add with 7 and 35." }],
        tools: [
          {
            type: "function",
            function: {
              name: "add",
              description: "Add two numbers",
              parameters: {
                type: "object",
                properties: { a: { type: "number" }, b: { type: "number" } },
                required: ["a", "b"],
              },
            },
          },
        ],
        reasoning_effort: "high",
        max_tokens: 128,
      },
      true,
      { accessToken: "t", projectId: "p" },
      "gemini-cli",
    );

    expect(out.request.toolConfig).toEqual({ functionCallingConfig: { mode: "VALIDATED" } });
    expect(out.request.safetySettings).toBeDefined();
    expect(out.request.generationConfig.thinkingConfig).toEqual({
      thinkingLevel: "high",
      includeThoughts: true,
    });
    expect(out.request.generationConfig.maxOutputTokens).toBe(65535);
  });

  it("keeps OpenAI passthrough messages normalized", () => {
    const out = translateRequest(
      FORMATS.OPENAI,
      FORMATS.OPENAI,
      "gpt-4o",
      { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
      true,
    );
    expect(out.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("preserves system text, distinct parallel tool call ids and valid JSON args across Claude and OpenAI", async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0),
        fc.uniqueArray(
          fc.record({
            id: fc.stringMatching(/^call_[a-z0-9]{1,8}$/),
            name: fc.stringMatching(/^[a-z][a-z0-9_]{0,12}$/),
            value: fc.string({ minLength: 1, maxLength: 20 }),
            result: fc.string({ minLength: 1, maxLength: 20 }),
          }),
          { minLength: 1, maxLength: 4, selector: (x) => x.id },
        ),
        (sysText, calls) => {
          const out = translateRequest(
            FORMATS.CLAUDE,
            FORMATS.OPENAI,
            "m",
            {
              system: sysText,
              max_tokens: 100,
              messages: [
                { role: "user", content: "question" },
                {
                  role: "assistant",
                  content: calls.map((c) => ({
                    type: "tool_use",
                    id: c.id,
                    name: c.name,
                    input: { q: c.value },
                  })),
                },
                {
                  role: "user",
                  content: calls.map((c) => ({
                    type: "tool_result",
                    tool_use_id: c.id,
                    content: c.result,
                  })),
                },
              ],
            },
            true,
            null,
            null,
          );

          expect(out.messages.some((m) => m.role === "system" && m.content === sysText)).toBe(true);
          const asst = out.messages.find((m) => m.tool_calls);
          expect(asst.tool_calls).toHaveLength(calls.length);
          expect(new Set(asst.tool_calls.map((tc) => tc.id)).size).toBe(calls.length);
          const toolMsgs = out.messages.filter((m) => m.role === "tool");
          expect(toolMsgs).toHaveLength(calls.length);
          for (let i = 0; i < calls.length; i++) {
            expect(asst.tool_calls[i].id).toBe(calls[i].id);
            expect(JSON.parse(asst.tool_calls[i].function.arguments)).toEqual({
              q: calls[i].value,
            });
            expect(toolMsgs[i].tool_call_id).toBe(calls[i].id);
            expect(toolMsgs[i].content).toContain(calls[i].result);
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  it("keeps tool names when translating OpenAI tools to Claude", () => {
    const out = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "m",
      {
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: {
              name: "my_tool",
              description: "d",
              parameters: { type: "object", properties: {} },
            },
          },
        ],
      },
      true,
      null,
      "anthropic-compatible-x",
    );
    expect(out.tools.some((t) => t.name === "my_tool")).toBe(true);
  });

  it("adds Claude tool type custom only for providers that require it", () => {
    const tools = [
      { name: "get_weather", description: "weather", input_schema: { type: "object" } },
    ];
    expect(shouldDefaultClaudeToolType("minimax", FORMATS.CLAUDE, tools, PROVIDERS)).toBe(true);
    expect(shouldDefaultClaudeToolType("minimax-cn", FORMATS.CLAUDE, tools, PROVIDERS)).toBe(true);
    expect(shouldDefaultClaudeToolType("deepseek", FORMATS.CLAUDE, tools, PROVIDERS)).toBe(false);
    expect(shouldDefaultClaudeToolType("claude", FORMATS.CLAUDE, tools, PROVIDERS)).toBe(false);
    expect(shouldDefaultClaudeToolType("minimax", FORMATS.OPENAI, tools, PROVIDERS)).toBe(false);
    expect(shouldDefaultClaudeToolType("minimax", FORMATS.CLAUDE, undefined, PROVIDERS)).toBe(
      false,
    );
    expect(shouldDefaultClaudeToolType("minimax", FORMATS.CLAUDE, null, PROVIDERS)).toBe(false);
  });
});

describe("Claude and OpenAI bridge preservation", () => {
  it("forwards tool_result images as follow-up user image_url messages without leaking base64 into tool content", () => {
    const out = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-x",
      claudeScreenshotTurn(),
      true,
      null,
      "openai",
    );
    const toolMsg = out.messages.find((m) => m.role === "tool");
    expect(toolMsg.tool_call_id).toBe("toolu_1");
    expect(toolMsg.content).toBe("Successfully captured screenshot (1x1, png)");
    expect(toolMsg.content).not.toContain(PNG);
    const follow = out.messages[out.messages.indexOf(toolMsg) + 1];
    expect(follow.role).toBe("user");
    expect(follow.content.find((p) => p.type === "image_url").image_url.url).toBe(
      `data:image/png;base64,${PNG}`,
    );
    expect(follow.content.find((p) => p.type === "text").text).toContain("toolu_1");

    const imageOnly = claudeScreenshotTurn();
    imageOnly.messages[2].content[0].content = [
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
    ];
    const outImageOnly = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-x",
      imageOnly,
      true,
      null,
      "openai",
    );
    expect(outImageOnly.messages.find((m) => m.role === "tool").content).toBe("(attached below)");
    expect(
      outImageOnly.messages.some(
        (m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"),
      ),
    ).toBe(true);

    const textOnly = claudeScreenshotTurn();
    textOnly.messages[2].content[0].content = "plain result";
    const outTextOnly = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-x",
      textOnly,
      true,
      null,
      "openai",
    );
    const plainTool = outTextOnly.messages.find((m) => m.role === "tool");
    expect(plainTool.content).toBe("plain result");
    expect(outTextOnly.messages.at(-1)).toBe(plainTool);
  });

  it("hoists tool_result images into the same user turn for non-Anthropic Claude-format upstreams", () => {
    const out = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "deepseek-v4-pro",
      claudeScreenshotTurn(),
      true,
      null,
      "deepseek",
    );
    const user = out.messages[2];
    expect(user.content[0].type).toBe("tool_result");
    expect(user.content[0].content.every((c) => c.type !== "image")).toBe(true);
    expect(user.content.some((c) => c.type === "image" && c.source?.data === PNG)).toBe(true);
    expect(user.content.find((c) => c.type === "text" && /toolu_1/.test(c.text))).toBeTruthy();
  });

  it("keeps all text parts from a Claude system array when translating to OpenAI", () => {
    const sysOut = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "m",
      {
        system: [
          { type: "text", text: "You are Claude Code.", cache_control: { type: "ephemeral" } },
          { type: "text", text: "Follow repo conventions." },
        ],
        messages: [{ role: "user", content: "hi" }],
      },
      true,
      null,
      null,
    );
    const sys = sysOut.messages.find((m) => m.role === "system");
    expect(sys.content).toContain("Claude Code");
    expect(sys.content).toContain("repo conventions");
  });

  it("preserves assistant thinking blocks on Claude passthrough", () => {
    const thinkOut = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "m",
      {
        messages: [
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "step-by-step plan", signature: "abc123" },
              { type: "text", text: "done" },
            ],
          },
          { role: "user", content: "next" },
        ],
      },
      true,
      null,
      null,
    );
    const asst = thinkOut.messages.find((m) => m.role === "assistant");
    expect(asst.content[0]).toEqual({
      type: "thinking",
      thinking: "step-by-step plan",
      signature: "abc123",
    });
  });

  it("keeps tool_call_id matched to tool_calls[0].id and retains tool-only assistant turns on OpenAI passthrough", () => {
    const idOut = translateRequest(
      FORMATS.OPENAI,
      FORMATS.OPENAI,
      "m",
      {
        messages: [
          { role: "user", content: "do it" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call/with:bad*chars",
                type: "function",
                function: { name: "f", arguments: "{}" },
              },
            ],
          },
          { role: "tool", tool_call_id: "call/with:bad*chars", content: "ok" },
        ],
      },
      true,
      null,
      null,
    );
    const asst = idOut.messages.find((m) => m.role === "assistant" && m.tool_calls);
    const tool = idOut.messages.find((m) => m.role === "tool");
    expect(asst.tool_calls).toHaveLength(1);
    expect(tool.tool_call_id).toBe(asst.tool_calls[0].id);
  });

  it("drops redact-thinking beta only when thinking display is summarized", () => {
    expect(selectAnthropicBeta("claude-sonnet-5")).toContain("redact-thinking-2026-02-12");
    expect(
      selectAnthropicBeta("claude-sonnet-5", {
        thinking: { type: "adaptive", display: "omitted" },
      }),
    ).toContain("redact-thinking-2026-02-12");
    const summarized = selectAnthropicBeta("claude-sonnet-5", {
      thinking: { type: "adaptive", display: "summarized" },
    });
    expect(summarized).not.toContain("redact-thinking-2026-02-12");
    expect(summarized).toContain("interleaved-thinking-2025-05-14");
    expect(summarized).toContain("effort-2025-11-24");
  });

  it("maps OpenAI assistant reasoning_content to a leading Claude thinking block", () => {
    const reasoningOut = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "m",
      {
        messages: [
          { role: "user", content: "q" },
          { role: "assistant", content: "a", reasoning_content: "my hidden reasoning" },
          { role: "user", content: "next" },
        ],
      },
      true,
      null,
      "anthropic-compatible-x",
    );
    const assistant = reasoningOut.messages.find((m) => m.role === "assistant");
    expect(assistant.content[0]).toEqual(
      expect.objectContaining({ type: "thinking", thinking: "my hidden reasoning" }),
    );
  });

  it("preserves remote http image_url in an image-only user turn on OpenAI to Claude", () => {
    const imgOut = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "m",
      {
        messages: [
          { role: "system", content: "Describe the image." },
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "https://x.com/pic.png" } }],
          },
        ],
      },
      true,
      null,
      "anthropic-compatible-x",
    );
    expect(imgOut.messages).toHaveLength(1);
    expect(imgOut.messages[0]).toEqual({
      role: "user",
      content: [{ type: "image", source: { type: "url", url: "https://x.com/pic.png" } }],
    });
  });

  it("prepends a thinking placeholder before tool_use on DeepSeek Claude thinking requests", () => {
    const dsOut = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "deepseek-v4-pro",
      {
        model: "deepseek-v4-pro",
        thinking: { type: "enabled" },
        messages: [
          { role: "user", content: [{ type: "text", text: "q" }] },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "x" } }],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }],
          },
          { role: "user", content: [{ type: "text", text: "continue" }] },
        ],
      },
      true,
      null,
      "deepseek",
    );
    const dsAsst = dsOut.messages.find((m) => m.role === "assistant");
    expect(dsAsst.content[0]).toEqual({ type: "thinking", thinking: "." });
    expect(dsAsst.content[1]).toEqual(expect.objectContaining({ type: "tool_use", id: "toolu_1" }));
    expect(dsAsst.content[0].signature).toBeUndefined();
  });

  it("reconciles Claude max_tokens against thinking.budget_tokens and per-model output ceilings", async () => {
    const ceilings = [
      { model: "claude-opus-4-20250514", ceiling: 64000 },
      { model: "claude-fable-5", ceiling: 128000 },
    ];
    await fc.assert(
      fc.property(
        fc.integer({ min: 1024, max: 140000 }),
        fc.integer({ min: 1024, max: 140000 }),
        (maxTokens, budgetTokens) => {
          for (const { model, ceiling } of ceilings) {
            const out = translateRequest(
              FORMATS.CLAUDE,
              FORMATS.CLAUDE,
              model,
              {
                model,
                max_tokens: maxTokens,
                thinking: { type: "enabled", budget_tokens: budgetTokens },
                messages: [{ role: "user", content: "q" }],
              },
              true,
              null,
              "anthropic",
            );

            expect(out.max_tokens).toBeLessThanOrEqual(ceiling);
            expect(out.thinking.budget_tokens).toBeLessThan(out.max_tokens);
            expect(out.thinking.budget_tokens).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 20 },
    );

    const adaptive = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "claude-opus-4.7",
      {
        model: "claude-opus-4.7",
        max_tokens: 64000,
        thinking: { type: "adaptive" },
        messages: [{ role: "user", content: "q" }],
      },
      true,
      null,
      "anthropic",
    );
    expect(adaptive.max_tokens).toBe(64000);
    expect(adaptive.thinking).toEqual({ type: "adaptive" });

    const capped64k = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "claude-opus-4-20250514",
      {
        model: "claude-opus-4-20250514",
        max_tokens: 120000,
        messages: [{ role: "user", content: "q" }],
      },
      true,
      null,
      "anthropic",
    );
    expect(capped64k.max_tokens).toBe(64000);

    const lifted128k = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "claude-fable-5",
      { model: "claude-fable-5", max_tokens: 100000, messages: [{ role: "user", content: "q" }] },
      true,
      null,
      "anthropic",
    );
    expect(lifted128k.max_tokens).toBe(100000);
  });
});

describe("OpenAI Responses and CommandCode request translation", () => {
  it("coerces Responses function_call object arguments to a JSON string", () => {
    const fnOut = translateRequest(
      FORMATS.OPENAI_RESPONSES,
      FORMATS.OPENAI,
      "m",
      { input: [{ type: "function_call", call_id: "c1", name: "f", arguments: { a: 1 } }] },
      true,
      null,
      null,
    );
    const asst = fnOut.messages.find((m) => m.tool_calls);
    expect(asst.tool_calls[0].function.arguments).toBe('{"a":1}');
  });

  it("maps OpenAI developer messages to Responses instructions", () => {
    const devOut = translateRequest(
      FORMATS.OPENAI,
      FORMATS.OPENAI_RESPONSES,
      "m",
      {
        messages: [
          { role: "developer", content: "Follow the project rules." },
          { role: "user", content: "Hello" },
        ],
      },
      true,
      null,
      null,
    );
    expect(devOut.instructions).toBe("Follow the project rules.");
    expect(devOut.input).toEqual([
      { type: "message", role: "user", content: [{ type: "input_text", text: "Hello" }] },
    ]);
  });

  it("attaches Responses reasoning items as assistant reasoning_content and omits it when absent", () => {
    const withReasoning = translateRequest(
      FORMATS.OPENAI_RESPONSES,
      FORMATS.OPENAI,
      "deepseek-reasoner",
      {
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "17 + 26?" }] },
          {
            type: "reasoning",
            id: "rs_1",
            content: [{ type: "reasoning_text", text: "17 + 26 = 43" }],
          },
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "43" }] },
          { type: "message", role: "user", content: [{ type: "input_text", text: "double it" }] },
        ],
      },
      false,
      null,
      null,
    );
    expect(withReasoning.messages.find((m) => m.role === "assistant").reasoning_content).toContain(
      "43",
    );
    expect(withReasoning.messages).toHaveLength(3);

    const withoutReasoning = translateRequest(
      FORMATS.OPENAI_RESPONSES,
      FORMATS.OPENAI,
      "deepseek-reasoner",
      {
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "17 + 26?" }] },
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "43" }] },
          { type: "message", role: "user", content: [{ type: "input_text", text: "double it" }] },
        ],
      },
      false,
      null,
      null,
    );
    expect(
      withoutReasoning.messages.find((m) => m.role === "assistant").reasoning_content,
    ).toBeUndefined();
  });

  it("clamps OpenAI-to-Responses tool call ids to at most 64 characters", async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^call_[a-z0-9]{60,120}$/), (longId) => {
        const out = translateRequest(
          FORMATS.OPENAI,
          FORMATS.OPENAI_RESPONSES,
          "m",
          {
            messages: [
              {
                role: "assistant",
                content: null,
                tool_calls: [
                  { id: longId, type: "function", function: { name: "f", arguments: "{}" } },
                ],
              },
              { role: "tool", tool_call_id: longId, content: "ok" },
            ],
          },
          true,
          null,
          null,
        );
        const fcItem = out.input.find((i) => i.type === "function_call");
        expect(fcItem.call_id.length).toBeLessThanOrEqual(64);
      }),
      { numRuns: 20 },
    );
  });

  it("forwards Claude output_config.effort to CommandCode params.reasoning_effort", () => {
    for (const eff of ["low", "medium", "high", "max"]) {
      const out = translateRequest(
        FORMATS.CLAUDE,
        FORMATS.COMMANDCODE,
        "deepseek/deepseek-v4.1-flash",
        { output_config: { effort: eff }, messages: [{ role: "user", content: "hi" }] },
        true,
        null,
        "commandcode",
      );
      expect(out.params.reasoning_effort).toBe(eff);
    }
  });

  it("maps Claude adaptive thinking to high reasoning_effort on CommandCode", () => {
    const adaptive = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.COMMANDCODE,
      "deepseek/deepseek-v4.1-flash",
      { thinking: { type: "adaptive" }, messages: [{ role: "user", content: "hi" }] },
      true,
      null,
      "commandcode",
    );
    expect(adaptive.params.reasoning_effort).toBe("high");
  });

  it("preserves malformed OpenAI tool arguments as raw input on CommandCode", () => {
    const badArgs = translateRequest(
      FORMATS.OPENAI,
      FORMATS.COMMANDCODE,
      "m",
      {
        messages: [
          { role: "user", content: "go" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "f", arguments: "{bad" } },
            ],
          },
          { role: "tool", tool_call_id: "c1", content: "r" },
        ],
      },
      true,
      null,
      "commandcode",
    );
    const asst = badArgs.params.messages.find((m) => m.role === "assistant");
    const call = asst.content.find((b) => b.type === "tool-call");
    expect(call).toEqual({
      type: "tool-call",
      toolCallId: "c1",
      toolName: "f",
      input: { raw: "{bad" },
    });
  });

  it("preserves OpenAI and Claude images as native CommandCode image blocks", () => {
    const openaiImg = translateRequest(
      FORMATS.OPENAI,
      FORMATS.COMMANDCODE,
      "m",
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "look" },
              { type: "image_url", image_url: { url: "data:image/png;base64,BBBB" } },
            ],
          },
        ],
      },
      true,
      null,
      "commandcode",
    );
    expect(openaiImg.params.messages[0].content).toEqual([
      { type: "text", text: "look" },
      {
        type: "image",
        image: "data:image/png;base64,BBBB",
        mimeType: "image/png",
        mediaType: "image/png",
      },
    ]);

    const imgOut = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.COMMANDCODE,
      "muse-spark",
      claudeScreenshotTurn(),
      true,
      null,
      "commandcode",
    );
    const followUser = imgOut.params.messages.at(-1);
    expect(followUser.role).toBe("user");
    expect(followUser.content).toEqual(
      expect.arrayContaining([
        {
          type: "image",
          image: `data:image/png;base64,${PNG}`,
          mimeType: "image/png",
          mediaType: "image/png",
        },
      ]),
    );
  });
});
