import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import { KiroExecutor } from "../../open-sse/executors/kiro.js";
import {
  concatBytes,
  controlledKiroResponse,
  kiroFrame,
  kiroResponse,
} from "./helpers/executorPruneKiroFrames.js";

function parseSseData(output) {
  return output
    .split("\n")
    .filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
    .map((line) => JSON.parse(line.slice(6)));
}

describe("KiroExecutor thinking tag stripping", () => {
  it("preserves every native reasoning fragment across arbitrary chunk cuts", async () => {
    const executor = new KiroExecutor();
    const expected = "Analyze naïve UTF-8 → word boundaries\n\n- item repeated repeated";
    const combined = concatBytes([
      kiroFrame("reasoningContentEvent", { content: "Analyze naïve UTF-8 → " }),
      kiroFrame("reasoningContentEvent", [{ text: "word " }, { content: "boundaries\n\n- item " }]),
      kiroFrame("reasoningContentEvent", { delta: "repeated " }),
      kiroFrame("reasoningContentEvent", { reasoning_content: "repeated" }),
    ]);

    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 1, max: combined.byteLength - 1 }), { maxLength: 10 }),
        async (rawCuts) => {
          const bounds = [0, ...rawCuts.toSorted((a, b) => a - b), combined.byteLength];
          const chunks = bounds.slice(1).map((end, idx) => combined.slice(bounds[idx], end));
          const readableStream = new ReadableStream({
            start(controller) {
              chunks.forEach((chunk) => controller.enqueue(chunk));
              controller.close();
            },
          });

          const output = await executor
            .transformEventStreamToSSE({ body: readableStream }, "claude-test")
            .text();
          const reasoning = parseSseData(output)
            .map((obj) => obj.choices[0].delta.reasoning_content || "")
            .join("");
          expect(reasoning).toBe(expected);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("strips <thinking> tags spanning multiple assistantResponseEvent frames", async () => {
    const executor = new KiroExecutor();
    const output = await executor
      .transformEventStreamToSSE(
        kiroResponse([
          kiroFrame("assistantResponseEvent", {
            content: "Here is my answer. <thinking>Let me think...",
          }),
          kiroFrame("assistantResponseEvent", { content: "still thinking...</thinking> Yes, 42." }),
        ]),
        "claude-test",
      )
      .text();

    expect(output).toContain("chat.completion.chunk");
    expect(output).not.toContain("<thinking>");
    expect(output).not.toContain("Let me think...");
    expect(output).not.toContain("</thinking>");

    const fullText = parseSseData(output)
      .map((obj) => obj.choices[0].delta.content || "")
      .join("");
    expect(fullText).toBe("Here is my answer.  Yes, 42.");
  });

  it("omits empty content chunks after stripping when reasoningContentEvent already arrived", async () => {
    const executor = new KiroExecutor();
    const output = await executor
      .transformEventStreamToSSE(
        kiroResponse([
          kiroFrame("reasoningContentEvent", { text: "I am reasoning" }),
          kiroFrame("assistantResponseEvent", {
            content: "<thinking>purely thinking...</thinking>",
          }),
        ]),
        "claude-test",
      )
      .text();

    const objects = parseSseData(output);
    expect(objects[0].choices[0].delta.reasoning_content).toBe("I am reasoning");
    expect(objects.filter((obj) => obj.choices[0].delta.content !== undefined)).toHaveLength(0);
  });

  it("waits for clean EOF before emitting stop after messageStop", async () => {
    const executor = new KiroExecutor();
    const upstream = controlledKiroResponse([
      kiroFrame("assistantResponseEvent", { content: "OK" }),
      kiroFrame("messageStopEvent", {}),
    ]);

    const transformed = executor.transformEventStreamToSSE(upstream.value, "claude-test");
    const reader = transformed.body.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    let output = decoder.decode(first.value, { stream: true });
    expect(output).not.toContain('"finish_reason":"stop"');

    upstream.close();
    while (!output.includes('"finish_reason":"stop"')) {
      const { value, done } = await reader.read();
      if (done) break;
      output += decoder.decode(value, { stream: true });
    }
    expect(output).toContain('"finish_reason":"stop"');
  });

  it("uses tool_calls finish reason for tool streams without messageStop", async () => {
    const executor = new KiroExecutor();
    const output = await executor
      .transformEventStreamToSSE(
        kiroResponse([
          kiroFrame("toolUseEvent", {
            toolUseId: "tool-1",
            name: "read_file",
            input: { path: "a.txt" },
          }),
        ]),
        "claude-test",
      )
      .text();

    const objects = parseSseData(output);
    expect(objects.at(-1).choices[0].finish_reason).toBe("tool_calls");
  });
});
