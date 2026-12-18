import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import {
  normalizeGeminiContents,
  sanitizeFunctionResponsePayload,
} from "../../open-sse/translator/formats/gemini.js";
import { openaiToGeminiRequest } from "../../open-sse/translator/request/openai-to-gemini.js";

describe("normalizeGeminiContents properties", () => {
  const partArb = fc.oneof(
    fc.constant({ text: "hello" }),
    fc.constant({ thought: true, text: "thinking" }),
    fc.constant({ functionCall: { id: "call_1", name: "search", args: { q: "x" } } }),
  );
  const turnArb = fc.record({
    role: fc.constantFrom("user", "model"),
    parts: fc.array(partArb, { minLength: 1, maxLength: 3 }),
  });

  it("always starts and ends with user, alternates roles, and never mutates input", async () => {
    await fc.assert(
      fc.property(fc.array(turnArb, { minLength: 1, maxLength: 6 }), (contents) => {
        const snapshot = structuredClone(contents);
        const out = normalizeGeminiContents(contents);
        expect(contents).toEqual(snapshot);
        expect(out[0].role).toBe("user");
        expect(out.at(-1).role).toBe("user");
        for (let i = 1; i < out.length; i++) {
          expect(out[i].role).not.toBe(out[i - 1].role);
        }
      }),
    );
  });

  it("matches terminal functionCall parts with functionResponse parts, including fallback defaults", () => {
    const multiCall = normalizeGeminiContents([
      { role: "user", parts: [{ text: "run" }] },
      {
        role: "model",
        parts: [
          { text: "Executing..." },
          { functionCall: { id: "call_1", name: "fn_1" } },
          { functionCall: { id: "call_2", name: "fn_2" } },
        ],
      },
    ]);
    expect(multiCall[2].parts.map((p) => p.functionResponse.id)).toEqual(["call_1", "call_2"]);

    const unnamed = normalizeGeminiContents([
      { role: "user", parts: [{ text: "Go" }] },
      { role: "model", parts: [{ functionCall: {} }] },
    ]);
    expect(unnamed[2].parts[0]).toEqual({
      functionResponse: { name: "tool", response: { result: "Continue." } },
    });
    expect(normalizeGeminiContents([])).toEqual([]);
    expect(normalizeGeminiContents(null)).toEqual([]);
    expect(normalizeGeminiContents(undefined)).toEqual([]);
  });

  it("renames nested $ref keys to _ref in functionResponse payloads without mutating input", () => {
    const schemaResult = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $ref: "#/$defs/Config",
      $defs: { Config: { properties: { a: { $ref: "#/$defs/A" } } } },
      list: [{ $ref: "#/$defs/B" }, "plain", 5, null],
    };
    const sanitized = sanitizeFunctionResponsePayload(schemaResult);
    expect(sanitized.$ref).toBeUndefined();
    expect(sanitized._ref).toBe("#/$defs/Config");
    expect(sanitized.$defs.Config.properties.a._ref).toBe("#/$defs/A");
    expect(sanitized.list).toEqual([{ _ref: "#/$defs/B" }, "plain", 5, null]);
    expect(sanitizeFunctionResponsePayload("str")).toBe("str");
    expect(sanitizeFunctionResponsePayload(null)).toBeNull();

    const body = {
      messages: [
        { role: "user", content: "fetch it" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "webfetch", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: JSON.stringify(schemaResult) },
        { role: "user", content: "thanks" },
      ],
    };
    const out = openaiToGeminiRequest("gemini-3-flash", body, true);
    const frs = out.contents.flatMap((c) => c.parts).filter((p) => p.functionResponse);
    expect(frs).toHaveLength(1);
    expect(JSON.stringify(frs[0].functionResponse.response)).not.toContain('"$ref"');
    expect(frs[0].functionResponse.response.result._ref).toBe("#/$defs/Config");
  });
});

describe("openaiToGeminiRequest duplicate tool_call_id uniquification", () => {
  const pair = (id, name, args) => ({
    role: "assistant",
    tool_calls: [
      { id, type: "function", function: { name, arguments: JSON.stringify(args || {}) } },
    ],
  });
  const result = (id, content) => ({ role: "tool", tool_call_id: id, content });

  function extractCallsAndResponses(out) {
    const calls = [];
    const resps = [];
    for (const c of out.contents || []) {
      for (const p of c.parts || []) {
        if (p.functionCall) calls.push({ id: p.functionCall.id, name: p.functionCall.name });
        if (p.functionResponse)
          resps.push({
            id: p.functionResponse.id,
            name: p.functionResponse.name,
            response: p.functionResponse.response,
          });
      }
    }
    return { calls, resps };
  }

  it("emits globally unique functionCall ids with 1:1 matching functionResponse ids and keeps first occurrence untouched", async () => {
    const idArb = fc.constantFrom("call", "call-2", "call_a", "call_b");
    await fc.assert(
      fc.property(fc.array(idArb, { minLength: 1, maxLength: 5 }), (ids) => {
        const messages = ids.flatMap((id, idx) => [
          { role: "user", content: `step ${idx}` },
          pair(id, `tool_${idx}`, { step: idx }),
          result(id, `RESULT_${idx}`),
        ]);
        const out = openaiToGeminiRequest(
          "gemini-2.0-flash",
          { model: "gemini-2.0-flash", messages },
          false,
        );
        const { calls, resps } = extractCallsAndResponses(out);
        expect(calls).toHaveLength(ids.length);
        expect(new Set(calls.map((c) => c.id)).size).toBe(ids.length);
        expect(calls[0].id).toBe(ids[0]);
        expect(resps.map((r) => r.id)).toEqual(calls.map((c) => c.id));
        expect(resps.map((r) => r.name)).toEqual(calls.map((c) => c.name));
        for (let i = 0; i < ids.length; i++) {
          expect(JSON.stringify(resps[i].response)).toContain(`RESULT_${i}`);
        }
      }),
    );
  });

  it("uniquifies duplicate sibling tool_call_ids inside a single assistant turn", () => {
    const out = openaiToGeminiRequest(
      "gemini-2.0-flash",
      {
        model: "gemini-2.0-flash",
        messages: [
          {
            role: "assistant",
            tool_calls: [
              { id: "dup", type: "function", function: { name: "one", arguments: "{}" } },
              { id: "dup", type: "function", function: { name: "two", arguments: "{}" } },
            ],
          },
          result("dup", "1"),
          result("dup", "2"),
        ],
      },
      false,
    );
    const { calls, resps } = extractCallsAndResponses(out);
    expect(new Set(calls.map((c) => c.id)).size).toBe(2);
    expect(resps).toHaveLength(2);
  });
});
