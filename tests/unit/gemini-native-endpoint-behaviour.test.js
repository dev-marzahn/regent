import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as fc from "fast-check";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

function translate(body) {
  return geminiToOpenAIRequest("demo", parseGeminiChatRequest(body), false);
}

async function streamedCandidates(...choices) {
  const data = choices
    .map((choice) => `data: ${JSON.stringify({ choices: [choice] })}`)
    .join("\n\n");
  mocks.handleChat.mockResolvedValueOnce(
    new Response(data, { headers: { "Content-Type": "text/event-stream" } }),
  );
  const response = await post("demo:streamGenerateContent", {
    contents: [{ parts: [{ text: "Hi" }] }],
  });
  return (await response.text())
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((line) => JSON.parse(line.slice(5)).candidates);
}

const mocks = vi.hoisted(() => ({
  handleChat: vi.fn(),
  getSettings: vi.fn(),
  isValidApiKey: vi.fn(),
  getProviderCredentials: vi.fn(),
  markAccountUnavailable: vi.fn(),
  clearAccountError: vi.fn(),
}));

vi.mock("@/sse/handlers/chat.js", () => ({
  handleChat: mocks.handleChat,
}));

vi.mock("@/sse/services/auth.js", async (importOriginal) => ({
  extractApiKey: (await importOriginal()).extractApiKey,
  getProviderCredentials: mocks.getProviderCredentials,
  isValidApiKey: mocks.isValidApiKey,
  markAccountUnavailable: mocks.markAccountUnavailable,
  clearAccountError: mocks.clearAccountError,
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
}));

const isolatedDb = await openIsolatedDb("regent-gemini-native-");
afterAll(() => isolatedDb.close());

const { geminiToOpenAIRequest } = await import("open-sse/translator/request/gemini-to-openai.js");
const { parseGeminiChatRequest } = await import("../../src/app/api/v1beta/models/chatRequest.js");
const { GET } = await import("../../src/app/api/v1beta/models/route.js");
const { POST } = await import("../../src/app/api/v1beta/models/[...path]/route.js");
const { toGeminiUsageMetadata } = await import("open-sse/translator/concerns/usage.js");

const TTS_PATH = "gemini-3.1-flash-tts-preview:generateContent";

function makeGeminiRequest(path, body, headers = {}, signal) {
  return new Request(`https://router.test/v1beta/models/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer router-client-key",
      ...headers,
    },
    body: JSON.stringify(body),
    signal,
  });
}

function post(requestPath, body, pathSegments = [requestPath], headers = {}, signal) {
  return POST(makeGeminiRequest(requestPath, body, headers, signal), {
    params: Promise.resolve({ path: pathSegments }),
  });
}

function audioBody() {
  return {
    contents: [{ parts: [{ text: "Speak naturally: hello" }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: "Kore" },
        },
      },
      temperature: 0.01,
      seed: 123,
    },
  };
}

function openAIChatResponse(extra = {}) {
  return Response.json({
    choices: [{ message: { role: "assistant", content: "chat" }, finish_reason: "stop" }],
    ...extra,
  });
}

describe("Gemini native v1beta endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSettings.mockResolvedValue({ requireApiKey: true });
    mocks.isValidApiKey.mockResolvedValue(true);
    mocks.getProviderCredentials.mockResolvedValue({
      apiKey: "real-gemini-key",
      connectionId: "gemini-conn",
      connectionName: "Gemini Test",
      providerSpecificData: {},
    });
    mocks.markAccountUnavailable.mockResolvedValue({ shouldFallback: false });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    mocks.handleChat.mockImplementation(async () => openAIChatResponse());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["generateContent", "user"],
    ["streamGenerateContent", "user"],
    ["generateContent", "function"],
  ])("%s keeps declarations and pairs %s results with calls", async (action, role) => {
    const parameters = { type: "object", properties: { city: { type: "string" } } };
    const response = await post(`demo:${action}`, {
      tools: [{ functionDeclarations: [{ name: "weather", description: "Forecast", parameters }] }],
      contents: [
        { parts: [{ text: "Weather?" }] },
        { role: "model", parts: [{ functionCall: { name: "weather", args: { city: "Rome" } } }] },
        {
          role,
          parts: [{ functionResponse: { name: "weather", response: { temp: 20 } } }],
        },
      ],
    });
    expect(response.status).toBe(200);
    const body = await mocks.handleChat.mock.lastCall[0].json();
    expect(body.tools).toEqual([
      { type: "function", function: { name: "weather", description: "Forecast", parameters } },
    ]);
    expect(body.stream).toBe(action === "streamGenerateContent");
    const id = body.messages[1].tool_calls[0].id;
    expect(id).toMatch(/\S/);
    expect(body.messages).toEqual([
      { role: "user", content: "Weather?" },
      {
        role: "assistant",
        tool_calls: [
          { id, type: "function", function: { name: "weather", arguments: '{"city":"Rome"}' } },
        ],
      },
      { role: "tool", tool_call_id: id, content: '{"temp":20}' },
    ]);
  });

  it("reserves a later explicit response ID before pairing an unlabelled result", () => {
    const {
      messages: [assistant, first, second],
    } = translate({
      contents: [
        {
          role: "model",
          parts: [
            { functionCall: { name: "weather", id: "first" } },
            { functionCall: { name: "weather" } },
          ],
        },
        {
          parts: [
            { functionResponse: { name: "weather", response: {} } },
            { functionResponse: { name: "weather", id: "first", response: {} } },
          ],
        },
      ],
    });
    expect([first.tool_call_id, second.tool_call_id]).toEqual([
      assistant.tool_calls[1].id,
      "first",
    ]);
  });

  it("pairs parallel same-name calls in order while preserving explicit IDs", () => {
    const {
      messages: [assistant, ...results],
    } = translate({
      contents: [
        {
          role: "model",
          parts: [
            { functionCall: { name: "weather", args: { city: "Rome" } } },
            { functionCall: { name: "weather", args: { city: "Paris" } } },
            { functionCall: { name: "weather", id: "call_weather", args: { city: "Oslo" } } },
          ],
        },
        {
          parts: [
            { functionResponse: { name: "weather", id: "call_weather", response: { temp: 1 } } },
            { functionResponse: { name: "weather", response: { temp: 20 } } },
            { functionResponse: { name: "weather", response: { temp: 12 } } },
          ],
        },
      ],
    });
    const ids = assistant.tool_calls.map((call) => call.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[2]).toBe("call_weather");
    expect(results.map((result) => result.tool_call_id)).toEqual(["call_weather", ids[0], ids[1]]);
  });

  it("normalizes Gemini types without rewriting JSON Schema or literal values", () => {
    const parameters = {
      type: "OBJECT",
      properties: { type: { type: "ARRAY", items: { type: "STRING", enum: ["NUMBER"] } } },
    };
    const parametersJsonSchema = {
      type: "object",
      properties: { n: { type: ["number", "null"] } },
      additionalProperties: false,
    };
    const { tools } = translate({
      tools: [
        {
          functionDeclarations: [
            { name: "list", parameters },
            { name: "count", parametersJsonSchema },
          ],
        },
      ],
      contents: [{ parts: [{ text: "List and count" }] }],
    });
    expect(tools.map((tool) => tool.function.parameters)).toEqual([
      {
        type: "object",
        properties: { type: { type: "array", items: { type: "string", enum: ["NUMBER"] } } },
      },
      parametersJsonSchema,
    ]);
  });

  it.each([
    [{ result: 12, unit: "C" }, '{"result":12,"unit":"C"}'],
    [{ result: 0 }, "0"],
  ])("keeps result metadata and falsy values: %j", (response, expected) => {
    const { messages } = translate({
      contents: [
        { role: "model", parts: [{ functionCall: { name: "weather" } }] },
        { parts: [{ functionResponse: { name: "weather", response } }] },
      ],
    });
    expect(messages[1].content).toBe(expected);
  });

  it.each([
    { tools: {} },
    { tools: [null] },
    { tools: [{ functionDeclarations: {} }] },
    { tools: [{ functionDeclarations: [{ name: "" }] }] },
    {
      tools: [
        { functionDeclarations: [{ name: "weather", parameters: { properties: { city: null } } }] },
      ],
    },
    { contents: {} },
    { contents: [null] },
    { contents: [{ parts: {} }] },
    { contents: [{ parts: [null] }] },
    { contents: [{ parts: [{ text: 3 }] }] },
    { contents: [{ parts: [{ functionCall: { name: "weather", args: [] } }] }] },
    { contents: [{ parts: [{ functionResponse: { name: "weather" } }] }] },
  ])("rejects malformed Gemini input before routing: %j", async (invalid) => {
    const response = await post("demo:generateContent", {
      contents: [{ parts: [{ text: "Hi" }] }],
      ...invalid,
    });
    expect(response.status).toBe(400);
    expect(mocks.handleChat).not.toHaveBeenCalled();
  });

  it("preserves text boundaries, default user role and generation settings", async () => {
    await post("demo:generateContent", {
      systemInstruction: { parts: [{ text: "Brief." }, { text: "English." }] },
      contents: [
        { parts: [{ text: "One" }, { text: "Two" }] },
        { role: "model", parts: [{ text: "Three" }] },
        { role: "user", parts: [{ text: "Next?" }] },
      ],
      generationConfig: { maxOutputTokens: 32, temperature: 0, topP: 0.9 },
    });
    expect(await mocks.handleChat.mock.lastCall[0].json()).toEqual({
      model: "demo",
      stream: false,
      max_tokens: 32,
      temperature: 0,
      top_p: 0.9,
      messages: [
        { role: "system", content: "Brief.\nEnglish." },
        { role: "user", content: "One\nTwo" },
        { role: "assistant", content: "Three" },
        { role: "user", content: "Next?" },
      ],
    });
  });

  it("lists every gemini model under both its provider-prefixed and bare Google name", async () => {
    const response = await GET();
    const { models } = await response.json();
    const byName = new Map(models.map((model) => [model.name, model]));
    const prefixed = [...byName.keys()].filter((name) => name.startsWith("models/gemini/"));

    expect(response.status).toBe(200);
    expect(prefixed.length).toBeGreaterThan(0);
    expect(byName.size).toBe(models.length);
    for (const name of prefixed) {
      const bare = byName.get(name.replace("models/gemini/", "models/"));
      expect(bare.supportedGenerationMethods).toEqual(["generateContent", "streamGenerateContent"]);
    }
  });

  it("passes Gemini AUDIO generateContent requests through to Google's native endpoint", async () => {
    const body = audioBody();
    const response = await post(TTS_PATH, body);

    expect(response.status).toBe(200);
    expect(mocks.handleChat).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${TTS_PATH}`,
    );

    const options = global.fetch.mock.calls[0][1];
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toEqual(body);
    expect(options.headers["x-goog-api-key"]).toBe("real-gemini-key");
    expect(options.headers.Authorization).toBeUndefined();
  });

  it("accepts Google-style client keys without forwarding them upstream", async () => {
    await post(
      "gemini-2.5-flash-preview-tts:generateContent?key=query-router-key",
      audioBody(),
      ["gemini-2.5-flash-preview-tts:generateContent"],
      { Authorization: "", "x-goog-api-key": "client-router-key" },
    );

    expect(mocks.isValidApiKey).toHaveBeenCalledWith("client-router-key");
    expect(global.fetch.mock.calls[0][1].headers["x-goog-api-key"]).toBe("real-gemini-key");
    expect(global.fetch.mock.calls[0][0]).not.toContain("query-router-key");
  });

  it("does not forward stale compression headers from native upstream responses", async () => {
    global.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Encoding": "gzip",
          "Content-Length": "123",
        },
      }),
    );

    const response = await post(TTS_PATH, audioBody());

    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
  });

  it("falls back to the next Gemini credential when native fetch times out before headers", async () => {
    const timeoutError = new TypeError("fetch failed");
    timeoutError.cause = { code: "UND_ERR_HEADERS_TIMEOUT", name: "HeadersTimeoutError" };

    mocks.getProviderCredentials
      .mockResolvedValueOnce({
        apiKey: "first-gemini-key",
        connectionId: "first-conn",
        connectionName: "First Gemini",
        providerSpecificData: {},
      })
      .mockResolvedValueOnce({
        apiKey: "second-gemini-key",
        connectionId: "second-conn",
        connectionName: "Second Gemini",
        providerSpecificData: {},
      });
    mocks.markAccountUnavailable.mockResolvedValueOnce({ shouldFallback: true });
    global.fetch.mockRejectedValueOnce(timeoutError).mockResolvedValueOnce(
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: "pcm" } }] } }] }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const response = await post(TTS_PATH, audioBody());

    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(global.fetch.mock.calls[0][1].headers["x-goog-api-key"]).toBe("first-gemini-key");
    expect(global.fetch.mock.calls[1][1].headers["x-goog-api-key"]).toBe("second-gemini-key");
    expect(mocks.markAccountUnavailable).toHaveBeenCalledWith(
      "first-conn",
      504,
      expect.stringContaining("UND_ERR_HEADERS_TIMEOUT"),
      "gemini",
      "gemini-3.1-flash-tts-preview",
    );
    expect(mocks.clearAccountError).toHaveBeenCalledWith(
      "second-conn",
      expect.objectContaining({ apiKey: "second-gemini-key" }),
      "gemini-3.1-flash-tts-preview",
    );
  });

  it("returns 502 for native fetch failures when credential fallback is not allowed", async () => {
    const networkError = new TypeError("fetch failed");
    networkError.cause = { code: "ECONNRESET" };
    global.fetch.mockRejectedValueOnce(networkError);

    const response = await post(TTS_PATH, audioBody());
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.error.message).toContain("ECONNRESET");
    expect(mocks.markAccountUnavailable).toHaveBeenCalledWith(
      "gemini-conn",
      502,
      expect.stringContaining("ECONNRESET"),
      "gemini",
      "gemini-3.1-flash-tts-preview",
    );
  });

  it("does not mark Gemini credentials unavailable when the native client aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    global.fetch.mockRejectedValueOnce(new DOMException("The operation was aborted", "AbortError"));

    const response = await post(TTS_PATH, audioBody(), [TTS_PATH], {}, controller.signal);

    expect(response.status).toBe(499);
    expect(mocks.markAccountUnavailable).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "non-audio Gemini requests",
      requestPath: "gemini-2.5-flash:generateContent",
      segments: ["gemini-2.5-flash:generateContent"],
      body: { contents: [{ parts: [{ text: "hello" }] }], generationConfig: { temperature: 0.3 } },
      routedModel: "gemini-2.5-flash",
    },
    {
      name: "provider-prefixed non-Gemini audio requests",
      requestPath: "openai/gpt-4o-mini-tts:generateContent",
      segments: ["openai", "gpt-4o-mini-tts:generateContent"],
      body: audioBody(),
      routedModel: "openai/gpt-4o-mini-tts",
    },
  ])(
    "routes $name through chat conversion and returns a Gemini response",
    async ({ requestPath, segments, body, routedModel }) => {
      const response = await post(requestPath, body, segments);
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(json.candidates[0].content.parts).toEqual([{ text: "chat" }]);
      expect(json.candidates[0].finishReason).toBe("STOP");
      expect(mocks.handleChat).toHaveBeenCalledTimes(1);
      const forwarded = await mocks.handleChat.mock.calls[0][0].json();
      expect(forwarded.model).toBe(routedModel);
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it("converts an OpenAI SSE stream into Gemini SSE with reasoning parts and usage metadata", async () => {
    const usage = {
      prompt_tokens: 10,
      completion_tokens: 30,
      total_tokens: 40,
      completion_tokens_details: { reasoning_tokens: 20 },
    };
    const chunks = [
      { choices: [{ delta: { reasoning_content: "think" }, finish_reason: null }] },
      { choices: [{ delta: { content: "hi" }, finish_reason: "stop" }], usage },
    ];
    mocks.handleChat.mockResolvedValueOnce(
      new Response(
        `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`,
        {
          headers: { "Content-Type": "text/event-stream" },
        },
      ),
    );

    const stream = await post(
      "gemini-2.5-flash:streamGenerateContent?alt=sse",
      { contents: [{ parts: [{ text: "hello" }] }] },
      ["gemini-2.5-flash:streamGenerateContent"],
    );
    const events = (await stream.text())
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)));

    expect(events[0].candidates[0].content.parts).toEqual([{ text: "think", thought: true }]);
    expect(events[1].candidates[0].content.parts).toEqual([{ text: "hi" }]);
    expect(events[1].candidates[0].finishReason).toBe("STOP");
    expect(events[1].usageMetadata).toEqual({
      promptTokenCount: 10,
      candidatesTokenCount: 10,
      thoughtsTokenCount: 20,
      totalTokenCount: 40,
    });
  });

  it.each(
    [
      null,
      {},
      [null, { function: { name: 7 } }],
      ["{", "[]", "null", false].map((args) => ({ function: { name: "run", arguments: args } })),
    ].map((tool_calls) => ({ tool_calls })),
  )("keeps JSON text and finish without executing invalid calls: %j", async ({ tool_calls }) => {
    mocks.handleChat.mockResolvedValueOnce(
      openAIChatResponse({
        choices: [{ message: { content: "Hi", tool_calls }, finish_reason: "length" }],
      }),
    );
    const response = await post("demo:generateContent", {
      contents: [{ parts: [{ text: "Hi" }] }],
    });
    expect((await response.json()).candidates).toMatchObject([
      { content: { role: "model", parts: [{ text: "Hi" }] }, finishReason: "MAX_TOKENS" },
    ]);
  });

  it.each([null, {}, [null, { function: { name: 7 } }]].map((tool_calls) => ({ tool_calls })))(
    "keeps streamed text despite malformed tool_calls: %j",
    async ({ tool_calls }) => {
      const candidates = await streamedCandidates({
        delta: { content: "Hi", tool_calls },
        finish_reason: "stop",
      });
      expect(candidates).toMatchObject([
        { content: { role: "model", parts: [{ text: "Hi" }] }, finishReason: "STOP" },
      ]);
    },
  );

  it("preserves a filtered finish when the upstream omits the message", async () => {
    mocks.handleChat.mockResolvedValueOnce(
      openAIChatResponse({ choices: [{ finish_reason: "content_filter" }] }),
    );
    const response = await post("demo:generateContent", {
      contents: [{ parts: [{ text: "Hi" }] }],
    });
    expect((await response.json()).candidates).toMatchObject([
      { content: { parts: [{ text: "" }] }, finishReason: "SAFETY" },
    ]);
  });

  it("joins streamed name fragments and keeps the finish despite a malformed final delta", async () => {
    const candidates = await streamedCandidates(
      { delta: { tool_calls: [{ index: 0, function: { name: "get_" } }] } },
      { delta: { tool_calls: [{ index: 0, function: { name: "weather", arguments: "{" } }] } },
      { delta: { tool_calls: [{ index: 0, function: { name: "get_weather", arguments: "}" } }] } },
      { delta: "invalid", finish_reason: "tool_calls" },
    );
    expect(candidates).toMatchObject([
      {
        content: { parts: [{ functionCall: { name: "get_weather", args: {} } }] },
        finishReason: "STOP",
      },
    ]);
  });

  it.each(["length", undefined])(
    "drops truncated calls at finish or EOF: %s",
    async (finish_reason) => {
      const candidates = await streamedCandidates({
        delta: { content: "Hi", tool_calls: [{ function: { name: "run", arguments: '{"x":' } }] },
        finish_reason,
      });
      expect(candidates.flatMap((c) => c.content.parts)).toEqual([{ text: "Hi" }]);
      expect(candidates[0].finishReason).toBe(finish_reason ? "MAX_TOKENS" : undefined);
    },
  );

  it("keeps parallel index-less calls distinct by ID and continues the latest call", async () => {
    const candidates = await streamedCandidates(
      {
        delta: {
          tool_calls: ["a", "b"].map((id) => ({
            id,
            function: { name: "run", arguments: '{"x":' },
          })),
        },
      },
      {
        delta: {
          tool_calls: [
            { id: "a", function: { arguments: "1" } },
            { function: { arguments: "}" } },
            { id: "b", function: { arguments: "2}" } },
          ],
        },
        finish_reason: "tool_calls",
      },
    );
    expect(candidates.flatMap((c) => c.content.parts)).toEqual([
      { functionCall: { id: "a", name: "run", args: { x: 1 } } },
      { functionCall: { id: "b", name: "run", args: { x: 2 } } },
    ]);
  });

  it.each(["length", -1, 2 ** 40, undefined])(
    "flushes one complete call at EOF without a newline for index %s",
    async (index) => {
      const candidates = await streamedCandidates({
        delta: { tool_calls: [{ index, id: "a", function: { name: "run", arguments: "{}" } }] },
      });
      expect(candidates.flatMap((c) => c.content.parts)).toEqual([
        { functionCall: { id: "a", name: "run", args: {} } },
      ]);
    },
  );

  it("returns upstream tool calls to a non-streaming client as functionCall parts", async () => {
    mocks.handleChat.mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"city":"Paris"}' },
                },
                { id: "call_2", type: "function", function: { name: "get_time", arguments: "" } },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      }),
    );

    const response = await post("gemini-2.5-flash:generateContent", {
      contents: [{ parts: [{ text: "weather?" }] }],
    });
    const [candidate] = (await response.json()).candidates;

    expect(candidate.content.parts).toEqual([
      { functionCall: { id: "call_1", name: "get_weather", args: { city: "Paris" } } },
      { functionCall: { id: "call_2", name: "get_time", args: {} } },
    ]);
    expect(candidate.finishReason).toBe("STOP");
  });

  it("assembles streamed tool call fragments, even split across reads, into whole functionCall parts", async () => {
    const chunks = [
      { choices: [{ delta: { role: "assistant", content: "Checking." }, finish_reason: null }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"ci' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"Par' } }] },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: 'is"}' } },
                {
                  index: 1,
                  id: "call_2",
                  type: "function",
                  function: { name: "get_time", arguments: '{"tz":"CET"}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ];
    const sse = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
    const bytes = new TextEncoder().encode(sse);
    const reads = [bytes.slice(0, 150), bytes.slice(150, 333), bytes.slice(333)];
    mocks.handleChat.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            for (const read of reads) controller.enqueue(read);
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    );

    const stream = await post(
      "gemini-2.5-flash:streamGenerateContent?alt=sse",
      { contents: [{ parts: [{ text: "weather?" }] }] },
      ["gemini-2.5-flash:streamGenerateContent"],
    );
    const events = (await stream.text())
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)));

    expect(events.map((e) => e.candidates[0].content.parts)).toEqual([
      [{ text: "Checking." }],
      [
        { functionCall: { id: "call_1", name: "get_weather", args: { city: "Paris" } } },
        { functionCall: { id: "call_2", name: "get_time", args: { tz: "CET" } } },
      ],
    ]);
    expect(events[1].candidates[0].finishReason).toBe("STOP");
  });

  it("reports reasoning once in the non-streaming usageMetadata", async () => {
    const usage = {
      prompt_tokens: 10,
      completion_tokens: 30,
      total_tokens: 40,
      completion_tokens_details: { reasoning_tokens: 20 },
    };
    mocks.handleChat.mockResolvedValueOnce(openAIChatResponse({ usage }));

    const response = await post("gemini-2.5-flash:generateContent", {
      contents: [{ parts: [{ text: "hello" }] }],
    });

    expect((await response.json()).usageMetadata).toEqual({
      promptTokenCount: 10,
      candidatesTokenCount: 10,
      thoughtsTokenCount: 20,
      totalTokenCount: 40,
    });
  });
});

describe("OpenAI usage to Gemini usageMetadata", () => {
  it("never double counts reasoning: candidates + thoughts equals completion tokens", async () => {
    await fc.assert(
      fc.property(
        fc.nat({ max: 1_000_000 }),
        fc.nat({ max: 1_000_000 }),
        fc.nat({ max: 1_000_000 }),
        (prompt, completion, reasoningSeed) => {
          const reasoning = reasoningSeed % (completion + 1);
          const meta = toGeminiUsageMetadata({
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
            completion_tokens_details: { reasoning_tokens: reasoning },
          });
          expect(meta.promptTokenCount).toBe(prompt);
          expect(meta.totalTokenCount).toBe(prompt + completion);
          expect(meta.candidatesTokenCount + (meta.thoughtsTokenCount ?? 0)).toBe(completion);
          expect("thoughtsTokenCount" in meta).toBe(reasoning > 0);
        },
      ),
    );
  });

  it.each([undefined, null, "usage", 7])("returns null for non-object usage %s", (usage) => {
    expect(toGeminiUsageMetadata(usage)).toBeNull();
  });
});
