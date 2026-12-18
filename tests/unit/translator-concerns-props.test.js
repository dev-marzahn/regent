import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import { injectCustomPrompt } from "../../open-sse/rtk/customPrompt.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { ROLE } from "../../open-sse/translator/schema/roles.js";
import { convertOpenAIContentToParts } from "../../open-sse/translator/formats/gemini.js";
import { openaiToClaudeRequest } from "../../open-sse/translator/request/openai-to-claude.js";
import {
  toOpenAIFinish,
  fromOpenAIFinish,
} from "../../open-sse/translator/concerns/finishReason.js";
import { detectRequiredCapabilities } from "../../open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter } from "../../open-sse/services/capacityAdapter.js";
import { stripUnsupportedModalities } from "../../open-sse/translator/concerns/modality.js";

const SEP = "\n\n";

describe("injectCustomPrompt", () => {
  it("is a no-op for empty or blank prompts and idempotent for non-empty prompts", () => {
    const emptyBody = { messages: [{ role: ROLE.USER, content: "hi" }] };
    expect(injectCustomPrompt(emptyBody, FORMATS.OPENAI, "")).toBe(false);
    expect(injectCustomPrompt(emptyBody, FORMATS.OPENAI, "   \n\t")).toBe(false);
    expect(injectCustomPrompt(emptyBody, FORMATS.OPENAI, undefined)).toBe(false);
    expect(emptyBody.messages).toEqual([{ role: ROLE.USER, content: "hi" }]);

    const created = { messages: [{ role: ROLE.USER, content: "hi" }] };
    injectCustomPrompt(created, FORMATS.OPENAI, "MY PROMPT");
    expect(created.messages[0]).toEqual({ role: ROLE.SYSTEM, content: "MY PROMPT" });

    const existing = { messages: [{ role: ROLE.SYSTEM, content: "hello" }] };
    injectCustomPrompt(existing, FORMATS.OPENAI, "MY PROMPT");
    injectCustomPrompt(existing, FORMATS.OPENAI, "MY PROMPT");
    expect(existing.messages[0].content).toBe(`hello${SEP}MY PROMPT`);
  });

  it.each([
    [
      FORMATS.OPENAI,
      {
        messages: [
          { role: ROLE.SYSTEM, content: "hello" },
          { role: ROLE.USER, content: "hi" },
        ],
      },
      (b) => b.messages[0].content,
      `hello${SEP}MY PROMPT`,
    ],
    [
      FORMATS.CLAUDE,
      { system: "hello", messages: [{ role: ROLE.USER, content: "hi" }] },
      (b) => b.system,
      `hello${SEP}MY PROMPT`,
    ],
    [
      FORMATS.GEMINI,
      { contents: [{ role: ROLE.USER, parts: [{ text: "hi" }] }] },
      (b) => b.systemInstruction,
      { parts: [{ text: "MY PROMPT" }] },
    ],
    [
      FORMATS.OPENAI_RESPONSES,
      { instructions: "hello", input: [] },
      (b) => b.instructions,
      `hello${SEP}MY PROMPT`,
    ],
  ])("places custom prompt in the %s system slot", (format, body, readSlot, expected) => {
    const clone = structuredClone(body);
    expect(injectCustomPrompt(clone, format, "MY PROMPT")).toBe(true);
    expect(readSlot(clone)).toEqual(expected);
  });
});

describe("file/document block routing", () => {
  const PDF_DATA = "data:application/pdf;base64,JVBERi0xLjE=";
  const PNG_DATA = "data:image/png;base64,iVBORw0KGgo=";

  it("maps data-URI file blocks to Gemini inlineData and ignores non-data-URI files", () => {
    const parts = convertOpenAIContentToParts([
      { type: "text", text: "read this" },
      { type: "file", file: { filename: "d.pdf", file_data: PDF_DATA } },
    ]);
    const inline = parts.find((p) => p.inlineData);
    expect(inline.inlineData).toEqual({ mime_type: "application/pdf", data: "JVBERi0xLjE=" });

    const ignored = convertOpenAIContentToParts([
      { type: "file", file: { filename: "d.pdf", file_data: "https://x/d.pdf" } },
    ]);
    expect(ignored.some((p) => p.inlineData)).toBe(false);
  });

  it("maps PDF file blocks to Claude document blocks and drops non-PDF file blocks", () => {
    const pdfOut = openaiToClaudeRequest(
      "claude-x",
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "read" },
              { type: "file", file: { filename: "d.pdf", file_data: PDF_DATA } },
            ],
          },
        ],
      },
      false,
    );
    expect(pdfOut.messages[0].content.find((b) => b.type === "document")?.source.media_type).toBe(
      "application/pdf",
    );

    const pngOut = openaiToClaudeRequest(
      "claude-x",
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "read" },
              { type: "file", file: { filename: "i.png", file_data: PNG_DATA } },
            ],
          },
        ],
      },
      false,
    );
    expect(pngOut.messages[0].content.some((b) => b.type === "document")).toBe(false);
  });
});

describe("finishReason translation", () => {
  it("round-trips known Claude finish reasons and defaults unknown reasons to stop on gemini, ollama, and claude", async () => {
    const unknownArb = fc
      .string({ minLength: 1, maxLength: 20 })
      .filter(
        (s) =>
          ![
            "SAFETY",
            "RECITATION",
            "BLOCKLIST",
            "PROHIBITED_CONTENT",
            "STOP",
            "MAX_TOKENS",
            "length",
            "max_tokens",
            "tool_calls",
            "end_turn",
            "tool_use",
            "stop_sequence",
            "refusal",
          ].includes(s),
      );

    await fc.assert(
      fc.property(
        fc.constantFrom("gemini", "ollama", "claude"),
        unknownArb,
        (provider, unknown) => {
          expect(toOpenAIFinish(unknown, provider)).toBe("stop");
        },
      ),
    );

    for (const openaiReason of ["stop", "length", "tool_calls", "content_filter"]) {
      expect(toOpenAIFinish(fromOpenAIFinish(openaiReason, "claude"), "claude")).toBe(openaiReason);
    }
  });

  it.each([
    ["gemini", "SAFETY", "content_filter"],
    ["gemini", "RECITATION", "content_filter"],
    ["gemini", "BLOCKLIST", "content_filter"],
    ["gemini", "PROHIBITED_CONTENT", "content_filter"],
    ["gemini", "MAX_TOKENS", "length"],
    ["ollama", "length", "length"],
    ["ollama", "max_tokens", "length"],
    ["ollama", "tool_calls", "tool_calls"],
    ["kiro", "tool_use", "tool_calls"],
    ["claude", "stop_sequence", "stop"],
    ["commandcode", "tool-calls", "tool_calls"],
    ["commandcode", "xyz", "xyz"],
  ])("toOpenAIFinish(%s, %s) -> %s", (provider, input, expected) => {
    expect(toOpenAIFinish(input, provider)).toBe(expected);
  });
});

describe("Hermes vision detection and modality stripping", () => {
  const PNG_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  it.each([
    ["Ollama/Hermes images array", { role: "user", content: "Analyze", images: [PNG_B64] }],
    [
      "experimental_attachments",
      {
        role: "user",
        content: "Describe",
        experimental_attachments: [
          { contentType: "image/png", url: `data:image/png;base64,${PNG_B64}` },
        ],
      },
    ],
    [
      "attachments array",
      {
        role: "user",
        content: "Look",
        attachments: [{ mediaType: "image/jpeg", url: "https://example.com/photo.jpg" }],
      },
    ],
    [
      "inline data:image URI",
      { role: "user", content: `Inline: data:image/png;base64,${PNG_B64}` },
    ],
  ])("detects vision requirement from %s", (_label, message) => {
    expect(detectRequiredCapabilities({ messages: [message] }).has("vision")).toBe(true);
  });

  it("prepends vision adapter model when vision is required and strips images when unsupported", () => {
    const augmented = augmentModelsWithCapacityAdapter(
      ["cmc/deepseek/deepseek-v4-pro"],
      new Set(["vision"]),
      { capacityAdapter: { vision: { enabled: true, models: ["cmc/moonshotai/Kimi-K3"] } } },
    );
    expect(augmented).toEqual(["cmc/moonshotai/Kimi-K3", "cmc/deepseek/deepseek-v4-pro"]);

    const body = {
      messages: [
        {
          role: "user",
          content: "Test text",
          images: [PNG_B64],
          experimental_attachments: [
            { contentType: "image/png", url: `data:image/png;base64,${PNG_B64}` },
          ],
        },
      ],
    };
    stripUnsupportedModalities(body, FORMATS.OPENAI, {
      vision: false,
      pdf: false,
      audioInput: false,
    });
    expect(body.messages[0].images).toBeUndefined();
    expect(body.messages[0].experimental_attachments).toHaveLength(0);
  });
});
