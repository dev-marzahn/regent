import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

const { extractUsageFromResponse } = await import("../../open-sse/handlers/chatCore/requestDetail.js");

const USAGE_METADATA = {
  promptTokenCount: 1234,
  candidatesTokenCount: 56,
  cachedContentTokenCount: 78,
  thoughtsTokenCount: 90,
};

// Gemini thoughts are outside candidatesTokenCount; they are folded into
// completion_tokens so reasoning_tokens is a subset (billed once).
const EXPECTED = {
  prompt_tokens: 1234,
  completion_tokens: 56 + 90,
  cached_tokens: 78,
  reasoning_tokens: 90,
};

describe("#3260 non-streaming usage extraction for enveloped Gemini responses", () => {
  it("reads usageMetadata out of the antigravity { response } envelope", () => {
    expect(extractUsageFromResponse({ response: { usageMetadata: USAGE_METADATA } })).toEqual(EXPECTED);
  });

  it("still reads a top-level usageMetadata", () => {
    expect(extractUsageFromResponse({ usageMetadata: USAGE_METADATA })).toEqual(EXPECTED);
  });

  it("prefers the top-level metadata when both are present", () => {
    const enveloped = { ...USAGE_METADATA, promptTokenCount: 1 };
    const out = extractUsageFromResponse({
      usageMetadata: USAGE_METADATA,
      response: { usageMetadata: enveloped },
    });
    expect(out.prompt_tokens).toBe(1234);
  });

  it("leaves the OpenAI and Claude shapes alone", () => {
    expect(extractUsageFromResponse({ usage: { prompt_tokens: 10, completion_tokens: 2 } }))
      .toMatchObject({ prompt_tokens: 10, completion_tokens: 2 });
    expect(extractUsageFromResponse({ usage: { input_tokens: 10, output_tokens: 2 } }))
      .toMatchObject({ prompt_tokens: 10, completion_tokens: 2 });
  });

  it("returns null when there is no usage anywhere", () => {
    expect(extractUsageFromResponse({ response: { candidates: [] } })).toBeNull();
    expect(extractUsageFromResponse(null)).toBeNull();
  });
});
