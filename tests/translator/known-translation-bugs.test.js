import { describe, expect, it } from "vite-plus/test";
import "./registerAll.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const translate = (src, tgt, body, provider = null) =>
  translateRequest(src, tgt, "m", body, true, null, provider);

describe("known translation bugs (Claude to OpenAI bridge)", () => {
  it.fails("preserves Claude image blocks with source.type=url instead of dropping them", () => {
    const out = translate(FORMATS.CLAUDE, FORMATS.OPENAI, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            { type: "image", source: { type: "url", url: "https://x.com/a.png" } },
          ],
        },
      ],
    });
    expect(JSON.stringify(out)).toContain("a.png");
  });

  it.fails("preserves Claude tool_result is_error flag across the OpenAI bridge", () => {
    const out = translate(FORMATS.CLAUDE, FORMATS.OPENAI, {
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "f", input: {} }] },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "call_1", is_error: true, content: "boom" },
          ],
        },
      ],
    });
    expect(JSON.stringify(out)).toContain("is_error");
  });

  it.fails("preserves Claude redacted_thinking blocks across the OpenAI bridge", () => {
    const out = translate(FORMATS.CLAUDE, FORMATS.OPENAI, {
      messages: [
        {
          role: "assistant",
          content: [
            { type: "redacted_thinking", data: "ENCRYPTED_BLOB" },
            { type: "text", text: "answer" },
          ],
        },
        { role: "user", content: "go" },
      ],
    });
    expect(JSON.stringify(out)).toContain("ENCRYPTED_BLOB");
  });
});

describe("known translation bugs (OpenAI to Claude)", () => {
  it.fails("does not inject the Claude Code system prompt for compatible providers", () => {
    const out = translate(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      { messages: [{ role: "user", content: "hi" }] },
      "anthropic-compatible-x",
    );
    expect(JSON.stringify(out.system)).not.toContain("Claude Code");
  });

  it.fails("does not turn tool_choice=none into auto on OpenAI to Claude", () => {
    const out = translate(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      {
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: { name: "f", parameters: { type: "object", properties: {} } },
          },
        ],
        tool_choice: "none",
      },
      "anthropic-compatible-x",
    );
    expect(out.tool_choice?.type).not.toBe("auto");
  });

  it.fails("preserves input_audio content on OpenAI to Claude", () => {
    const out = translate(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "transcribe" },
              { type: "input_audio", input_audio: { data: "AUDIO_B64", format: "wav" } },
            ],
          },
        ],
      },
      "anthropic-compatible-x",
    );
    expect(JSON.stringify(out)).toContain("AUDIO_B64");
  });
});

describe("known translation bugs (Gemini, Cursor, Responses and Kiro)", () => {
  it.fails("keeps all system messages on OpenAI to Gemini", () => {
    const out = translate(
      FORMATS.OPENAI,
      FORMATS.GEMINI,
      {
        messages: [
          { role: "system", content: "RULE_ONE" },
          { role: "system", content: "RULE_TWO" },
          { role: "user", content: "hi" },
        ],
      },
      "gemini",
    );
    expect(JSON.stringify(out.systemInstruction)).toContain("RULE_ONE");
  });

  it.fails("preserves image content on OpenAI to Cursor", () => {
    const out = translate(
      FORMATS.OPENAI,
      FORMATS.CURSOR,
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "look" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            ],
          },
        ],
      },
      "cursor",
    );
    expect(JSON.stringify(out)).toContain("AAAA");
  });

  it.fails("respects client max_tokens on OpenAI to Cursor", () => {
    const out = translate(
      FORMATS.OPENAI,
      FORMATS.CURSOR,
      { max_tokens: 200, messages: [{ role: "user", content: "hi" }] },
      "cursor",
    );
    expect(out.max_tokens).toBe(200);
  });

  it.fails("does not emit an empty tool_calls array when Responses function_call names are empty", () => {
    const out = translate(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, {
      input: [{ type: "function_call", call_id: "c1", name: "", arguments: "{}" }],
    });
    const asst = out.messages.find((m) => m.role === "assistant" && m.tool_calls);
    expect(asst?.tool_calls?.length ?? 0).toBeGreaterThan(0);
  });

  it.fails("does not pass a bare Responses input_image file_id as a raw image_url", () => {
    const out = translate(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, {
      input: [
        { type: "message", role: "user", content: [{ type: "input_image", file_id: "file-abc" }] },
      ],
    });
    const userMsg = out.messages.find((m) => m.role === "user");
    const img = Array.isArray(userMsg?.content)
      ? userMsg.content.find((c) => c.type === "image_url")
      : null;
    expect(img?.image_url?.url === "file-abc").toBe(false);
  });

  it.fails("preserves remote image URLs as images instead of flattening to text on OpenAI to Kiro", () => {
    const out = translate(
      FORMATS.OPENAI,
      FORMATS.KIRO,
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "see" },
              { type: "image_url", image_url: { url: "https://x.com/p.png" } },
            ],
          },
        ],
      },
      "kiro",
    );
    const content = out.conversationState?.currentMessage?.userInputMessage?.content || "";
    expect(content).not.toContain("[Image:");
  });
});
