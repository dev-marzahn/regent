import { describe, expect, it } from "vite-plus/test";
import "../translator/registerAll.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import {
  captureThinking,
  applyThinking,
} from "../../open-sse/translator/concerns/thinkingUnified.js";
import { openaiToOpenAIResponsesRequest } from "../../open-sse/translator/request/openai-responses.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";

const CODEX_MODEL = "gpt-5.3-codex";
const CLAUDE_MODEL = "claude-opus-5";
const COMPAT_RESPONSES_PROVIDER = "openai-compatible-responses-test";

function runCodexPipeline(sourceFormat, body, model = CODEX_MODEL) {
  const translated = translateRequest(
    sourceFormat,
    FORMATS.OPENAI_RESPONSES,
    model,
    structuredClone(body),
    true,
    null,
    "codex",
  );
  const executor = new CodexExecutor();
  return executor.transformRequest(model, translated, true, {});
}

function runCompatResponsesPipeline(sourceFormat, body, model = CODEX_MODEL) {
  const translated = translateRequest(
    sourceFormat,
    FORMATS.OPENAI_RESPONSES,
    model,
    structuredClone(body),
    true,
    null,
    COMPAT_RESPONSES_PROVIDER,
  );
  return new DefaultExecutor(COMPAT_RESPONSES_PROVIDER).transformRequest(
    model,
    translated,
    true,
    {},
  );
}

describe("D1: explicit reasoning.summary and reasoning_summary reach Responses upstreams intact", () => {
  it.each(["detailed", "concise", "none"])(
    "preserves Responses reasoning.summary %s through translateRequest and CodexExecutor",
    (summary) => {
      const body = {
        model: CODEX_MODEL,
        input: [{ role: "user", content: "Explain why" }],
        reasoning: { effort: "high", summary },
      };

      const codexOut = runCodexPipeline(FORMATS.OPENAI_RESPONSES, body);
      expect(codexOut.reasoning).toEqual({ effort: "high", summary });

      const compatOut = runCompatResponsesPipeline(FORMATS.OPENAI_RESPONSES, body);
      expect(compatOut.reasoning).toEqual({ effort: "high", summary });
    },
  );

  it.each(["detailed", "concise"])(
    "preserves Chat reasoning_summary %s through translateRequest and CodexExecutor",
    (summary) => {
      const body = {
        model: CODEX_MODEL,
        messages: [{ role: "user", content: "Explain why" }],
        reasoning_effort: "high",
        reasoning_summary: summary,
      };

      const codexOut = runCodexPipeline(FORMATS.OPENAI, body);
      expect(codexOut.reasoning).toEqual({ effort: "high", summary });

      const compatOut = runCompatResponsesPipeline(FORMATS.OPENAI, body);
      expect(compatOut.reasoning).toEqual({ effort: "high", summary });
    },
  );

  it("defaults Chat reasoning_effort without reasoning_summary to auto on Responses upstreams", () => {
    const body = {
      model: CODEX_MODEL,
      messages: [{ role: "user", content: "Explain why" }],
      reasoning_effort: "high",
    };

    const codexOut = runCodexPipeline(FORMATS.OPENAI, body);
    expect(codexOut.reasoning).toEqual({ effort: "high", summary: "auto" });
  });
});

describe("D2: Claude thinking.display summarized maps to Responses reasoning.summary detailed", () => {
  it("maps adaptive thinking with output_config.effort and display summarized to detailed", () => {
    const body = {
      model: CODEX_MODEL,
      max_tokens: 4096,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
      messages: [{ role: "user", content: "Explain why" }],
    };

    const codexOut = runCodexPipeline(FORMATS.CLAUDE, body);
    expect(codexOut.reasoning).toEqual({ effort: "high", summary: "detailed" });

    const compatOut = runCompatResponsesPipeline(FORMATS.CLAUDE, body);
    expect(compatOut.reasoning).toEqual({ effort: "high", summary: "detailed" });
  });

  it("maps enabled budget thinking with display summarized to detailed", () => {
    const body = {
      model: CODEX_MODEL,
      max_tokens: 4096,
      thinking: {
        type: "enabled",
        budget_tokens: 8192,
        display: "summarized",
      },
      messages: [{ role: "user", content: "Explain why" }],
    };

    const codexOut = runCodexPipeline(FORMATS.CLAUDE, body);
    expect(codexOut.reasoning).toEqual({ effort: "medium", summary: "detailed" });
  });
});

describe("D3: Claude thinking.display omitted drops reasoning.summary while keeping effort", () => {
  it("omits reasoning.summary through translator and CodexExecutor and in serialized JSON", () => {
    const body = {
      model: CODEX_MODEL,
      max_tokens: 4096,
      thinking: { type: "adaptive", display: "omitted" },
      output_config: { effort: "high" },
      messages: [{ role: "user", content: "Explain why" }],
    };

    const codexOut = runCodexPipeline(FORMATS.CLAUDE, body);
    expect(codexOut.reasoning).toEqual({ effort: "high" });
    expect("summary" in codexOut.reasoning).toBe(false);
    expect("_omitReasoningSummary" in codexOut).toBe(false);
    expect(JSON.parse(JSON.stringify(codexOut)).reasoning).toEqual({ effort: "high" });

    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI_RESPONSES,
      CODEX_MODEL,
      structuredClone(body),
      true,
      null,
      "codex",
    );
    const clonedOut = new CodexExecutor().transformRequest(
      CODEX_MODEL,
      structuredClone(translated),
      true,
      {},
    );
    expect(clonedOut.reasoning).toEqual({ effort: "high" });
    expect("summary" in clonedOut.reasoning).toBe(false);
    expect("_omitReasoningSummary" in clonedOut).toBe(false);

    const compatOut = runCompatResponsesPipeline(FORMATS.CLAUDE, body);
    expect(compatOut.reasoning).toEqual({ effort: "high" });
    expect("summary" in compatOut.reasoning).toBe(false);
    expect("_omitReasoningSummary" in compatOut).toBe(false);
    expect(JSON.parse(JSON.stringify(compatOut)).reasoning).toEqual({ effort: "high" });
  });
});

describe("D4: Claude without thinking.display defaults to reasoning.summary auto", () => {
  it("emits reasoning.summary auto through translator and CodexExecutor", () => {
    const body = {
      model: CODEX_MODEL,
      max_tokens: 4096,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      messages: [{ role: "user", content: "Explain why" }],
    };

    const codexOut = runCodexPipeline(FORMATS.CLAUDE, body);
    expect(codexOut.reasoning).toEqual({ effort: "high", summary: "auto" });

    const compatOut = runCompatResponsesPipeline(FORMATS.CLAUDE, body);
    expect(compatOut.reasoning).toEqual({ effort: "high", summary: "auto" });
  });
  it("defaults summary to auto in CodexExecutor for passthrough reasoning without summary", () => {
    const out = new CodexExecutor().transformRequest(
      CODEX_MODEL,
      {
        model: CODEX_MODEL,
        input: [{ role: "user", content: "Explain why" }],
        reasoning: { effort: "high" },
      },
      true,
      {},
    );
    expect(out.reasoning).toEqual({ effort: "high", summary: "auto" });

    const liteOut = new CodexExecutor().transformRequest(
      "gpt-6-sol",
      {
        model: "gpt-6-sol",
        input: [{ role: "user", content: "Explain why" }],
        reasoning: { effort: "high" },
      },
      true,
      {},
    );
    expect(liteOut.reasoning).toEqual({ effort: "high", context: "all_turns" });
  });
});

describe("D5: Responses/OpenAI routed to Claude keeps summarized display for non-none summary", () => {
  it.each(["detailed", "concise", "auto"])(
    "maps Responses reasoning.summary %s to Claude thinking.display summarized",
    (summary) => {
      const out = translateRequest(
        FORMATS.OPENAI_RESPONSES,
        FORMATS.CLAUDE,
        CLAUDE_MODEL,
        {
          model: CLAUDE_MODEL,
          input: [{ role: "user", content: "Explain why" }],
          reasoning: { effort: "high", summary },
        },
        true,
        null,
        "claude",
      );
      expect(out.thinking?.display).toBe("summarized");
    },
  );

  it("leaves Claude thinking.display unset when Responses reasoning.summary is none", () => {
    const out = translateRequest(
      FORMATS.OPENAI_RESPONSES,
      FORMATS.CLAUDE,
      CLAUDE_MODEL,
      {
        model: CLAUDE_MODEL,
        input: [{ role: "user", content: "Explain why" }],
        reasoning: { effort: "high", summary: "none" },
      },
      true,
      null,
      "claude",
    );
    expect(out.thinking?.display).toBeUndefined();
  });

  it("leaves Claude thinking.display unset when Chat reasoning_summary is none", () => {
    const out = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      CLAUDE_MODEL,
      {
        model: CLAUDE_MODEL,
        messages: [{ role: "user", content: "Explain why" }],
        reasoning_effort: "high",
        reasoning_summary: "none",
      },
      true,
      null,
      "claude",
    );
    expect(out.thinking?.display).toBeUndefined();
  });
});

describe("fail-open handling for odd summary and display values", () => {
  it("falls back to auto when reasoning.summary or reasoning_summary is non-string", () => {
    const badNested = {
      model: CODEX_MODEL,
      input: [{ role: "user", content: "hi" }],
      reasoning: { effort: "high", summary: 123 },
    };
    expect(runCodexPipeline(FORMATS.OPENAI_RESPONSES, badNested).reasoning).toEqual({
      effort: "high",
      summary: "auto",
    });

    const badFlat = {
      model: CODEX_MODEL,
      messages: [{ role: "user", content: "hi" }],
      reasoning_effort: "high",
      reasoning_summary: { invalid: true },
    };
    expect(runCodexPipeline(FORMATS.OPENAI, badFlat).reasoning).toEqual({
      effort: "high",
      summary: "auto",
    });
  });

  it("falls back to auto when Claude thinking.display is unknown or non-string", () => {
    for (const display of ["verbose", "", 42, null, {}]) {
      const body = {
        model: CODEX_MODEL,
        max_tokens: 4096,
        thinking: { type: "adaptive", display },
        output_config: { effort: "high" },
        messages: [{ role: "user", content: "hi" }],
      };
      expect(runCodexPipeline(FORMATS.CLAUDE, body).reasoning).toEqual({
        effort: "high",
        summary: "auto",
      });
    }
  });

  it("never throws on non-object reasoning or thinking fields in captureThinking", () => {
    expect(() => captureThinking(null)).not.toThrow();
    expect(() => captureThinking({ reasoning: "high", reasoning_effort: "high" })).not.toThrow();
    expect(() => captureThinking({ reasoning: ["bad"], reasoning_effort: "high" })).not.toThrow();
    expect(() => captureThinking({ thinking: "adaptive", reasoning_effort: "high" })).not.toThrow();
  });

  it("openaiToOpenAIResponsesRequest defaults summary to auto for reasoning_effort and preserves explicit reasoning_summary", () => {
    const plain = openaiToOpenAIResponsesRequest(
      CODEX_MODEL,
      { messages: [{ role: "user", content: "hi" }], reasoning_effort: "high" },
      true,
      null,
    );
    expect(plain.reasoning).toEqual({ effort: "high", summary: "auto" });

    const withSummary = openaiToOpenAIResponsesRequest(
      CODEX_MODEL,
      {
        messages: [{ role: "user", content: "hi" }],
        reasoning_effort: "high",
        reasoning_summary: "concise",
      },
      true,
      null,
    );
    expect(withSummary.reasoning).toEqual({ effort: "high", summary: "concise" });

    const withReasoningObj = openaiToOpenAIResponsesRequest(
      CODEX_MODEL,
      {
        messages: [{ role: "user", content: "hi" }],
        reasoning: { effort: "medium", summary: "detailed" },
        reasoning_effort: "high",
        reasoning_summary: "concise",
      },
      true,
      null,
    );
    expect(withReasoningObj.reasoning).toEqual({ effort: "high", summary: "detailed" });

    const withInvalidReasoning = openaiToOpenAIResponsesRequest(
      CODEX_MODEL,
      {
        messages: [{ role: "user", content: "hi" }],
        reasoning: ["invalid"],
        reasoning_effort: "high",
        reasoning_summary: 123,
      },
      true,
      null,
    );
    expect(withInvalidReasoning.reasoning).toEqual({ effort: "high", summary: "auto" });

    const noReasoning = openaiToOpenAIResponsesRequest(
      CODEX_MODEL,
      { messages: [{ role: "user", content: "hi" }] },
      true,
      null,
    );
    expect(noReasoning.reasoning).toBeUndefined();
  });

  it("applyThinking works when called directly without pre-captured intent and for openai-response alias", () => {
    const out = applyThinking(
      FORMATS.OPENAI_RESPONSES,
      CODEX_MODEL,
      { reasoning: { effort: "high", summary: "detailed" } },
      "codex",
    );
    expect(out.reasoning).toEqual({ effort: "high", summary: "detailed" });

    const aliasOut = applyThinking(
      "openai-response",
      CODEX_MODEL,
      { reasoning: { effort: "high", summary: "concise" } },
      "codex",
    );
    expect(aliasOut.reasoning).toEqual({ effort: "high", summary: "concise" });
  });
});
