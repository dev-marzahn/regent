import { describe, expect, it } from "vite-plus/test";
import { translateResponse, initState } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

function collectStream(targetFormat, sourceFormat, events) {
  const state = initState(sourceFormat);
  const chunks = [];
  for (const ev of events) {
    const out = translateResponse(targetFormat, sourceFormat, ev, state);
    if (Array.isArray(out)) chunks.push(...out);
    else if (out) chunks.push(out);
  }
  return chunks;
}

describe("response stream translation to OpenAI", () => {
  it("translates Claude thinking, text, tool_use, finish_reason and summed prompt usage", () => {
    const chunks = collectStream(FORMATS.CLAUDE, FORMATS.OPENAI, [
      { type: "message_start", message: { id: "msg_1", model: "claude-opus-4-6" } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "let me think" },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello" } },
      { type: "content_block_stop", index: 1 },
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "tu_1", name: "get_weather" },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: '{"city":"NYC"}' },
      },
      { type: "content_block_stop", index: 2 },
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 2,
        },
      },
      { type: "message_stop" },
    ]);

    expect(chunks.some((c) => c.choices?.[0]?.delta?.reasoning_content === "let me think")).toBe(
      true,
    );
    expect(chunks.some((c) => c.choices?.[0]?.delta?.content === "Hello")).toBe(true);
    const toolStart = chunks.find((c) => c.choices?.[0]?.delta?.tool_calls?.[0]?.id === "tu_1");
    expect(toolStart.choices[0].delta.tool_calls[0].function.name).toBe("get_weather");
    const toolArgs = chunks.find(
      (c) => c.choices?.[0]?.delta?.tool_calls?.[0]?.function?.arguments === '{"city":"NYC"}',
    );
    expect(toolArgs).toBeDefined();
    const finalChunk = chunks.find((c) => c.usage);
    expect(finalChunk.choices[0].finish_reason).toBe("tool_calls");
    expect(finalChunk.usage.prompt_tokens).toBe(15);
    expect(finalChunk.usage.completion_tokens).toBe(5);
    expect(finalChunk.usage.prompt_tokens_details?.cached_tokens).toBe(3);

    const endTurn = collectStream(FORMATS.CLAUDE, FORMATS.OPENAI, [
      { type: "message_start", message: { id: "msg_2", model: "claude-opus-4-6" } },
      { type: "content_block_start", index: 0, content_block: { type: "text" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { input_tokens: 4, output_tokens: 2 },
      },
      { type: "message_stop" },
    ]);
    expect(endTurn.find((c) => c.choices?.[0]?.finish_reason === "stop")).toBeDefined();
  });

  it.each([
    ["model_context_window_exceeded", "length"],
    ["max_tokens", "length"],
    ["stop_sequence", "stop"],
    ["refusal", "content_filter"],
    ["a reason Regent doesn't know", "stop"],
  ])("tells a chat client how a Claude stream ended: %s", (stopReason, finishReason) => {
    const chunks = collectStream(FORMATS.CLAUDE, FORMATS.OPENAI, [
      { type: "message_start", message: { id: "msg_1", model: "m" } },
      { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 2 } },
      { type: "message_stop" },
    ]);

    expect(chunks.map((c) => c.choices[0].finish_reason).filter(Boolean)).toEqual([finishReason]);
  });

  it("translates Gemini thoughts, text, functionCall, usageMetadata and inlineData images", () => {
    const chunks = collectStream(FORMATS.GEMINI, FORMATS.OPENAI, [
      {
        candidates: [{ content: { parts: [{ text: "thinking part", thought: true }] } }],
        responseId: "resp_1",
        modelVersion: "gemini-3-pro",
      },
      { candidates: [{ content: { parts: [{ text: "Answer" }] } }] },
      {
        candidates: [
          { content: { parts: [{ functionCall: { name: "search", args: { q: "x" } } }] } },
        ],
      },
      {
        candidates: [{ finishReason: "STOP" }],
        usageMetadata: {
          promptTokenCount: 8,
          candidatesTokenCount: 4,
          thoughtsTokenCount: 2,
          totalTokenCount: 14,
          cachedContentTokenCount: 1,
        },
      },
    ]);

    expect(chunks.some((c) => c.choices?.[0]?.delta?.reasoning_content === "thinking part")).toBe(
      true,
    );
    expect(chunks.some((c) => c.choices?.[0]?.delta?.content === "Answer")).toBe(true);
    const callChunk = chunks.find((c) => c.choices?.[0]?.delta?.tool_calls);
    expect(callChunk.choices[0].delta.tool_calls[0].function).toMatchObject({
      name: "search",
      arguments: '{"q":"x"}',
    });
    const usageChunk = chunks.find((c) => c.usage);
    expect(usageChunk.usage.prompt_tokens).toBe(8);
    expect(usageChunk.usage.completion_tokens).toBeGreaterThanOrEqual(4);

    const imgChunks = collectStream(FORMATS.GEMINI, FORMATS.OPENAI, [
      {
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "image/png", data: "BASE64DATA" } }] } },
        ],
        responseId: "resp_2",
        modelVersion: "gemini-3-flash-image",
      },
      { candidates: [{ finishReason: "STOP" }] },
    ]);
    const imgDelta = imgChunks.find((c) => c.choices?.[0]?.delta?.images?.length > 0);
    expect(imgDelta.choices[0].delta.images[0].image_url.url).toBe(
      "data:image/png;base64,BASE64DATA",
    );
  });

  it("translates Kiro text, reasoning, toolUse, usage and stop events", () => {
    const chunks = collectStream(FORMATS.KIRO, FORMATS.OPENAI, [
      { assistantResponseEvent: { content: "Hello" }, _eventType: "assistantResponseEvent" },
      { reasoningContentEvent: { text: "thinking" }, _eventType: "reasoningContentEvent" },
      {
        toolUseEvent: { toolUseId: "tu_1", name: "get_weather", input: { city: "NYC" } },
        _eventType: "toolUseEvent",
      },
      { usageEvent: { inputTokens: 10, outputTokens: 5 }, _eventType: "usageEvent" },
      { _eventType: "messageStopEvent" },
    ]);

    expect(chunks.some((c) => c.choices?.[0]?.delta?.content === "Hello")).toBe(true);
    expect(chunks.some((c) => c.choices?.[0]?.delta?.reasoning_content === "thinking")).toBe(true);
    const toolChunk = chunks.find((c) => c.choices?.[0]?.delta?.tool_calls);
    expect(toolChunk.choices[0].delta.tool_calls[0]).toMatchObject({
      id: "tu_1",
      function: { name: "get_weather", arguments: '{"city":"NYC"}' },
    });
    const finishChunk = chunks.find((c) => c.choices?.[0]?.finish_reason);
    expect(finishChunk.choices[0].finish_reason).toBe("tool_calls");
    const usageChunk = chunks.find((c) => c.usage);
    expect(usageChunk.usage).toMatchObject({ prompt_tokens: 10, completion_tokens: 5 });
  });

  it("translates Ollama content, thinking, tool_calls and done usage", () => {
    const chunks = collectStream(FORMATS.OLLAMA, FORMATS.OPENAI, [
      { model: "qwen3", message: { role: "assistant", content: "Hi", thinking: "reason" } },
      {
        model: "qwen3",
        message: {
          role: "assistant",
          tool_calls: [{ function: { name: "search", arguments: { q: "x" } } }],
        },
      },
      { model: "qwen3", done: true, done_reason: "stop", prompt_eval_count: 8, eval_count: 4 },
    ]);

    expect(chunks.some((c) => c.choices?.[0]?.delta?.content === "Hi")).toBe(true);
    expect(chunks.some((c) => c.choices?.[0]?.delta?.reasoning_content === "reason")).toBe(true);
    expect(
      chunks.some((c) => c.choices?.[0]?.delta?.tool_calls?.[0]?.function?.name === "search"),
    ).toBe(true);
    const doneChunk = chunks.find((c) => c.usage);
    expect(doneChunk.usage).toMatchObject({ prompt_tokens: 8, completion_tokens: 4 });
    expect(doneChunk.choices[0].finish_reason).toBeTruthy();
  });

  it("translates OpenAI Responses text, reasoning summary, tool calls, completed usage and error events", () => {
    const chunks = collectStream(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, [
      { type: "response.output_text.delta", delta: "Hello" },
      { type: "response.reasoning_summary_text.delta", delta: "thinking" },
      {
        type: "response.output_item.added",
        item: { type: "function_call", call_id: "call_1", name: "get_weather" },
      },
      { type: "response.function_call_arguments.delta", delta: '{"city":"NYC"}' },
      { type: "response.output_item.done", item: { type: "function_call" } },
      {
        type: "response.completed",
        response: {
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 3 } },
        },
      },
    ]);

    expect(chunks.some((c) => c.choices?.[0]?.delta?.content === "Hello")).toBe(true);
    expect(chunks.some((c) => c.choices?.[0]?.delta?.reasoning_content === "thinking")).toBe(true);
    expect(chunks.some((c) => c.choices?.[0]?.delta?.tool_calls?.[0]?.id === "call_1")).toBe(true);
    const usageChunk = chunks.find((c) => c.usage);
    expect(usageChunk.usage).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 5,
      prompt_tokens_details: { cached_tokens: 3 },
    });

    const errChunks = collectStream(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, [
      { type: "error", error: { message: "model_not_found" } },
    ]);
    expect(errChunks).toHaveLength(1);
    expect(errChunks[0].choices[0].finish_reason).toBe("stop");
    expect(errChunks[0].choices[0].delta.content).toBe("[Error] model_not_found");
  });

  it("translates CommandCode text, reasoning, tool inputs and finish-step usage", () => {
    const chunks = collectStream(FORMATS.COMMANDCODE, FORMATS.OPENAI, [
      { type: "text-delta", text: "Hello" },
      { type: "reasoning-delta", text: "thinking" },
      { type: "tool-input-start", id: "t1", toolName: "get_weather" },
      { type: "tool-input-delta", id: "t1", delta: '{"city":"NYC"}' },
      {
        type: "finish-step",
        finishReason: "tool-calls",
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      },
      { type: "finish" },
    ]);

    expect(chunks.some((c) => c.choices?.[0]?.delta?.content === "Hello")).toBe(true);
    expect(chunks.some((c) => c.choices?.[0]?.delta?.reasoning_content === "thinking")).toBe(true);
    expect(chunks.some((c) => c.choices?.[0]?.delta?.tool_calls?.[0]?.id === "t1")).toBe(true);
    const finishChunk = chunks.find((c) => c.choices?.[0]?.finish_reason === "tool_calls");
    expect(finishChunk).toBeDefined();
    expect(finishChunk.usage).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
    });
  });

  it("returns same-format OpenAI chunks unchanged", () => {
    const chunk = {
      id: "chatcmpl-x",
      object: "chat.completion.chunk",
      created: 1,
      model: "gpt-4o",
      choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }],
    };
    const out = translateResponse(FORMATS.OPENAI, FORMATS.OPENAI, chunk, initState(FORMATS.OPENAI));
    expect(out).toEqual([chunk]);
  });
});
