import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DEFAULT_THINKING_AG_SIGNATURE } from "../../open-sse/config/defaultThinkingSignature.js";
import { geminiToInteractionsBody } from "../../open-sse/executors/google-ai-plan.js";
import {
  MODEL,
  completed,
  executor,
  fetchMock,
  run,
  sentRequest,
  upstream,
  userBody,
} from "./google-ai-plan-fixtures.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

beforeEach(() => fetchMock.mockReset());

describe("google-ai-plan request construction", () => {
  it("posts the interactions body to the per-user-quota endpoint with bearer auth", async () => {
    fetchMock.mockResolvedValue(upstream([completed()]));
    await run({
      body: {
        request: { ...userBody("hello"), systemInstruction: { parts: [{ text: "Be brief." }] } },
      },
    });

    const { url, headers, body } = sentRequest();
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota",
    );
    expect(headers).toMatchObject({
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: "Bearer plan-token",
      "User-Agent": "opencode/2.5.1",
    });
    expect(body).toMatchObject({
      model: MODEL,
      store: false,
      stream: true,
      system_instruction: "Be brief.",
      input: [{ type: "user_input", content: [{ type: "text", text: "hello" }] }],
    });
  });

  it("sends no authorization header without an access token", async () => {
    fetchMock.mockResolvedValue(upstream([completed()]));
    await run({ credentials: {} });
    expect(sentRequest().headers).not.toHaveProperty("Authorization");
  });

  it("registers the executor under the provider id", () => {
    expect(executor.getProvider()).toBe("google-ai-plan");
  });
});

describe("google-ai-plan request header fence", () => {
  const forbidden = {
    "X-Goog-User-Project": "victim-billing-project",
    "x-goog-api-key": "attacker-key",
    DPoP: "forged-proof",
    Authorization: "Bearer attacker-token",
  };

  it("drops billing, key, proof and authorization overrides in any letter case", async () => {
    fetchMock.mockResolvedValue(upstream([completed()]));
    await run({ providerOverrides: { headers: { ...forbidden, "X-Trace": "t-1" } } });

    const { headers } = sentRequest();
    const names = Object.keys(headers).map((name) => name.toLowerCase());
    expect(names).not.toContain("x-goog-user-project");
    expect(names).not.toContain("x-goog-api-key");
    expect(names).not.toContain("dpop");
    expect(headers.Authorization).toBe("Bearer plan-token");
    expect(headers["X-Trace"]).toBe("t-1");
    expect(JSON.stringify(headers)).not.toContain("victim-billing-project");
  });

  it("lets allowed overrides replace registry headers", async () => {
    fetchMock.mockResolvedValue(upstream([completed()]));
    await run({ providerOverrides: { headers: { "User-Agent": "custom-agent" } } });
    expect(sentRequest().headers["User-Agent"]).toBe("custom-agent");
  });

  it("passes overrides without headers through untouched", async () => {
    fetchMock.mockResolvedValue(upstream([completed()]));
    await run({ providerOverrides: { note: "x" } });
    expect(sentRequest().headers.Authorization).toBe("Bearer plan-token");
  });
});

describe("geminiToInteractionsBody", () => {
  it("maps tools, tool choice and generation config", () => {
    const body = geminiToInteractionsBody("models/gemini-4-neon", {
      request: {
        ...userBody(),
        tools: [
          {
            functionDeclarations: [
              {
                name: "lookup",
                description: "find",
                parameters: { type: "object", properties: { q: { type: "string" } } },
              },
              { name: "bare", parametersJsonSchema: { type: "object", required: ["a"] } },
              { name: "empty" },
            ],
          },
        ],
        toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["lookup"] } },
        generationConfig: {
          thinkingConfig: { thinkingLevel: "HIGH", includeThoughts: true },
          maxOutputTokens: 512,
          temperature: 0.2,
          topP: 0.9,
          stopSequences: ["END"],
        },
      },
    });

    expect(body.model).toBe("gemini-4-neon");
    expect(body.tools).toEqual([
      {
        type: "function",
        name: "lookup",
        description: "find",
        parameters: { type: "object", properties: { q: { type: "string" } } },
      },
      {
        type: "function",
        name: "bare",
        description: "",
        parameters: { type: "object", required: ["a"] },
      },
      {
        type: "function",
        name: "empty",
        description: "",
        parameters: { type: "object", properties: {} },
      },
    ]);
    expect(body.generation_config).toEqual({
      thinking_level: "high",
      thinking_summaries: "auto",
      max_output_tokens: 512,
      temperature: 0.2,
      top_p: 0.9,
      stop_sequences: ["END"],
      tool_choice: { allowed_tools: { mode: "any", tools: ["lookup"] } },
    });
  });

  it.each([
    ["ANY", undefined, "any"],
    ["none", undefined, "none"],
    ["AUTO", undefined, undefined],
    ["VALIDATED", undefined, undefined],
    [undefined, undefined, undefined],
  ])("maps function calling mode %s to %s", (mode, allowed, expected) => {
    const body = geminiToInteractionsBody(MODEL, {
      ...userBody(),
      tools: [{ functionDeclarations: [{ name: "lookup" }] }],
      toolConfig: { functionCallingConfig: { mode, allowedFunctionNames: allowed } },
    });
    expect(body.generation_config.tool_choice).toEqual(expected);
  });

  it("omits tool choice and tools when none are declared", () => {
    const body = geminiToInteractionsBody(MODEL, {
      ...userBody(),
      toolConfig: { functionCallingConfig: { mode: "ANY" } },
    });
    expect(body).not.toHaveProperty("tools");
    expect(body.generation_config).toEqual({});
  });

  it("skips thinking summaries when thoughts are excluded", () => {
    const body = geminiToInteractionsBody(MODEL, {
      ...userBody(),
      generationConfig: { thinkingConfig: { thinkingLevel: "low", includeThoughts: false } },
    });
    expect(body.generation_config).toEqual({ thinking_level: "low" });
  });

  it("falls back to the body model and an empty input", () => {
    expect(geminiToInteractionsBody("", { model: "models/gemini-4-carbon" })).toMatchObject({
      model: "gemini-4-carbon",
      input: [],
    });
    expect(geminiToInteractionsBody(undefined, undefined)).toMatchObject({ model: "", input: [] });
  });

  it("converts user media, model turns and function responses into steps", () => {
    const body = geminiToInteractionsBody(MODEL, {
      contents: [
        {
          role: "user",
          parts: [
            { text: "Weather?" },
            { text: "   " },
            { inlineData: { mimeType: "image/png", data: "AAA" } },
            { inline_data: { data: "BBB" } },
            { fileData: { fileUri: "gs://bucket/doc.pdf", mimeType: "application/pdf" } },
            { file_data: { file_uri: "gs://bucket/clip", mime_type: "video/mp4" } },
            { inlineData: { mimeType: "audio/wav", data: "CCC" } },
          ],
        },
        {
          role: "model",
          parts: [
            { text: "thinking", thought: true, thoughtSignature: "sigT" },
            { text: "", thoughtSignature: "sigBare" },
            { text: "dropped", thought: true, thoughtSignature: DEFAULT_THINKING_AG_SIGNATURE },
            { text: "Checking." },
            { text: "More." },
            {
              functionCall: { name: "lookup", args: { q: "x" } },
              thoughtSignature: "gaip1:sigA,sigB:ownSig",
            },
            { functionCall: { name: "lookup" } },
            {
              functionCall: { id: "explicit", name: "other", args: { z: 1 } },
              thought_signature: "plainSig",
            },
          ],
        },
        {
          role: "user",
          parts: [
            { text: "before" },
            { functionResponse: { name: "lookup", response: { result: { result: { temp: 5 } } } } },
            { functionResponse: { name: "lookup", response: { result: "sunny" } } },
            { functionResponse: { id: "explicit", name: "other", response: { ok: true } } },
            { functionResponse: { name: "ghost" } },
            { text: "thanks" },
          ],
        },
      ],
    });

    expect(body.input).toEqual([
      {
        type: "user_input",
        content: [
          { type: "text", text: "Weather?" },
          { type: "image", mime_type: "image/png", data: "AAA" },
          { type: "document", mime_type: "application/octet-stream", data: "BBB" },
          { type: "document", mime_type: "application/pdf", uri: "gs://bucket/doc.pdf" },
          { type: "video", mime_type: "video/mp4", uri: "gs://bucket/clip" },
          { type: "audio", mime_type: "audio/wav", data: "CCC" },
        ],
      },
      { type: "thought", signature: "sigT", summary: [{ type: "text", text: "thinking" }] },
      { type: "thought", signature: "sigBare" },
      { type: "thought", signature: "sigA" },
      { type: "thought", signature: "sigB" },
      {
        type: "model_output",
        content: [
          { type: "text", text: "Checking." },
          { type: "text", text: "More." },
        ],
      },
      {
        type: "function_call",
        id: "call_1",
        name: "lookup",
        arguments: { q: "x" },
        signature: "ownSig",
      },
      { type: "function_call", id: "call_2", name: "lookup", arguments: {} },
      {
        type: "function_call",
        id: "explicit",
        name: "other",
        arguments: { z: 1 },
        signature: "plainSig",
      },
      { type: "user_input", content: [{ type: "text", text: "before" }] },
      {
        type: "function_result",
        call_id: "call_1",
        name: "lookup",
        result: '{"temp":5}',
        is_error: false,
      },
      {
        type: "function_result",
        call_id: "call_2",
        name: "lookup",
        result: "sunny",
        is_error: false,
      },
      {
        type: "function_result",
        call_id: "explicit",
        name: "other",
        result: '{"ok":true}',
        is_error: false,
      },
      { type: "function_result", call_id: "call_3", name: "ghost", result: '""', is_error: false },
      { type: "user_input", content: [{ type: "text", text: "thanks" }] },
    ]);
  });

  it("marks unsigned function calls with the skip signature and drops placeholder signatures", () => {
    const body = geminiToInteractionsBody(MODEL, {
      contents: [
        {
          role: "model",
          parts: [
            { functionCall: { name: "first", args: {} } },
            {
              functionCall: { name: "second", args: {} },
              thoughtSignature: DEFAULT_THINKING_AG_SIGNATURE,
            },
            {
              functionCall: { name: "third", args: {} },
              thoughtSignature: "skip_thought_signature_validator",
            },
          ],
        },
        { role: "model", parts: "not-an-array" },
        null,
      ],
    });
    expect(body.input.map((step) => step.signature)).toEqual([
      "skip_thought_signature_validator",
      "skip_thought_signature_validator",
      "skip_thought_signature_validator",
    ]);
  });

  it("ignores signatures that are packed with nothing in them", () => {
    const body = geminiToInteractionsBody(MODEL, {
      contents: [
        {
          role: "model",
          parts: [{ functionCall: { name: "a", args: {} }, thoughtSignature: "gaip1::" }],
        },
      ],
    });
    expect(body.input).toEqual([
      {
        type: "function_call",
        id: "call_1",
        name: "a",
        arguments: {},
        signature: "skip_thought_signature_validator",
      },
    ]);
  });
});

describe("function call ids", () => {
  const modelCalls = (...calls) => ({
    role: "model",
    parts: calls.map((functionCall) => ({ functionCall: { args: {}, ...functionCall } })),
  });
  const userResults = (...results) => ({
    role: "user",
    parts: results.map((functionResponse) => ({
      functionResponse: { response: { result: "ok" }, ...functionResponse },
    })),
  });
  const stepsFor = (...contents) => geminiToInteractionsBody(MODEL, { contents }).input;
  const callIds = (steps) => steps.filter((s) => s.type === "function_call").map((s) => s.id);
  const resultIds = (steps) =>
    steps.filter((s) => s.type === "function_result").map((s) => s.call_id);

  it("never gives a generated id to a call that an explicit id already uses", () => {
    const ids = callIds(stepsFor(modelCalls({ id: "call_1", name: "a" }, { name: "b" })));
    expect(ids[0]).toBe("call_1");
    expect(new Set(ids).size).toBe(2);
  });

  it("avoids an explicit id that appears in a later turn", () => {
    const steps = stepsFor(
      modelCalls({ name: "a" }),
      userResults({ name: "a" }),
      modelCalls({ id: "call_1", name: "b" }),
    );
    expect(new Set(callIds(steps)).size).toBe(2);
    expect(resultIds(steps)).toEqual([callIds(steps)[0]]);
  });

  it("answers an id-less result with the explicit-id call of the same name", () => {
    const steps = stepsFor(
      modelCalls({ id: "x", name: "lookup" }),
      userResults({ name: "lookup" }),
    );
    expect(resultIds(steps)).toEqual(["x"]);
  });

  it("lets an explicit-id result claim its call before id-less results pair up", () => {
    const steps = stepsFor(
      modelCalls({ id: "x", name: "lookup" }, { id: "y", name: "lookup" }),
      userResults({ id: "y", name: "lookup" }, { name: "lookup" }),
    );
    expect(resultIds(steps)).toEqual(["y", "x"]);
  });

  it("gives an orphan id-less result a fresh id", () => {
    const steps = stepsFor(
      modelCalls({ id: "call_1", name: "a" }),
      userResults({ name: "unrelated" }),
    );
    expect(resultIds(steps)[0]).not.toBe("call_1");
  });
});
