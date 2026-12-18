import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { kiroFrame, kiroResponse } from "./helpers/executorPruneKiroFrames.js";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const {
  buildKiroCreateResponseUrl,
  buildKiroCreateResponseBody,
  buildKiroCreateResponseHeaders,
  transformCreateResponseStreamToSSE,
} = await import("open-sse/utils/kiroCreateResponse.js");
const { KiroExecutor } = await import("open-sse/executors/kiro.js");

function sseStreamResponse(lines, status = 200) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const line of lines) {
          controller.enqueue(encoder.encode(`${line}\n\n`));
        }
        controller.close();
      },
    }),
    { status, headers: { "content-type": "text/event-stream" } },
  );
}

const baseRequest = {
  model: "kr/claude-opus-5.5",
  body: {
    conversationState: {
      currentMessage: { userInputMessage: { content: "hi", modelId: "claude-opus-5.5" } },
    },
  },
  stream: true,
  credentials: { accessToken: "tok" },
};

beforeEach(() => {
  fetchMock.mockReset();
});

afterEach(() => {
  delete process.env.NINEROUTER_KIRO_CREATE_RESPONSE;
});

describe("Kiro CreateResponse (/v1/responses) adapter", () => {
  it("builds the CreateResponse URL with region support and rejects unserved or injected regions", () => {
    expect(buildKiroCreateResponseUrl()).toBe("https://runtime.us-east-1.kiro.dev/v1/responses");
    expect(buildKiroCreateResponseUrl("us-east-1")).toBe(
      "https://runtime.us-east-1.kiro.dev/v1/responses",
    );
    expect(buildKiroCreateResponseUrl("eu-central-1")).toBe(
      "https://runtime.eu-central-1.kiro.dev/v1/responses",
    );

    for (const region of ["ap-south-1", "evil.com/x", "us-east-1@evil.com", "US-EAST-1", ""]) {
      expect(buildKiroCreateResponseUrl(region)).toBe(
        "https://runtime.us-east-1.kiro.dev/v1/responses",
      );
    }
  });

  it("builds authentication headers for bearer, API-key, and external IdP credentials", () => {
    const headersBearer = buildKiroCreateResponseHeaders({
      credentials: {
        accessToken: "token_123",
        providerSpecificData: {
          profileArn: "arn:aws:codewhisperer:us-east-1:12345:profile/TEST",
        },
      },
    });
    expect(headersBearer.Authorization).toBe("Bearer token_123");
    expect(headersBearer["x-amzn-kiro-origin"]).toBe("AI_EDITOR");
    expect(headersBearer["x-amzn-codewhisperer-optout"]).toBe("true");
    expect(headersBearer["x-amzn-kiro-profile"]).toBe(
      "arn:aws:codewhisperer:us-east-1:12345:profile/TEST",
    );
    expect(headersBearer.TokenType).toBeUndefined();

    const headersApiKey = buildKiroCreateResponseHeaders({
      credentials: { apiKey: "secret_key", providerSpecificData: { authMethod: "api_key" } },
    });
    expect(headersApiKey.Authorization).toBe("Bearer secret_key");
    expect(headersApiKey.TokenType).toBe("API_KEY");

    const headersExt = buildKiroCreateResponseHeaders({
      credentials: {
        accessToken: "token_ext",
        providerSpecificData: { authMethod: "external_idp" },
      },
    });
    expect(headersExt.TokenType).toBe("EXTERNAL_IDP");
  });

  it("translates conversationState with history, tools, thinking, and image inputs into CreateResponse body", () => {
    const crBody = buildKiroCreateResponseBody({
      body: {
        conversationState: {
          conversationId: "conv-uuid-123",
          history: [
            { userInputMessage: { content: "What is the weather?" } },
            {
              assistantResponseMessage: {
                content: "Let me check.",
                toolUses: [
                  { toolUseId: "tool_call_1", name: "get_weather", input: { location: "Tokyo" } },
                ],
              },
            },
            {
              userInputMessage: {
                userInputMessageContext: {
                  toolResults: [{ toolUseId: "tool_call_1", content: [{ text: "Sunny, 22C" }] }],
                },
              },
            },
          ],
          currentMessage: {
            userInputMessage: {
              content: "And in Kyoto?",
              modelId: "claude-opus-5.5",
              origin: "AI_EDITOR",
              userInputMessageContext: {
                tools: [
                  {
                    toolSpecification: {
                      name: "get_weather",
                      description: "Get weather for location",
                      inputSchema: {
                        json: {
                          type: "object",
                          properties: { location: { type: "string" } },
                          required: ["location"],
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
        profileArn: "arn:aws:codewhisperer:us-east-1:12345:profile/TEST",
        additionalModelRequestFields: {
          thinking: { type: "adaptive", display: "summarized" },
          output_config: { effort: "high" },
        },
      },
      model: "kr/claude-opus-5.5",
    });

    expect(crBody).toMatchObject({
      model: "claude-opus-5.5",
      stream: true,
      origin: "AI_EDITOR",
      profileArn: "arn:aws:codewhisperer:us-east-1:12345:profile/TEST",
      metadata: { "kiro:agent_mode": "vibe", "kiro:conversation_id": "conv-uuid-123" },
      reasoning: { type: "adaptive", effort: "high", summary: "summarized" },
    });
    expect(crBody.input).toEqual([
      { role: "user", content: "What is the weather?" },
      { role: "assistant", content: "Let me check." },
      {
        type: "function_call",
        call_id: "tool_call_1",
        name: "get_weather",
        arguments: JSON.stringify({ location: "Tokyo" }),
      },
      { type: "function_call_output", call_id: "tool_call_1", output: "Sunny, 22C" },
      { role: "user", content: "And in Kyoto?" },
    ]);
    expect(crBody.tools).toHaveLength(1);
    expect(crBody.tools[0]).toMatchObject({ name: "get_weather", type: "function" });

    const imgBody = buildKiroCreateResponseBody({
      body: {
        conversationState: {
          currentMessage: {
            userInputMessage: {
              content: "Describe this image",
              modelId: "claude-opus-5.5",
              images: [{ format: "jpeg", source: { bytes: "aGVsbG8=" } }],
            },
          },
        },
      },
      model: "claude-opus-5.5",
    });
    expect(imgBody.input).toEqual([
      {
        role: "user",
        content: [
          { type: "input_text", text: "Describe this image" },
          { type: "input_image", image_url: "data:image/jpeg;base64,aGVsbG8=" },
        ],
      },
    ]);
  });

  it("transforms CreateResponse text, reasoning, tool call, and failure SSE streams to OpenAI format", async () => {
    const textResult = await new Response(
      transformCreateResponseStreamToSSE(
        sseStreamResponse([
          'data: {"type":"response.output_text.delta","delta":"Hello "}',
          'data: {"type":"response.reasoning_text.delta","delta":"thinking"}',
          'data: {"type":"response.output_text.delta","delta":"world!"}',
          'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":10,"output_tokens":25}}}',
        ]).body,
        "claude-opus-5.5",
      ),
    ).text();

    expect(textResult).toContain("Hello ");
    expect(textResult).toContain("world!");
    expect(textResult).toContain("thinking");
    expect(textResult).toContain('"finish_reason":"stop"');
    expect(textResult).toContain('"prompt_tokens":10');
    expect(textResult).toContain('"completion_tokens":25');
    expect(textResult).toContain("data: [DONE]");

    const toolResult = await new Response(
      transformCreateResponseStreamToSSE(
        sseStreamResponse([
          'data: {"type":"response.output_item.added","item":{"type":"function_call","call_id":"call_123","name":"lookup"}}',
          'data: {"type":"response.function_call_arguments.delta","delta":"{\\"query\\": \\"test\\"}"}',
          'data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"call_123"}}',
          'data: {"type":"response.completed","response":{"status":"completed"}}',
        ]).body,
        "claude-opus-5.5",
      ),
    ).text();

    expect(toolResult).toContain("call_123");
    expect(toolResult).toContain("lookup");
    expect(toolResult).toContain('"finish_reason":"tool_calls"');

    const failResult = await new Response(
      transformCreateResponseStreamToSSE(
        sseStreamResponse([
          'data: {"type":"response.output_text.delta","delta":"partial"}',
          'data: {"type":"response.failed","response":{"error":{"message":"boom"}}}',
        ]).body,
        "claude-opus-5.5",
      ),
    ).text();

    expect(failResult).toContain("partial");
    expect(failResult).toMatch(/data: \{"error":\{[^\n]*boom/);
    expect(failResult).toContain('"finish_reason":"error"');
    expect(failResult.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });
});

describe("KiroExecutor CreateResponse fallback over proxyAwareFetch", () => {
  const rateLimit429 = () =>
    new Response(
      JSON.stringify({ message: "Too many requests", reason: "USER_REQUEST_RATE_EXCEEDED" }),
      { status: 429 },
    );

  it("falls back to /v1/responses when generateAssistantResponse returns 429 USER_REQUEST_RATE_EXCEEDED", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes("/v1/responses")) {
        return sseStreamResponse([
          'data: {"type":"response.output_text.delta","delta":"fallback-ok"}',
          'data: {"type":"response.completed","response":{"status":"completed"}}',
        ]);
      }
      return rateLimit429();
    });

    const res = await new KiroExecutor().execute(baseRequest);

    expect(res.response.status).toBe(200);
    expect(res.url).toBe("https://runtime.us-east-1.kiro.dev/v1/responses");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/v1/responses"))).toBe(true);
    expect(await res.response.text()).toContain("fallback-ok");
  });

  it("skips fallback when NINEROUTER_KIRO_CREATE_RESPONSE is off", async () => {
    process.env.NINEROUTER_KIRO_CREATE_RESPONSE = "off";
    fetchMock.mockImplementation(async () => rateLimit429());

    const res = await new KiroExecutor().execute(baseRequest);

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/v1/responses"))).toBe(false);
    expect(res.response.status).toBe(429);
  });

  it("does not trigger CreateResponse when legacy response returns 200", async () => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([kiroFrame("assistantResponseEvent", { content: "legacy-ok" })]),
    );

    const res = await new KiroExecutor().execute(baseRequest);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.response.status).toBe(200);
    expect(await res.response.text()).toContain("legacy-ok");
  });

  it("keeps the legacy 429 when the CreateResponse fallback also fails", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes("/v1/responses")) {
        return new Response("forbidden", { status: 403 });
      }
      return rateLimit429();
    });

    const res = await new KiroExecutor().execute(baseRequest);

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/v1/responses"))).toBe(true);
    expect(res.response.status).toBe(429);
  });
});
