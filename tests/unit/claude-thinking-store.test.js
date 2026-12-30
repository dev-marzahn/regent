import { describe, it, expect, beforeEach, onTestFinished, vi } from "vite-plus/test";
import {
  storeClaudeThinking, restoreClaudeThinking, forgetClaudeThinking, buildThinkingRecoveryBody, clearClaudeThinkingStore, getClaudeThinkingStoreSize,
  rememberClaudeSignatures, isKnownClaudeSignature, keptClaudeThinkingIn,
} from "../../open-sse/services/claudeThinkingStore.js";
import { cleanPassedThroughRequest } from "../../open-sse/utils/claudePassthrough.js";
import { prepareTranslatedRequest } from "../../open-sse/utils/claudeTranslated.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { ClaudeExecutor } from "../../open-sse/executors/claude.js";
import { isValidClaudeSignature } from "../../open-sse/utils/claudeSignature.js";

function caqsSignature(seed = 1) {
  const bytes = (field, payload) => [(field << 3) | 2, payload.length, ...payload];
  const kind = [...Buffer.from("thinking")];
  const channel = [0x08, 16, 0x18, 2, 0x38, 1, ...bytes(8, kind)];
  const container = [...bytes(1, channel), ...bytes(5, Array(32).fill(seed))];
  return Buffer.from([0x08, 4, ...bytes(2, container), 0x18, 1]).toString("base64");
}

const BINDING = { provider: "claude", model: "claude-opus-5-5", connectionId: "conn-a", apiKeyId: "key-a" };
const SIG = caqsSignature(1);
const restoredTurn = (toolUseId = "toolu_1", signature = SIG) => ({ toolUseId, blocks: [{ type: "thinking", thinking: "", signature }] });
const turn = (sig = SIG) => [
  { type: "thinking", thinking: "", signature: sig },
  { type: "tool_use", id: "toolu_1", name: "get_time", input: {} },
];

describe("claudeThinkingStore", () => {
  beforeEach(() => clearClaudeThinkingStore());

  it("fixture signature passes the CAQS validator", () => {
    expect(isValidClaudeSignature(SIG)).toBe(true);
  });

  it("restores a turn for the same provider + model + connection", () => {
    expect(storeClaudeThinking({ content: turn(), ...BINDING })).toBe(true);
    const segments = restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING });
    expect(segments).toEqual([{ toolUseId: "toolu_1", blocks: [{ type: "thinking", thinking: "", signature: SIG }] }]);
  });

  it("gives all calls of a reply the same stored thinking, not a copy each", () => {
    const content = [...turn(), { type: "tool_use", id: "toolu_2", name: "get_time", input: {} }];
    storeClaudeThinking({ content, ...BINDING });
    const kept = keptClaudeThinkingIn({ messages: [{ role: "assistant", content }], ...BINDING });
    expect([...kept.keys()]).toEqual(["toolu_1", "toolu_2"]);
    expect(kept.get("toolu_2")).toBe(kept.get("toolu_1"));
  });

  it("drops a reply after an hour and keeps a younger one", () => {
    vi.useFakeTimers();
    onTestFinished(() => vi.useRealTimers());
    const minutes = (count) => vi.advanceTimersByTime(count * 60_000);
    storeClaudeThinking({ content: turn(), ...BINDING });
    minutes(30);
    storeClaudeThinking({ content: turn(), ...BINDING, connectionId: "conn-b" });
    minutes(31);
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })).toBeNull();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, connectionId: "conn-b" })).not.toBeNull();
  });

  it("matches dated / suffixed model names", () => {
    storeClaudeThinking({ content: turn(), ...BINDING, model: "claude-opus-5-5-20261101" });
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, model: "claude-opus-5-5[1m]" })).not.toBeNull();
  });

  it("restores nothing for another connection, model or provider", () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, connectionId: "conn-b" })).toBeNull();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, model: "claude-sonnet-5-5" })).toBeNull();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, provider: "anthropic-compatible-x" })).toBeNull();
  });

  it("keeps one gateway key's turn out of reach of another key that knows the tool_use id", () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, apiKeyId: "key-b" })).toBeNull();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, apiKeyId: null })).toBeNull();
  });

  it("holds the same tool_use id for two bindings side by side", () => {
    storeClaudeThinking({ content: turn(caqsSignature(1)), ...BINDING });
    storeClaudeThinking({ content: turn(caqsSignature(2)), ...BINDING, apiKeyId: "key-b" });
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })?.[0].blocks[0].signature).toBe(caqsSignature(1));
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, apiKeyId: "key-b" })?.[0].blocks[0].signature).toBe(caqsSignature(2));
    expect(getClaudeThinkingStoreSize()).toBe(2);
  });

  it("forgets only the binding it is asked about", () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    storeClaudeThinking({ content: turn(), ...BINDING, apiKeyId: "key-b" });
    forgetClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING });
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })).toBeNull();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, apiKeyId: "key-b" })).not.toBeNull();
  });

  it("refuses to store without a connection, unsigned blocks or thinking after the last tool_use", () => {
    expect(storeClaudeThinking({ content: turn(), ...BINDING, connectionId: "" })).toBe(false);
    expect(storeClaudeThinking({ content: [{ type: "thinking", thinking: "x" }, turn()[1]], ...BINDING })).toBe(false);
    expect(storeClaudeThinking({ content: [turn()[1], turn()[0]], ...BINDING })).toBe(false);
    expect(getClaudeThinkingStoreSize()).toBe(0);
  });
});

describe("prepareTranslatedRequest restores stored thinking (OpenAI client → claude)", () => {
  beforeEach(() => clearClaudeThinkingStore());

  const request = () => ({
    model: "claude-opus-5-5",
    max_tokens: 1024,
    thinking: { type: "adaptive" },
    messages: [
      { role: "user", content: "what time is it" },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "get_time", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "12:00" }] },
    ],
  });

  it("puts the signed block back before its tool_use and reports what it restored", () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    const out = prepareTranslatedRequest(request(), "claude", { connectionId: "conn-a", apiKeyId: "key-a" });
    const asst = out.messages.find((m) => m.role === "assistant");
    expect(asst.content.map((b) => b.type)).toEqual(["thinking", "tool_use"]);
    expect(asst.content[0].signature).toBe(SIG);
    expect(out._restoredThinking).toEqual([restoredTurn()]);
  });

  it("leaves the turn alone on another connection", () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    const out = prepareTranslatedRequest(request(), "claude", { connectionId: "conn-b", apiKeyId: "key-a" });
    const asst = out.messages.find((m) => m.role === "assistant");
    expect(asst.content.some((b) => b.type === "thinking")).toBe(false);
    expect(out._restoredThinking).toBeUndefined();
  });

  it("leaves the turn alone for another gateway key", () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    const out = prepareTranslatedRequest(request(), "claude", { connectionId: "conn-a", apiKeyId: "key-b" });
    expect(out.messages.find((m) => m.role === "assistant").content.some((b) => b.type === "thinking")).toBe(false);
  });
});

describe("ClaudeExecutor captures and recovers signed thinking", () => {
  beforeEach(() => { clearClaudeThinkingStore(); vi.restoreAllMocks(); });

  const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const streamEvents = [
    { type: "message_start", message: { id: "m1", model: "claude-opus-5-5" } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: SIG } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "get_time", input: {} } },
    { type: "content_block_stop", index: 1 },
    { type: "message_stop" },
  ];
  const args = (extra = {}) => ({ model: "claude-opus-5-5", body: { messages: [] }, stream: true, credentials: { connectionId: "conn-a" }, apiKeyId: "key-a", ...extra });
  const sseHeaders = { "content-type": "text/event-stream" };
  const encoder = new TextEncoder();
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it("stores thinking from an SSE response without changing what the client reads", async () => {
    const body = sse(streamEvents);
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(body, { headers: { "content-type": "text/event-stream" } }) });
    const { response } = await new ClaudeExecutor().execute(args());
    expect(await response.text()).toBe(body);
    await flush();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })?.[0].blocks[0].signature).toBe(SIG);
  });

  it("stores thinking from a JSON response", async () => {
    const json = { model: "claude-opus-5-5", content: turn() };
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(JSON.stringify(json), { headers: { "content-type": "application/json" } }) });
    await (await new ClaudeExecutor().execute(args({ stream: false }))).response.text();
    await flush();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })).not.toBeNull();
  });

  it("skips capture for Claude Code (it replays its own thinking)", async () => {
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(sse(streamEvents), { headers: { "content-type": "text/event-stream" } }) });
    await (await new ClaudeExecutor().execute(args({ clientTool: "claude" }))).response.text();
    await flush();
    expect(getClaudeThinkingStoreSize()).toBe(0);
  });

  it("resends once without restored blocks when Anthropic rejects them", async () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    const rejected = new Response(JSON.stringify({ error: { message: "messages.1.content.0: Invalid `signature` in `thinking` block" } }), { status: 400 });
    const spy = vi.spyOn(DefaultExecutor.prototype, "execute")
      .mockResolvedValueOnce({ response: rejected })
      .mockResolvedValueOnce({ response: new Response("{}", { headers: { "content-type": "application/json" } }) });
    const body = { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: turn() }] };
    const { response } = await new ClaudeExecutor().execute(args({ body, restoredThinking: [restoredTurn()] }));
    expect(response.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][0].body.messages[1].content.map((b) => b.type)).toEqual(["tool_use"]);
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })).toBeNull();
  });

  it("does not resend a rejection when the request restored nothing", async () => {
    storeClaudeThinking({ content: turn(), ...BINDING });
    const rejected = new Response(JSON.stringify({ error: { message: "Invalid `signature` in `thinking` block" } }), { status: 400 });
    const spy = vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: rejected });
    const body = { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: turn() }] };
    const { response } = await new ClaudeExecutor().execute(args({ body }));
    expect(response.status).toBe(400);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })).not.toBeNull();
  });

  it("cancels the upstream stream when the client cancels", async () => {
    const cancelled = vi.fn();
    const upstream = new ReadableStream({
      start: (controller) => controller.enqueue(encoder.encode(sse(streamEvents.slice(0, 2)))),
      cancel: cancelled,
    });
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(upstream, { headers: sseHeaders }) });
    const { response } = await new ClaudeExecutor().execute(args());
    const reader = response.body.getReader();
    await reader.read();
    await reader.cancel("client gone");
    expect(cancelled).toHaveBeenCalledWith("client gone");
  });

  it("passes an oversized thinking stream through untouched and stores nothing", async () => {
    const hugeDelta = { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "x".repeat(1024 * 1024) } };
    const events = [streamEvents[0], streamEvents[1], hugeDelta, hugeDelta, hugeDelta, ...streamEvents.slice(2)];
    const body = sse(events);
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(body, { headers: sseHeaders }) });
    const { response } = await new ClaudeExecutor().execute(args());
    expect(await response.text()).toBe(body);
    await flush();
    expect(getClaudeThinkingStoreSize()).toBe(0);
  });

  it("captures thinking split across arbitrary chunk boundaries", async () => {
    const bytes = encoder.encode(sse(streamEvents));
    const chunks = Array.from({ length: Math.ceil(bytes.length / 7) }, (_, i) => bytes.slice(i * 7, i * 7 + 7));
    const upstream = new ReadableStream({ start(controller) { chunks.forEach((c) => controller.enqueue(c)); controller.close(); } });
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(upstream, { headers: sseHeaders }) });
    await (await new ClaudeExecutor().execute(args())).response.text();
    await flush();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })?.[0].blocks[0].signature).toBe(SIG);
  });

  it("stores under the gateway key that made the request", async () => {
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(sse(streamEvents), { headers: sseHeaders }) });
    await (await new ClaudeExecutor().execute(args({ apiKeyId: "key-b" }))).response.text();
    await flush();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })).toBeNull();
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, apiKeyId: "key-b" })).not.toBeNull();
  });
});

describe("buildThinkingRecoveryBody", () => {
  beforeEach(() => clearClaudeThinkingStore());

  const rejection = (message) => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }), { status: 400 });
  const body = () => ({ model: "claude-opus-5-5", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: turn() }] });

  const rejected = "messages.1.content.0: Invalid `signature` in `thinking` block";

  it("drops the blocks this request restored on a signature rejection", async () => {
    const out = await buildThinkingRecoveryBody(rejection(rejected), body(), [restoredTurn()]);
    expect(out.messages[1].content.map((b) => b.type)).toEqual(["tool_use"]);
  });

  it("recovers even when the store no longer holds the turn", async () => {
    expect(getClaudeThinkingStoreSize()).toBe(0);
    const out = await buildThinkingRecoveryBody(rejection(rejected), body(), [restoredTurn()]);
    expect(out.messages[1].content.map((b) => b.type)).toEqual(["tool_use"]);
  });

  it("keeps a client-supplied block even when its signature is cached for another connection", async () => {
    const clientSignature = SIG;
    storeClaudeThinking({ content: [{ type: "thinking", thinking: "", signature: clientSignature }, { type: "tool_use", id: "toolu_2", name: "get_time", input: {} }], ...BINDING, connectionId: "conn-b" });
    const mixed = {
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: turn() },
        { role: "assistant", content: [{ type: "thinking", thinking: "", signature: clientSignature }, { type: "tool_use", id: "toolu_2", name: "get_time", input: {} }] },
      ],
    };
    const out = await buildThinkingRecoveryBody(rejection(rejected), mixed, [restoredTurn()]);
    expect(out.messages[1].content.map((b) => b.type)).toEqual(["tool_use"]);
    expect(out.messages[2].content.map((b) => b.type)).toEqual(["thinking", "tool_use"]);
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_2"], ...BINDING, connectionId: "conn-b" })).not.toBeNull();
  });

  it("returns null for other 400s, an empty restore list or blocks the request did not restore", async () => {
    expect(await buildThinkingRecoveryBody(rejection("max_tokens: too large"), body(), [restoredTurn()])).toBeNull();
    expect(await buildThinkingRecoveryBody(rejection(rejected), body(), [])).toBeNull();
    const foreign = { ...body(), messages: [{ role: "assistant", content: turn(caqsSignature(2)) }] };
    expect(await buildThinkingRecoveryBody(rejection(rejected), foreign, [restoredTurn()])).toBeNull();
  });
});

describe("signatures seen from Anthropic are kept whatever their format", () => {
  beforeEach(() => clearClaudeThinkingStore());

  const FUTURE_SIG = "Zfuture-format-signature-0123456789";
  const passthroughBody = (signature = FUTURE_SIG) => ({
    model: "claude-opus-5-5",
    thinking: { type: "adaptive" },
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "thinking", thinking: "", signature }, { type: "tool_use", id: "toolu_9", name: "Bash", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_9", content: "ok" }] },
    ],
  });
  const kinds = (body) => body.messages[1].content.map((b) => b.type);

  it("warns once of a passed-through signature it never saw, and never of a known one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const seen = "Yseen-signature-0123456789";
    rememberClaudeSignatures({ content: [{ type: "thinking", signature: seen }], provider: "claude", model: "claude-opus-5-5" });

    for (const signature of [seen, SIG, "Xnever-seen-signature", "Xnever-seen-signature"]) {
      cleanPassedThroughRequest(passthroughBody(signature), "claude");
    }

    expect(warn.mock.calls).toEqual([
      ['[THINKING] claude/claude-opus-5-5: dropped thinking with unrecognized signature (prefix "Xnev")'],
    ]);
  });

  it("drops an unknown-format signature it never saw", () => {
    expect(kinds(cleanPassedThroughRequest(passthroughBody(), "claude"))).toEqual(["tool_use"]);
  });

  it("keeps it once Anthropic issued it for the same provider + model", () => {
    rememberClaudeSignatures({ content: [{ type: "thinking", signature: FUTURE_SIG }], provider: "claude", model: "claude-opus-5-5-20261101" });
    expect(isKnownClaudeSignature({ signature: FUTURE_SIG, provider: "claude", model: "claude-opus-5-5" })).toBe(true);
    expect(kinds(cleanPassedThroughRequest(passthroughBody(), "claude"))).toEqual(["thinking", "tool_use"]);
    const prepared = prepareTranslatedRequest(passthroughBody(), "claude", { connectionId: "conn-a" });
    expect(prepared.messages.find((m) => m.role === "assistant").content[0].signature).toBe(FUTURE_SIG);
  });

  it("does not trust it for another model or provider", () => {
    rememberClaudeSignatures({ content: [{ type: "thinking", signature: FUTURE_SIG }], provider: "claude", model: "claude-opus-5-5" });
    expect(isKnownClaudeSignature({ signature: FUTURE_SIG, provider: "claude", model: "claude-sonnet-5-5" })).toBe(false);
    expect(isKnownClaudeSignature({ signature: FUTURE_SIG, provider: "anthropic", model: "claude-opus-5-5" })).toBe(false);
  });

  it("ClaudeExecutor remembers signatures for Claude Code without storing blocks", async () => {
    const events = [
      { type: "message_start", message: { id: "m1", model: "claude-opus-5-5" } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: FUTURE_SIG } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_9", name: "Bash", input: {} } },
      { type: "message_stop" },
    ];
    const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ response: new Response(body, { headers: { "content-type": "text/event-stream" } }) });
    await (await new ClaudeExecutor().execute({ model: "claude-opus-5-5", body: { messages: [] }, stream: true, credentials: { connectionId: "conn-a" }, clientTool: "claude" })).response.text();
    await new Promise((r) => setTimeout(r, 20));
    vi.restoreAllMocks();
    expect(isKnownClaudeSignature({ signature: FUTURE_SIG, provider: "claude", model: "claude-opus-5-5" })).toBe(true);
    expect(getClaudeThinkingStoreSize()).toBe(0);
  });
});
