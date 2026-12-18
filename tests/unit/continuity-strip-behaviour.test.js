import { describe, expect, it } from "vite-plus/test";
import { stripContinuityFields } from "../../open-sse/handlers/chatCore.js";
import { openaiResponsesToOpenAIRequest } from "../../open-sse/translator/request/openai-responses.js";

describe("stripContinuityFields (outbound boundary)", () => {
  it("removes encrypted continuity blobs from assistant messages while keeping reasoning and tool_calls", () => {
    const body = {
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: null,
          reasoning_content: "thinking",
          encrypted_content: "B".repeat(500),
          reasoning_encrypted_content: "alias",
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "shell", arguments: "{}" } },
          ],
        },
      ],
    };
    stripContinuityFields(body);
    const assistant = body.messages[1];
    expect(assistant).not.toHaveProperty("encrypted_content");
    expect(assistant).not.toHaveProperty("reasoning_encrypted_content");
    expect(assistant.reasoning_content).toBe("thinking");
    expect(assistant.tool_calls[0].function.name).toBe("shell");
  });

  it("is a no-op for bodies without a messages array", () => {
    const body = { input: [], instructions: "x" };
    expect(stripContinuityFields(body)).toBe(body);
    expect(stripContinuityFields(null)).toBe(null);
  });

  it("strips stashed encrypted_content produced by openaiResponsesToOpenAIRequest", () => {
    const translated = openaiResponsesToOpenAIRequest(
      "x",
      {
        model: "x",
        instructions: "You are Codex.",
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoning: { effort: "low", summary: "auto" },
        input: [
          { role: "user", content: [{ type: "input_text", text: "Run: echo hi" }] },
          {
            type: "reasoning",
            id: "rs_1",
            summary: [{ type: "summary_text", text: "thinking" }],
            encrypted_content: "B".repeat(256),
          },
          {
            type: "function_call",
            id: "fc_1",
            call_id: "call_1",
            name: "shell",
            arguments: '{"command":"echo hi"}',
          },
          { type: "function_call_output", call_id: "call_1", output: "hi" },
          { role: "user", content: [{ type: "input_text", text: "Now run: echo bye" }] },
        ],
        tools: [
          {
            type: "function",
            name: "shell",
            description: "Run a shell command",
            parameters: {
              type: "object",
              properties: { command: { type: "string" } },
              required: ["command"],
            },
          },
        ],
      },
      false,
      {},
    );
    stripContinuityFields(translated);
    expect(JSON.stringify(translated)).not.toContain("encrypted_content");
    expect(translated.messages.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
  });
});
