import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import { isValidClaudeSignature } from "../../open-sse/utils/claudeSignature.js";
import { cleanPassedThroughRequest } from "../../open-sse/utils/claudePassthrough.js";
import { prepareTranslatedRequest } from "../../open-sse/utils/claudeTranslated.js";

const b64 = (...bytes) => Buffer.from([...bytes, ...Buffer.from("thinking-payload")]).toString("base64");
const VERSIONED = b64(0x08, 0x04, 0x12, 0x93, 0x05, 0x0a, 0x10);

describe("versioned (C-form) Claude thinking signatures", () => {
  it("accepts single- and multi-byte varint versions followed by field 2 (0x12)", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 0, max: 127 }).map((v) => [v]),
          fc.tuple(fc.integer({ min: 0x80, max: 0xff }), fc.integer({ min: 1, max: 127 })),
        ),
        (varintBytes) => {
          expect(isValidClaudeSignature(b64(0x08, ...varintBytes, 0x12, 0x05))).toBe(true);
        },
      ),
    );
  });

  it("rejects foreign C-prefixed signatures and non-field-2 payloads", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(b64(0x0a, 0x24, 0x01, 0x8f)),
          fc.integer({ min: 0, max: 0xff }).filter((b) => b !== 0x12).map((b) => b64(0x08, 0x04, b)),
          fc.constant("Cxyz"),
        ),
        (sig) => {
          expect(isValidClaudeSignature(sig)).toBe(false);
        },
      ),
    );
  });

  it("keeps a versioned thinking block in both passthrough and translated Claude paths", () => {
    const thinking = { type: "thinking", thinking: "plan: read the file first", signature: VERSIONED };
    const history = () => ({
      model: "claude-opus-5-5",
      max_tokens: 1024,
      thinking: { type: "adaptive" },
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ ...thinking }, { type: "tool_use", id: "toolu_1", name: "Read", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
      ],
    });
    expect(cleanPassedThroughRequest(history(), "claude").messages[1].content[0]).toEqual(thinking);
    expect(prepareTranslatedRequest(history(), "claude").messages[1].content[0]).toEqual(thinking);
  });
});
