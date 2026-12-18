import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { createSSETransformStreamWithLogger } from "../../open-sse/utils/stream.js";

async function runTransform(targetFormat, lines, provider = "test") {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(lines.join("\n")));
      controller.close();
    },
  });

  const output = stream.pipeThrough(
    createSSETransformStreamWithLogger(
      targetFormat,
      FORMATS.OPENAI_RESPONSES,
      provider,
      null,
      null,
      "test-model",
    ),
  );

  const reader = output.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

function parseEvents(text) {
  return text
    .split("\n\n")
    .map((block) => {
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (!event || !data || data === "[DONE]") return null;
      return { event, data: JSON.parse(data) };
    })
    .filter(Boolean);
}

const sse = (data) => [`data: ${JSON.stringify(data)}`, ""];
const claudeSse = (data) => [`event: ${data.type}`, `data: ${JSON.stringify(data)}`, ""];

describe("Responses response.completed token usage", () => {
  it("reports Claude upstream usage across the pivot, including cache read and creation tokens", async () => {
    const events = parseEvents(
      await runTransform(
        FORMATS.CLAUDE,
        [
          ...claudeSse({
            type: "message_start",
            message: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: "claude-sonnet-5",
              content: [],
              usage: {
                input_tokens: 1500,
                cache_read_input_tokens: 12000,
                cache_creation_input_tokens: 300,
                output_tokens: 1,
              },
            },
          }),
          ...claudeSse({
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          }),
          ...claudeSse({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "Hello" },
          }),
          ...claudeSse({ type: "content_block_stop", index: 0 }),
          ...claudeSse({
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 42 },
          }),
          ...claudeSse({ type: "message_stop" }),
        ],
        "claude",
      ),
    );

    const completed = events.filter((e) => e.event === "response.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].data.response.usage).toEqual({
      input_tokens: 13800,
      output_tokens: 42,
      total_tokens: 13842,
      input_tokens_details: { cached_tokens: 12000 },
    });
  });

  it("completes on a pivoted Claude stream whose upstream never reports usage", async () => {
    const events = parseEvents(
      await runTransform(
        FORMATS.CLAUDE,
        [
          ...claudeSse({ type: "message_start", message: { id: "msg_1", model: "claude-x" } }),
          ...claudeSse({
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          }),
          ...claudeSse({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "hi" },
          }),
          ...claudeSse({ type: "content_block_stop", index: 0 }),
          ...claudeSse({ type: "message_delta", delta: { stop_reason: "end_turn" } }),
          ...claudeSse({ type: "message_stop" }),
        ],
        "claude",
      ),
    );

    const completed = events.filter((e) => e.event === "response.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].data.response.status).toBe("completed");
  });

  it("maps usage reported directly on the finish chunk", async () => {
    const events = parseEvents(
      await runTransform(FORMATS.OPENAI, [
        ...sse({
          id: "c0",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }],
        }),
        ...sse({
          id: "c0",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 884,
            completion_tokens: 37,
            total_tokens: 921,
            prompt_tokens_details: { cached_tokens: 256 },
            completion_tokens_details: { reasoning_tokens: 12 },
          },
        }),
        "data: [DONE]",
        "",
      ]),
    );

    const completed = events.filter((e) => e.event === "response.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].data.response.usage).toEqual({
      input_tokens: 884,
      output_tokens: 37,
      total_tokens: 921,
      input_tokens_details: { cached_tokens: 256 },
      output_tokens_details: { reasoning_tokens: 12 },
    });
  });

  it("waits for a trailing usage-only chunk instead of completing on finish_reason", async () => {
    const events = parseEvents(
      await runTransform(FORMATS.OPENAI, [
        ...sse({
          id: "c1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }],
        }),
        ...sse({
          id: "c1",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        }),
        ...sse({
          id: "c1",
          object: "chat.completion.chunk",
          choices: [],
          usage: {
            prompt_tokens: 300,
            completion_tokens: 20,
            total_tokens: 320,
            prompt_tokens_details: { cached_tokens: 100 },
            completion_tokens_details: { reasoning_tokens: 5 },
          },
        }),
        "data: [DONE]",
        "",
      ]),
    );

    const completed = events.filter((e) => e.event === "response.completed");
    expect(completed).toHaveLength(1);
    expect(events.at(-1).event).toBe("response.completed");
    expect(completed[0].data.response.usage).toEqual({
      input_tokens: 300,
      output_tokens: 20,
      total_tokens: 320,
      input_tokens_details: { cached_tokens: 100 },
      output_tokens_details: { reasoning_tokens: 5 },
    });
  });

  it("ignores zeroed placeholder usage on every chunk and reports the real trailing counts", async () => {
    const placeholder = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    const events = parseEvents(
      await runTransform(FORMATS.OPENAI, [
        ...sse({
          id: "c3",
          object: "chat.completion.chunk",
          usage: placeholder,
          choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }],
        }),
        ...sse({
          id: "c3",
          object: "chat.completion.chunk",
          usage: placeholder,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        }),
        ...sse({
          id: "c3",
          object: "chat.completion.chunk",
          choices: [],
          usage: { prompt_tokens: 300, completion_tokens: 20, total_tokens: 320 },
        }),
        "data: [DONE]",
        "",
      ]),
    );

    const completed = events.filter((e) => e.event === "response.completed");
    expect(completed).toHaveLength(1);
    expect(completed[0].data.response.usage).toEqual({
      input_tokens: 300,
      output_tokens: 20,
      total_tokens: 320,
    });
  });

  it("derives total_tokens as input plus output regardless of inconsistent upstream total_tokens", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 50000 }),
        fc.integer({ min: 1, max: 10000 }),
        fc.integer({ min: 0, max: 100000 }),
        async (promptTokens, completionTokens, reportedTotal) => {
          const events = parseEvents(
            await runTransform(FORMATS.OPENAI, [
              ...sse({
                id: "c4",
                object: "chat.completion.chunk",
                choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }],
              }),
              ...sse({
                id: "c4",
                object: "chat.completion.chunk",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: {
                  prompt_tokens: promptTokens,
                  completion_tokens: completionTokens,
                  total_tokens: reportedTotal,
                },
              }),
              "data: [DONE]",
              "",
            ]),
          );
          const completed = events.filter((e) => e.event === "response.completed");
          expect(completed).toHaveLength(1);
          expect(completed[0].data.response.usage).toEqual({
            input_tokens: promptTokens,
            output_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens,
          });
        },
      ),
      { numRuns: 15 },
    );
  });

  it("completes at [DONE] while the upstream connection remains open", async () => {
    const transform = createSSETransformStreamWithLogger(
      FORMATS.OPENAI,
      FORMATS.OPENAI_RESPONSES,
      "test",
    );
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();
    const decoder = new TextDecoder();
    let output = "";
    const draining = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        output += decoder.decode(value, { stream: true });
      }
    })();

    const frames = [
      ...sse({
        id: "c5",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }],
      }),
      ...sse({
        id: "c5",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      }),
      "data: [DONE]",
      "",
    ];

    try {
      await writer.write(new TextEncoder().encode(frames.join("\n") + "\n"));
      await new Promise((resolve) => setImmediate(resolve));
      expect(parseEvents(output).filter((e) => e.event === "response.completed")).toHaveLength(1);
    } finally {
      await writer.close();
      await draining;
    }
  });

  it("completes once without inventing usage when the upstream reports none", async () => {
    const events = parseEvents(
      await runTransform(FORMATS.OPENAI, [
        ...sse({
          id: "c2",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }],
        }),
        ...sse({
          id: "c2",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        }),
        "data: [DONE]",
        "",
      ]),
    );

    const completed = events.filter((e) => e.event === "response.completed");
    expect(completed).toHaveLength(1);
    expect(events.at(-1).event).toBe("response.completed");
    expect(completed[0].data.response).not.toHaveProperty("usage");
  });
});
