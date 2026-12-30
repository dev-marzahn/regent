import { describe, expect, it, vi } from "vite-plus/test";
import { saveRequestDetail } from "@/lib/usageDb.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { handleForcedSSEToJson } from "../../open-sse/handlers/chatCore/sseToJsonHandler.js";
import { handleNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const reasoning = {
  type: "reasoning",
  id: "rs_1",
  summary: [{ type: "summary_text", text: "Check base cases." }],
};
const answer = {
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text: "Six solutions." }],
};
const upstream = {
  id: "resp_codex_1",
  object: "response",
  created_at: 1700000000,
  model: "gpt-6.3-astra",
  status: "completed",
  output: [reasoning, answer],
  usage: { input_tokens: 40, output_tokens: 25, total_tokens: 65 },
};

function responsesSSE({ output, ...response }) {
  const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  return (
    event("response.created", { response: { id: response.id, created_at: response.created_at } }) +
    output
      .map((item, output_index) => event("response.output_item.done", { item, output_index }))
      .join("") +
    event(`response.${response.status}`, { response })
  );
}

async function reply(
  transport,
  { sourceFormat = FORMATS.CLAUDE, display = "summarized", response = upstream } = {},
) {
  const claude = sourceFormat === FORMATS.CLAUDE;
  const body = {
    model: "cx/gpt-6.3-astra",
    messages: [{ role: "user", content: "Solve x^2 - 5y^2 = 4" }],
    ...(claude && {
      max_tokens: 8000,
      output_config: { effort: "high" },
      thinking: { type: "adaptive", display },
    }),
  };
  const forced = transport === "forced SSE";
  const handle = forced ? handleForcedSSEToJson : handleNonStreamingResponse;
  const result = await handle({
    providerResponse: forced
      ? new Response(responsesSSE(response), { headers: { "content-type": "text/event-stream" } })
      : Response.json(response),
    provider: "codex",
    model: upstream.model,
    sourceFormat,
    targetFormat: FORMATS.OPENAI_RESPONSES,
    body,
    clientBody: body,
    stream: false,
    requestStartTime: Date.now(),
    connectionId: "test-connection",
    credentials: { connectionId: "test-connection" },
    clientRawRequest: { endpoint: claude ? "/v1/messages" : "/v1/chat/completions" },
    reqLogger: { logProviderResponse: vi.fn(), logConvertedResponse: vi.fn() },
    trackDone: vi.fn(),
    appendLog: vi.fn(),
  });
  expect(result.success).toBe(true);
  return result.response.json();
}

describe.each(["forced SSE", "direct JSON"])("Codex to Claude via %s", (transport) => {
  it("puts the summary before the answer", async () => {
    const json = await reply(transport);
    expect(json.type).toBe("message");
    expect(json.content).toEqual([
      { type: "thinking", thinking: "Check base cases." },
      { type: "text", text: "Six solutions." },
    ]);
  });

  it("omits thinking on request", async () => {
    const json = await reply(transport, { display: "omitted" });
    expect(json.content).toEqual([{ type: "text", text: "Six solutions." }]);
    expect(saveRequestDetail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        response: expect.objectContaining({ thinking: null }),
        providerResponse: expect.objectContaining({ output: upstream.output }),
      }),
    );
  });

  it("keeps all text and refusal parts in order", async () => {
    const content = [
      { type: "output_text", text: "A" },
      { type: "refusal", refusal: " unavailable" },
      { type: "output_text", text: "." },
    ];
    const json = await reply(transport, {
      response: { ...upstream, output: [{ ...answer, content }] },
    });
    expect(json.content).toEqual([{ type: "text", text: "A unavailable." }]);
  });

  it("skips malformed parts without losing the answer", async () => {
    const content = [null, { type: "output_text", text: 42 }, ...answer.content];
    const json = await reply(transport, {
      response: { ...upstream, output: [{ ...answer, content }] },
    });
    expect(json.content).toEqual([{ type: "text", text: "Six solutions." }]);
  });

  it.each([
    ["incomplete", "max_output_tokens", "max_tokens"],
    ["incomplete", "content_filter", "refusal"],
    ["incomplete", undefined, "max_tokens"],
    ["incomplete", "unknown", "max_tokens"],
  ])("maps %s (%s) to %s", async (status, reason, expected) => {
    const response = { ...upstream, status, incomplete_details: reason && { reason } };
    const json = await reply(transport, { response });
    expect(json.stop_reason).toBe(expected);
  });

  it("keeps tool IDs and arguments alongside thinking", async () => {
    const output = [
      reasoning,
      { type: "function_call", call_id: "call_1", name: "solve", arguments: '{"x":2}' },
    ];
    const json = await reply(transport, { response: { ...upstream, output } });
    expect(json.stop_reason).toBe("tool_use");
    expect(json.content).toEqual([
      { type: "thinking", thinking: "Check base cases." },
      { type: "tool_use", id: "call_1", name: "solve", input: { x: 2 } },
    ]);
  });
});

it("maps the status failed of a direct JSON reply to max_tokens", async () => {
  const json = await reply("direct JSON", { response: { ...upstream, status: "failed" } });
  expect(json.stop_reason).toBe("max_tokens");
});

it("joins summary parts and reasoning items like streaming", async () => {
  const output = [
    {
      ...reasoning,
      summary: [...reasoning.summary, { type: "summary_text", text: "Apply recurrence." }],
    },
    { ...reasoning, id: "rs_2", summary: [{ type: "summary_text", text: "\nVerify bound." }] },
    answer,
  ];
  const json = await reply("forced SSE", { response: { ...upstream, output } });
  expect(json.content).toEqual([
    { type: "thinking", thinking: "Check base cases.\n\nApply recurrence.\nVerify bound." },
    { type: "text", text: "Six solutions." },
  ]);
});

it("emits no thinking for an empty summary", async () => {
  const json = await reply("forced SSE", {
    response: { ...upstream, output: [{ ...reasoning, summary: [] }, answer] },
  });
  expect(json.content).toEqual([{ type: "text", text: "Six solutions." }]);
});

it.each(["forced SSE", "direct JSON"])(
  "OpenAI clients get a chat completion without reasoning via %s",
  async (transport) => {
    const json = await reply(transport, { sourceFormat: FORMATS.OPENAI });
    expect(json.object).toBe("chat.completion");
    expect(json.choices[0].message).toEqual({ role: "assistant", content: "Six solutions." });
    expect(saveRequestDetail).toHaveBeenLastCalledWith(
      expect.objectContaining({ response: expect.objectContaining({ thinking: null }) }),
    );
  },
);

it("records the completion finish reason separately from the upstream status", async () => {
  const response = {
    ...upstream,
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
  };
  const json = await reply("forced SSE", { sourceFormat: FORMATS.OPENAI, response });
  expect(json.choices[0].finish_reason).toBe("length");
  expect(saveRequestDetail.mock.lastCall[0]).toMatchObject({
    providerResponse: { status: "incomplete" },
    response: { finish_reason: "length" },
  });
});
