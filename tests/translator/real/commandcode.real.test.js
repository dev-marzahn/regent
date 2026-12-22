import { describe, it, expect } from "vite-plus/test";
import { getProviderCredentials } from "./liveConnections.js";
import { CommandCodeExecutor } from "../../../open-sse/executors/commandcode.js";
import { openaiToCommandCodeRequest } from "../../../open-sse/translator/request/openai-to-commandcode.js";
import { proxyOptionsFromCredentials } from "../../../open-sse/utils/proxyScope.js";

const RUN_REAL = process.env.RUN_REAL === "1";

async function commandCodeCredentials(model) {
  const credentials = await getProviderCredentials("commandcode", new Set(), model);
  if (credentials.allRateLimited) {
    throw new Error(`Every commandcode connection in REAL_DATA_DIR is locked for ${model} until ${credentials.retryAfter}.`);
  }
  return credentials;
}

describe.skipIf(!RUN_REAL)("Live verification: CommandCode real upstream call", { tags: ["kind/live", "feature/translator"] }, () => {
  it("authenticates and streams SSE response via CommandCodeExecutor", async () => {
    const model = "deepseek/deepseek-v4-flash";
    const credentials = await commandCodeCredentials(model);
    const body = {
      messages: [{ role: "user", content: "Katakan 'Halo Alwa' saja!" }],
      max_tokens: 30,
    };

    const transformed = openaiToCommandCodeRequest(model, body, true, {
      _clientSessionId: "live-test-session",
    });
    const executor = new CommandCodeExecutor();

    const result = await executor.execute({
      model,
      body: transformed,
      credentials,
      proxyOptions: proxyOptionsFromCredentials(credentials),
      stream: true,
    });

    expect(result.response.status).toBe(200);

    const reader = result.response.body.getReader();
    const decoder = new TextDecoder();
    let accumulated = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      accumulated += decoder.decode(value);
      if (accumulated.includes("[DONE]")) break;
    }

    // Verify it returned valid SSE chat completions chunks
    expect(accumulated).toContain("data: ");
    expect(accumulated).toContain("chat.completion.chunk");
  }, 30000);

  it("handles multi-turn with tool result omitting tool name live upstream", async () => {
    const model = "deepseek/deepseek-v4-flash";
    const credentials = await commandCodeCredentials(model);
    const body = {
      messages: [
        { role: "user", content: "What is the time?" },
        {
          role: "assistant",
          content: "Let me check the time.",
          tool_calls: [
            { id: "call_time_1", type: "function", function: { name: "get_time", arguments: "{}" } },
          ],
        },
        // Notice: NO name property, exactly as sent by real Claude Code or OpenAI SDK!
        { role: "tool", tool_call_id: "call_time_1", content: "12:00 PM" },
      ],
      max_tokens: 30,
    };

    const transformed = openaiToCommandCodeRequest(model, body, true, {
      _clientSessionId: "live-tool-session",
    });
    const executor = new CommandCodeExecutor();

    const result = await executor.execute({
      model,
      body: transformed,
      credentials,
      proxyOptions: proxyOptionsFromCredentials(credentials),
      stream: true,
    });

    expect(result.response.status).toBe(200);

    const reader = result.response.body.getReader();
    const decoder = new TextDecoder();
    let accumulated = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      accumulated += decoder.decode(value);
      if (accumulated.includes("[DONE]")) break;
    }

    expect(accumulated).toContain("data: ");
    expect(accumulated).toContain("chat.completion.chunk");
  }, 30000);
});
