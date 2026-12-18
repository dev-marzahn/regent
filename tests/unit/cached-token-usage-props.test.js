import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import {
  canonicalizeUsage,
  extractUsage,
  filterUsageForFormat,
  mergeUsage,
} from "../../open-sse/utils/usageTracking.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { calculateCostFromTokens } from "../../open-sse/providers/pricing.js";
import { buildUsage, toOpenAIUsage } from "../../open-sse/translator/concerns/usage.js";

const tokenArb = fc.integer({ min: 0, max: 100_000 });

describe("canonicalizeUsage properties", () => {
  it("folds Claude exclusive cache into an inclusive prompt and is idempotent", async () => {
    await fc.assert(
      fc.property(
        tokenArb,
        tokenArb,
        tokenArb,
        tokenArb,
        (input, completion, cacheRead, cacheCreate) => {
          const once = canonicalizeUsage({
            prompt_tokens: input,
            completion_tokens: completion,
            cache_read_input_tokens: cacheRead,
            cache_creation_input_tokens: cacheCreate,
          });
          expect(once.prompt_tokens).toBe(input + cacheRead + cacheCreate);
          expect(once.cached_tokens).toBe(cacheRead);
          expect(once.cache_creation_input_tokens).toBe(cacheCreate);
          expect(once.completion_tokens).toBe(completion);
          expect(once.cached_tokens).toBeLessThanOrEqual(once.prompt_tokens);
          expect(canonicalizeUsage(once)).toEqual(once);

          const firstWrite = canonicalizeUsage({
            prompt_tokens: input,
            completion_tokens: completion,
            cache_creation_input_tokens: cacheCreate,
          });
          expect(firstWrite.prompt_tokens).toBe(input + cacheCreate);
          expect(firstWrite.cached_tokens).toBe(0);
          expect(firstWrite.cache_creation_input_tokens).toBe(cacheCreate);
        },
      ),
    );
  });

  it("passes through OpenAI and Gemini inclusive prompts without double-counting", async () => {
    await fc.assert(
      fc.property(
        tokenArb,
        tokenArb,
        tokenArb,
        tokenArb,
        (uncached, cached, completion, reasoning) => {
          const prompt = uncached + cached;
          const out = canonicalizeUsage({
            prompt_tokens: prompt,
            completion_tokens: completion,
            cached_tokens: cached,
            reasoning_tokens: reasoning,
          });
          expect(out.prompt_tokens).toBe(prompt);
          expect(out.cached_tokens).toBe(cached);
          expect(out.cache_creation_input_tokens).toBe(0);
          if (reasoning > 0) expect(out.reasoning_tokens).toBe(reasoning);
          else expect(out.reasoning_tokens).toBeUndefined();
          expect(canonicalizeUsage(out)).toEqual(out);
        },
      ),
    );
  });

  it("reads cached_tokens from the nested buildUsage() shape and returns null on non-object input", () => {
    const out = canonicalizeUsage(
      buildUsage({ promptTokens: 330, completionTokens: 50, totalTokens: 380, cachedTokens: 200 }),
    );
    expect(out.prompt_tokens).toBe(330);
    expect(out.cached_tokens).toBe(200);
    expect(canonicalizeUsage(null)).toBeNull();
    expect(canonicalizeUsage(undefined)).toBeNull();
  });
});

describe("calculateCostFromTokens properties", () => {
  const pricing = { input: 3, output: 15, cached: 0.3, cache_creation: 3.75 };

  it("prices cached and cache_creation as subsets of an inclusive prompt, never negative", async () => {
    await fc.assert(
      fc.property(
        tokenArb,
        tokenArb,
        tokenArb,
        tokenArb,
        (prompt, completion, cached, cacheCreation) => {
          const cost = calculateCostFromTokens(
            {
              prompt_tokens: prompt,
              completion_tokens: completion,
              cached_tokens: cached,
              cache_creation_input_tokens: cacheCreation,
            },
            pricing,
          );
          expect(cost).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(cost)).toBe(true);

          const plainCost = calculateCostFromTokens(
            { prompt_tokens: prompt, completion_tokens: completion },
            pricing,
          );
          const zeroCacheCost = calculateCostFromTokens(
            {
              prompt_tokens: prompt,
              completion_tokens: completion,
              cached_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            pricing,
          );
          expect(zeroCacheCost).toBeCloseTo(plainCost, 12);
        },
      ),
    );
  });

  it("charges exact non-cached, cached, cache_creation, and output shares on a known fixture", () => {
    const cost = calculateCostFromTokens(
      {
        prompt_tokens: 330,
        completion_tokens: 50,
        cached_tokens: 200,
        cache_creation_input_tokens: 30,
      },
      pricing,
    );
    expect(cost).toBeCloseTo(0.0012225, 12);

    const clamped = calculateCostFromTokens(
      {
        prompt_tokens: 100,
        completion_tokens: 0,
        cached_tokens: 80,
        cache_creation_input_tokens: 40,
      },
      pricing,
    );
    expect(clamped).toBeCloseTo(0.000174, 12);
  });
});

describe("Anthropic streaming usage merge properties", () => {
  it("merges message_start cache with message_delta output and resists NaN poisoning", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        (input, output, cacheRead, cacheCreate) => {
          const start = extractUsage({
            type: "message_start",
            message: {
              usage: {
                input_tokens: input,
                output_tokens: 1,
                cache_read_input_tokens: cacheRead,
                cache_creation_input_tokens: cacheCreate,
              },
            },
          });
          const delta = extractUsage({ type: "message_delta", usage: { output_tokens: output } });
          const merged = mergeUsage(start, delta);
          const canon = canonicalizeUsage(merged);
          expect(canon.prompt_tokens).toBe(input + cacheRead + cacheCreate);
          expect(canon.cached_tokens).toBe(cacheRead);
          expect(canon.cache_creation_input_tokens).toBe(cacheCreate);
          expect(canon.completion_tokens).toBe(output);

          const afterBad = mergeUsage(merged, {
            prompt_tokens: NaN,
            completion_tokens: output + 1,
          });
          expect(afterBad.prompt_tokens).toBe(input);
          expect(afterBad.completion_tokens).toBe(output + 1);
        },
      ),
    );
  });

  it("handles cache-bearing message_delta with and without non-cached input_tokens", () => {
    const start = extractUsage({
      type: "message_start",
      message: { usage: { input_tokens: 5000, output_tokens: 1 } },
    });
    const deltaNoInput = extractUsage({
      type: "message_delta",
      usage: { output_tokens: 200, cache_read_input_tokens: 4000 },
    });
    expect(canonicalizeUsage(mergeUsage(start, deltaNoInput))).toMatchObject({
      prompt_tokens: 9000,
      cached_tokens: 4000,
      completion_tokens: 200,
    });

    const deltaWithInput = extractUsage({
      type: "message_delta",
      usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 4000 },
    });
    expect(canonicalizeUsage(mergeUsage(start, deltaWithInput))).toMatchObject({
      prompt_tokens: 5000,
      cached_tokens: 4000,
    });
  });

  it("passes through Kiro input/output and optional cache fields in toOpenAIUsage", () => {
    const plain = toOpenAIUsage({ inputTokens: 100, outputTokens: 50 }, "kiro");
    expect(plain).toMatchObject({ prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 });
    expect(plain.prompt_tokens_details).toBeUndefined();

    const cached = toOpenAIUsage(
      {
        inputTokens: 500,
        outputTokens: 100,
        cache_read_input_tokens: 200,
        cache_creation_input_tokens: 50,
      },
      "kiro",
    );
    expect(cached.prompt_tokens_details).toEqual({ cached_tokens: 200, cache_creation_tokens: 50 });
  });

  it("extracts cached and reasoning usage from Gemini, OpenAI, Responses, and credit/cost payloads", () => {
    const geminiExtracted = extractUsage({
      usageMetadata: {
        promptTokenCount: 500,
        candidatesTokenCount: 80,
        cachedContentTokenCount: 120,
        thoughtsTokenCount: 40,
      },
    });
    expect(canonicalizeUsage(geminiExtracted)).toMatchObject({
      prompt_tokens: 500,
      completion_tokens: 120,
      cached_tokens: 120,
      reasoning_tokens: 40,
    });

    const openaiExtracted = extractUsage({
      usage: {
        prompt_tokens: 400,
        completion_tokens: 60,
        prompt_tokens_details: { cached_tokens: 150 },
        completion_tokens_details: { reasoning_tokens: 20 },
      },
    });
    expect(canonicalizeUsage(openaiExtracted)).toMatchObject({
      prompt_tokens: 400,
      completion_tokens: 60,
      cached_tokens: 150,
      reasoning_tokens: 20,
    });

    const responsesExtracted = extractUsage({
      type: "response.completed",
      response: {
        usage: {
          input_tokens: 300,
          output_tokens: 40,
          input_tokens_details: { cached_tokens: 100 },
          output_tokens_details: { reasoning_tokens: 10 },
        },
      },
    });
    expect(canonicalizeUsage(responsesExtracted)).toMatchObject({
      prompt_tokens: 300,
      completion_tokens: 40,
      cached_tokens: 100,
      reasoning_tokens: 10,
    });
    expect(
      extractUsage({
        usage: { prompt_tokens: 10, completion_tokens: 5, credits: 2, cost: 0.005 },
      }),
    ).toMatchObject({ prompt_tokens: 10, completion_tokens: 5, credits: 2, cost_usd: 0.005 });
    expect(extractUsage(null)).toBeNull();
  });

  it("filters internal cost fields by client format in filterUsageForFormat", () => {
    expect(filterUsageForFormat(null, FORMATS.OPENAI)).toBeNull();
    expect(
      filterUsageForFormat(
        { promptTokenCount: 10, candidatesTokenCount: 5, cost_usd: 0.01 },
        FORMATS.GEMINI_CLI,
      ),
    ).toEqual({ promptTokenCount: 10, candidatesTokenCount: 5 });
    expect(
      filterUsageForFormat(
        { input_tokens: 10, output_tokens: 5, cost_usd: 0.01 },
        FORMATS.OPENAI_RESPONSE,
      ),
    ).toEqual({ input_tokens: 10, output_tokens: 5 });
  });

  it("returns the non-null operand when mergeUsage receives null", () => {
    expect(mergeUsage(null, { prompt_tokens: 10, completion_tokens: 5 })).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 5,
    });
    expect(mergeUsage({ prompt_tokens: 10, completion_tokens: 5 }, null)).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 5,
    });
  });
});
