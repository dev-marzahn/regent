/**
 * Five Kiro defects, all on the OAuth/social Kiro route (kr/claude-sonnet-4.5
 * with a >100k context). Production shape: 402 of 2156 usageHistory rows for
 * Kiro recorded completionTokens 0, and the 25 newest rows all sat pinned at
 * exactly 1 output token against prompts of 80k-103k -- i.e. the router was not
 * measuring the answer, it was measuring nothing and rounding up.
 *
 * A. OUT 0 / OUT 1. finish() estimates completion tokens as
 *    totalContentLength / 4, but tool-call bytes were never added to
 *    totalContentLength. A turn whose entire answer is a tool call therefore
 *    measured as an empty answer (Math.max(1, ...) is where the 1 comes from).
 *
 * B. Truncation threw away a complete-enough answer. stopDisposition() maps
 *    model_context_window_exceeded (and max_tokens alongside tool calls) to
 *    terminal_incomplete, which hard-fails the turn -- even when the model had
 *    already streamed text. A truncated turn is what finish_reason "length" is
 *    for. Both disposition gates needed the bypass: the declared-stop-reason
 *    gate runs first and returns, so patching only finish() would be dead code.
 *
 * C. One bad tool fragment killed every good one. Three separate latches:
 *    emitTools() validated per turn and threw out of the loop; the frame-loop
 *    catch cleared state.tools wholesale; and the toolUseEvent branch returned
 *    early forever once toolValidationError was set. Net effect for the client:
 *    a turn that answered nothing.
 *
 * D. Cache tokens dropped on the kiro:claude route. kiro-to-claude built usage
 *    from prompt_tokens/completion_tokens only, so Claude clients lost
 *    cache_read_input_tokens / cache_creation_input_tokens and could neither
 *    price the turn nor size their prompt cache.
 *
 * Kiro also answers an unusable conversation with 400 {"message":"Improperly
 * formed request.","reason":"REQUEST_BODY_INVALID"}, which cools down every
 * account that reports it. That is a property of ERROR_RULES rather than of this
 * executor -- the same body fails identically on any account -- so it belongs to
 * the request-scoped `fallback: false` rule kind, not here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fetchMock = vi.fn();

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args)
}));

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

vi.mock("@regent/providers", async (importOriginal) => {
  const library = await importOriginal();
  return { ...library, orderKiroConversation: vi.fn(library.orderKiroConversation) };
});

const { KiroExecutor } = await import("../../open-sse/executors/kiro.js");
const { kiroToClaudeResponse, kiroToClaudeNonStreaming } = await import(
  "../../open-sse/translator/response/kiro-to-claude.js"
);
const { describeKiroTools, orderKiroConversation } = await import("@regent/providers");
const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const encoder = new TextEncoder();
const credentials = {
  accessToken: "test-token",
  providerSpecificData: { kiroToolCallRepair: true }
};

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeHeader(name, value) {
  const nameBytes = encoder.encode(name);
  const valueBytes = encoder.encode(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 3 + valueBytes.length);
  let offset = 0;
  bytes[offset++] = nameBytes.length;
  bytes.set(nameBytes, offset);
  offset += nameBytes.length;
  bytes[offset++] = 7;
  new DataView(bytes.buffer).setUint16(offset, valueBytes.length, false);
  offset += 2;
  bytes.set(valueBytes, offset);
  return bytes;
}

function concat(chunks) {
  const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function checksum(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(8, crc32(bytes.subarray(0, 8)), false);
  view.setUint32(bytes.byteLength - 4, crc32(bytes.subarray(0, bytes.byteLength - 4)), false);
  return bytes;
}

function frameFromEntries(entries, payload) {
  const headers = concat(entries.map(([name, value]) => encodeHeader(name, value)));
  const payloadBytes = encoder.encode(JSON.stringify(payload));
  const totalLength = 12 + headers.byteLength + payloadBytes.byteLength + 4;
  const frame = new Uint8Array(totalLength);
  const view = new DataView(frame.buffer);
  view.setUint32(0, totalLength, false);
  view.setUint32(4, headers.byteLength, false);
  frame.set(headers, 12);
  frame.set(payloadBytes, 12 + headers.byteLength);
  return checksum(frame);
}

function frame(eventType, payload) {
  return frameFromEntries([[":event-type", eventType]], payload);
}

function response(frames, status = 200) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const value of frames) controller.enqueue(value);
      controller.close();
    }
  }), { status, statusText: status === 200 ? "OK" : "Upstream Error" });
}

async function execute(executor = new KiroExecutor(), overrides = {}) {
  return executor.execute({
    model: "kr/claude-opus-4.8",
    body: { systemPrompt: "base", conversationState: {} },
    stream: true,
    credentials,
    ...overrides
  });
}

// Output is held behind the ": kiro-validation" heartbeat until clean EOF, so
// every executor assertion has to drain the whole response.
async function run(frames) {
  fetchMock.mockResolvedValueOnce(response(frames));
  return await (await execute()).response.text();
}

// Same as run(), but with the bounded tool-call repair retry disabled, so a
// hard failure is surfaced from the first attempt instead of triggering a
// second upstream fetch.
async function runNoRepair(frames) {
  // The streaming path retries an all-invalid tool turn once, so queue the
  // same frames for the retry attempt too.
  fetchMock.mockResolvedValueOnce(response(frames)).mockResolvedValueOnce(response(frames));
  const result = await execute(new KiroExecutor(), {
    credentials: { accessToken: "test-token", providerSpecificData: { kiroToolCallRepair: false } }
  });
  return await result.response.text();
}

// The estimator only runs when metering and context usage both arrived and the
// upstream reported no token totals of its own -- the exact production shape.
const METERED = [
  frame("meteringEvent", { usage: 2, unit: "credit" }),
  frame("contextUsageEvent", { contextUsagePercentage: 10 })
];

function usageFrom(body) {
  const usages = body
    .split("\n")
    .filter(line => line.startsWith("data: ") && line.includes('"usage"'))
    .map(line => JSON.parse(line.slice(6)).usage)
    .filter(Boolean);
  return usages[usages.length - 1];
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("A: tool-call bytes count as output tokens", () => {
  it("does not report a tool-only turn as OUT 1", async () => {
    const body = await run([
      frame("toolUseEvent", {
        toolUseId: "call_a",
        name: "tool_call",
        input: { name: "mcp_search", arguments: { query: "why is the router reporting zero output" } }
      }),
      frame("metadataEvent", { stopReason: "tool_use" }),
      ...METERED
    ]);

    const usage = usageFrom(body);
    expect(usage).toBeDefined();
    // Was 1: the Math.max floor over a totalContentLength of 0.
    expect(usage.completion_tokens).toBeGreaterThan(10);
    expect(usage.total_tokens).toBe(usage.prompt_tokens + usage.completion_tokens);
  });

  it("still counts plain text output", async () => {
    const body = await run([
      frame("assistantResponseEvent", { content: "x".repeat(400) }),
      frame("metadataEvent", { stopReason: "end_turn" }),
      ...METERED
    ]);
    expect(usageFrom(body).completion_tokens).toBe(100);
  });
});

describe("C: one unusable tool fragment does not take the whole turn with it", () => {
  it("ships the valid call and drops only the invalid one", async () => {
    const body = await run([
      frame("toolUseEvent", {
        toolUseId: "good",
        name: "tool_call",
        input: { name: "mcp_search", arguments: { q: "router" } }
      }),
      // No nested MCP name -> unusable, cannot be forwarded to the client.
      frame("toolUseEvent", { toolUseId: "bad", name: "tool_call", input: { arguments: { q: "router" } } }),
      frame("metadataEvent", { stopReason: "tool_use" }),
      ...METERED
    ]);

    expect(body).toContain('\\"name\\":\\"mcp_search\\"');
    expect(body).not.toContain('"id":"bad"');
    expect(body).toContain('"finish_reason":"tool_calls"');
  });

  it("keeps streamed text when the only tool call is unusable", async () => {
    const body = await run([
      frame("assistantResponseEvent", { content: "Here is what I found." }),
      frame("toolUseEvent", { toolUseId: "bad", name: "tool_call", input: { arguments: {} } }),
      frame("metadataEvent", { stopReason: "tool_use" }),
      ...METERED
    ]);

    expect(body).toContain("Here is what I found.");
    expect(body).not.toContain("invalid_kiro_tool_call");
  });

  it("still hard-fails when nothing usable was produced at all", async () => {
    const body = await runNoRepair([
      frame("toolUseEvent", { toolUseId: "bad", name: "tool_call", input: { arguments: {} } }),
      frame("metadataEvent", { stopReason: "tool_use" })
    ]);
    expect(body).toContain("invalid_kiro_tool_call");
    // The streaming path retries upstream exactly once before failing.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("F: invalid tool_call with zero output retries upstream once", () => {
  const BAD = [
    frame("toolUseEvent", { toolUseId: "bad", name: "tool_call", input: { arguments: {} } }),
    frame("metadataEvent", { stopReason: "tool_use" })
  ];
  const GOOD = [
    frame("toolUseEvent", {
      toolUseId: "good",
      name: "tool_call",
      input: { name: "mcp_search", arguments: { q: "router" } }
    }),
    frame("metadataEvent", { stopReason: "tool_use" })
  ];

  it("succeeds when the second attempt is valid", async () => {
    fetchMock.mockResolvedValueOnce(response(BAD)).mockResolvedValueOnce(response(GOOD));
    const body = await (await execute()).response.text();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain('\\"name\\":\\"mcp_search\\"');
    expect(body).toContain('"finish_reason":"tool_calls"');
    expect(body).not.toContain("invalid_kiro_tool_call");
    expect(body.match(/\[DONE\]/g)).toHaveLength(1);
  });

  it("emits the error terminal when both attempts are invalid, with no third fetch", async () => {
    fetchMock.mockResolvedValueOnce(response(BAD)).mockResolvedValueOnce(response(BAD));
    const body = await (await execute()).response.text();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("invalid_kiro_tool_call");
    expect(body).not.toMatch(/"finish_reason":"/);
    expect(body).toContain("[DONE]");
  });

  it("emits the error terminal when the retry request fails", async () => {
    fetchMock.mockResolvedValueOnce(response(BAD)).mockResolvedValueOnce(response([], 500));
    const body = await (await execute()).response.text();
    expect(body).toContain("invalid_kiro_tool_call");
    expect(body).toContain("[DONE]");
  });

  it("does not retry once output was already sent", async () => {
    fetchMock.mockResolvedValueOnce(response([
      frame("assistantResponseEvent", { content: "Here is what I found." }),
      ...BAD
    ]));
    const body = await (await execute()).response.text();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain("Here is what I found.");
  });

  it("does not retry after a valid tool call was emitted", async () => {
    fetchMock.mockResolvedValueOnce(response([
      GOOD[0],
      frame("toolUseEvent", { toolUseId: "bad", name: "tool_call", input: { arguments: {} } }),
      GOOD[1]
    ]));
    const body = await (await execute()).response.text();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain('"finish_reason":"tool_calls"');
  });
});

describe("B: truncation after output closes as length, not as a failure", () => {
  it("keeps the text and reports finish_reason length", async () => {
    const body = await run([
      frame("assistantResponseEvent", { content: "Partial but usable answer." }),
      frame("metadataEvent", { stopReason: "model_context_window_exceeded" }),
      ...METERED
    ]);

    expect(body).toContain("Partial but usable answer.");
    expect(body).toContain('"finish_reason":"length"');
    expect(body).not.toContain("kiro_terminal_incomplete");
  });

  it("keeps a truncation that produced nothing as an error so clients retry", async () => {
    const body = await run([
      frame("metadataEvent", { stopReason: "model_context_window_exceeded" })
    ]);
    expect(body).toContain("kiro_terminal_incomplete");
    expect(body).not.toMatch(/"finish_reason":"/);
  });
});

describe("D: cache tokens survive the kiro -> claude translation", () => {
  const finishChunk = (usage) => ({
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage
  });

  function finalUsage(usage) {
    const state = {};
    // Usage rides an earlier chunk in the real stream; feed it the same way.
    kiroToClaudeResponse({ choices: [{ index: 0, delta: { content: "hi" } }], usage }, state);
    const events = kiroToClaudeResponse(finishChunk(usage), state) || [];
    return events.find(e => e.type === "message_delta")?.usage;
  }

  it("forwards the flat Chat spelling the executor emits", () => {
    expect(finalUsage({
      prompt_tokens: 103000,
      completion_tokens: 640,
      cache_read_input_tokens: 98000,
      cache_creation_input_tokens: 1912
    })).toEqual({
      // Claude contract: input_tokens excludes cache read + creation.
      input_tokens: 3088,
      output_tokens: 640,
      cache_read_input_tokens: 98000,
      cache_creation_input_tokens: 1912
    });
  });

  it("also accepts the nested details spelling used on passthrough", () => {
    expect(finalUsage({
      prompt_tokens: 500,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 480, cache_creation_tokens: 20 }
    })).toEqual({
      input_tokens: 0,
      output_tokens: 20,
      cache_read_input_tokens: 480,
      cache_creation_input_tokens: 20
    });
  });

  it("omits the cache keys when the upstream reported none", () => {
    expect(finalUsage({ prompt_tokens: 500, completion_tokens: 20 }))
      .toEqual({ input_tokens: 500, output_tokens: 20 });
  });

  it("preserves cache on the non-streaming path too", () => {
    const message = kiroToClaudeNonStreaming({
      choices: [{ message: { content: "hi" } }],
      usage: { prompt_tokens: 90, completion_tokens: 4, cache_read_input_tokens: 80 }
    });
    expect(message.usage).toMatchObject({
      input_tokens: 10,
      output_tokens: 4,
      cache_read_input_tokens: 80
    });
    expect(message.usage).not.toHaveProperty("cache_creation_input_tokens");
  });
});

describe("E: a conversation Kiro refuses never leaves Regent", () => {
  const sendAs = (sourceFormatOverride, endpoint) => {
    const body = { messages: [{ role: "user", content: "hi" }], max_tokens: 100, stream: true };
    return handleChatCore({
      body,
      sourceFormatOverride,
      modelInfo: { provider: "kiro", model: "claude-sonnet-4.5" },
      credentials,
      clientRawRequest: { endpoint, body, headers: {} },
      connectionId: "kiro-refusal"
    });
  };

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response("{}", { status: 400 }));
  });

  it.each([
    ["claude", "/v1/messages"],
    ["openai", "/v1/chat/completions"]
  ])("answers a %s client with 400 and calls nobody", async (format, endpoint) => {
    orderKiroConversation.mockImplementationOnce((turns) => ({
      history: [],
      currentMessage: turns.at(-1),
      problems: ["pair:1", "spec:1"]
    }));

    const refused = await sendAs(format, endpoint);

    expect(refused).toMatchObject({ success: false, status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(`(${format} → kiro): pair:1, spec:1`)
    );

    await sendAs(format, endpoint);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("repairs a conversation that starts with a call nobody declared", () => {
    const ordered = orderKiroConversation(
      [
        { assistantResponseMessage: { content: "hi", toolUses: [{ toolUseId: "t1", name: "ghost" }] } },
        { userInputMessage: { content: "" } }
      ],
      "claude-sonnet-4-5",
      describeKiroTools([{ name: "read_file", input_schema: { type: "object" } }])
    );

    expect(ordered.problems).toEqual([]);
    expect(ordered.currentMessage.userInputMessage.content).toBe("continue");
    expect(ordered.history[0].userInputMessage).toBeDefined();
  });
});

describe("tool_call wrapper: parser keeps a name split across frames, drop log is shape-only", () => {
  it("joins string input chunks so a nested name split mid-key is not lost", async () => {
    const body = await run([
      frame("toolUseEvent", { toolUseId: "split", name: "tool_call", input: '{"na' }),
      frame("toolUseEvent", { toolUseId: "split", name: "tool_call", input: 'me":"mcp_search","argu' }),
      frame("toolUseEvent", { toolUseId: "split", name: "tool_call", input: 'ments":{"q":"x"}}' }),
      frame("metadataEvent", { stopReason: "tool_use" }),
      ...METERED
    ]);
    expect(body).toContain('\\"name\\":\\"mcp_search\\"');
    expect(body).toContain('"finish_reason":"tool_calls"');
  });

  it("logs key names, types and sizes of a dropped tool_call but never values", async () => {
    const errors = [];
    console.error.mockImplementation((...args) => errors.push(args.join(" ")));
    await runNoRepair([
      frame("toolUseEvent", {
        toolUseId: "bad",
        name: "tool_call",
        input: { tool_name: "SECRET_TOOL_VALUE", arguments: { q: "SECRET_ARG_VALUE" } }
      }),
      frame("metadataEvent", { stopReason: "tool_use" })
    ]);
    const line = errors.find(l => l.includes("dropping unusable tool call bad"));
    expect(line).toBeDefined();
    expect(line).toContain('"inputKind":"object"');
    expect(line).toContain("tool_name:string:");
    expect(line).toContain("arguments:object:");
    expect(line).not.toContain("SECRET_TOOL_VALUE");
    expect(line).not.toContain("SECRET_ARG_VALUE");
  });

  it.each([
    ["a broken tool call", true, { name: "SECRET_TOOL", input: "SECRET_ARG" }],
    ["a broken tool call", false, { name: "SECRET_TOOL", input: "SECRET_ARG" }],
    ["an invalid batch of calls", true, { name: "tool_call", input: { calls: [{ SECRET_KEY: "SECRET_ARG" }] } }],
    ["an invalid batch of calls", false, { name: "tool_call", input: { calls: [{ SECRET_KEY: "SECRET_ARG" }] } }]
  ])("prints nothing of %s for a combo with an encrypted endpoint (streamed: %s)", async (_what, stream, toolUse) => {
    const errors = [];
    console.error.mockImplementation((...args) => errors.push(args.join(" ")));
    const frames = [
      frame("toolUseEvent", { toolUseId: "bad", ...toolUse }),
      frame("metadataEvent", { stopReason: "tool_use" })
    ];
    fetchMock.mockResolvedValueOnce(response(frames)).mockResolvedValueOnce(response(frames));

    const result = await execute(new KiroExecutor(), {
      stream,
      credentials: {
        accessToken: "test-token",
        providerSpecificData: { kiroToolCallRepair: false },
        inEncryptedCombo: true
      }
    });
    await result.response.text();

    expect(errors.join("\n")).toContain("dropping unusable tool call bad");
    expect(errors.join("\n")).not.toContain("SECRET");
  });
});
