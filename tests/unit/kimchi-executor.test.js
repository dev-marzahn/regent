import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import KimchiExecutor from "../../open-sse/executors/kimchi.js";
import kimchiEntry from "../../open-sse/providers/registry/kimchi.js";
import { normalizeKimchiModel } from "../../open-sse/services/kimchiModels.js";

describe("kimchi registry entry", () => {
  it("registers kimchi as a freeTier OpenAI-compatible provider with Bearer auth and passthrough models", () => {
    expect(kimchiEntry.id).toBe("kimchi");
    expect(kimchiEntry.category).toBe("freeTier");
    expect(kimchiEntry.transport.baseUrl).toBe("https://llm.kimchi.dev/openai/v1/chat/completions");
    expect(typeof kimchiEntry.transport.headers["User-Agent"]).toBe("string");
    expect(kimchiEntry.transport.headers["User-Agent"].length).toBeGreaterThan(0);
    expect(kimchiEntry.transport.auth).toEqual({
      combined: true,
      header: "Authorization",
      scheme: "bearer",
    });
    expect(kimchiEntry.passthroughModels).toBe(true);
    const ids = kimchiEntry.models.map((m) => m.id);
    expect(ids).toEqual(
      expect.arrayContaining(["kimi-k2.7", "minimax-m3", "nemotron-3-ultra-fp4"]),
    );
    expect(ids.length).toBeGreaterThanOrEqual(5);
  });
});

describe("KimchiExecutor.transformRequest", () => {
  const executor = new KimchiExecutor();

  it("strips assistant reasoning_content longer than 8 chars and preserves placeholders up to 8 chars", async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 8 }),
        fc.string({ minLength: 9, maxLength: 200 }),
        (placeholder, longReasoning) => {
          const out = executor.transformRequest(
            "kimi-k2.7",
            {
              messages: [
                { role: "user", content: "q1" },
                { role: "assistant", content: "a1", reasoning_content: longReasoning },
                { role: "user", content: "q2" },
                { role: "assistant", content: "a2", reasoning_content: placeholder },
              ],
            },
            false,
            {},
          );
          expect(out.messages[1].reasoning_content).toBeUndefined();
          expect(out.messages[1].content).toBe("a1");
          expect(out.messages[3].reasoning_content).toBe(placeholder);
          expect(out.messages[3].content).toBe("a2");
        },
      ),
    );
  });

  it("leaves non-assistant messages, assistant messages without reasoning_content, and missing messages intact", () => {
    const out = executor.transformRequest(
      "kimi-k2.7",
      {
        messages: [
          { role: "system", content: "be helpful" },
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
        ],
      },
      false,
      {},
    );
    expect(out.messages[0]).toEqual({ role: "system", content: "be helpful" });
    expect(out.messages[1]).toEqual({ role: "user", content: "hi" });
    expect(out.messages[2]).toEqual({ role: "assistant", content: "hello" });

    expect(() => executor.transformRequest("kimi-k2.7", {}, false, {})).not.toThrow();
    expect(() =>
      executor.transformRequest("kimi-k2.7", { messages: null }, false, {}),
    ).not.toThrow();
    expect(() => executor.transformRequest("kimi-k2.7", { messages: [] }, false, {})).not.toThrow();
  });
});

describe("normalizeKimchiModel", () => {
  it("maps Kimchi metadata, falls back to slug when display_name is empty, and rejects invalid entries", () => {
    expect(
      normalizeKimchiModel({
        slug: "glm-5.2-fp8",
        display_name: "GLM 5.2",
        reasoning: true,
        limits: { context_window: 1048576, max_output_tokens: 1048576 },
      }),
    ).toMatchObject({
      id: "glm-5.2-fp8",
      name: "GLM 5.2",
      contextLength: 1048576,
      maxOutputTokens: 1048576,
      reasoning: true,
    });

    const fallback = normalizeKimchiModel({
      slug: "kimi-k2.7",
      display_name: "",
      reasoning: false,
      limits: {},
    });
    expect(fallback.name).toBe("kimi-k2.7");
    expect(fallback.contextLength).toBeUndefined();
    expect(fallback.reasoning).toBe(false);

    expect(normalizeKimchiModel(null)).toBeNull();
    expect(normalizeKimchiModel({})).toBeNull();
  });
});
