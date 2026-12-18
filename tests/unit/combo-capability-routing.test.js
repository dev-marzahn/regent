import { describe, expect, it } from "vite-plus/test";
import {
  detectRequiredCapabilities,
  reorderByCapabilities,
} from "../../open-sse/services/combo.js";

describe("detectRequiredCapabilities", () => {
  it("returns empty set for text-only requests", () => {
    expect(detectRequiredCapabilities({ messages: [{ role: "user", content: "hi" }] }).size).toBe(
      0,
    );
  });

  it.each([
    [
      "openai image_url",
      { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] }] },
      "vision",
    ],
    [
      "openai file pdf",
      {
        messages: [
          {
            role: "user",
            content: [{ type: "file", file: { file_data: "data:application/pdf;base64,x" } }],
          },
        ],
      },
      "pdf",
    ],
    [
      "gemini inlineData image",
      {
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "x" } }] }],
      },
      "vision",
    ],
    [
      "antigravity request.contents image",
      {
        request: {
          contents: [
            { role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: "x" } }] },
          ],
        },
      },
      "vision",
    ],
    [
      "responses input_image",
      { input: [{ role: "user", content: [{ type: "input_image", image_url: "x" }] }] },
      "vision",
    ],
  ])("detects %s as %s", (_label, body, capability) => {
    expect(detectRequiredCapabilities(body).has(capability)).toBe(true);
  });
});

describe("reorderByCapabilities", () => {
  it("returns the same array when no capability is required or only one model exists", () => {
    const pair = ["a/x", "b/y"];
    expect(reorderByCapabilities(pair, new Set())).toBe(pair);
    const single = ["a/x"];
    expect(reorderByCapabilities(single, new Set(["vision"]))).toBe(single);
  });

  it("floats capable models to the front while keeping fallbacks and preserving order on no match", () => {
    const mixed = ["deepseek/deepseek-chat", "anthropic/claude-sonnet-4.6"];
    expect(reorderByCapabilities(mixed, new Set(["vision"]))).toEqual([
      "anthropic/claude-sonnet-4.6",
      "deepseek/deepseek-chat",
    ]);

    const noneCapable = ["deepseek/deepseek-chat", "deepseek/deepseek-reasoner"];
    expect(reorderByCapabilities(noneCapable, new Set(["vision"]))).toEqual(noneCapable);
  });
});
