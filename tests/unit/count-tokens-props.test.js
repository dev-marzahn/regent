import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";

import { POST, OPTIONS } from "../../src/app/api/v1/messages/count_tokens/route.js";

async function countTokens(body) {
  const response = await POST(
    new Request("https://9router.local/v1/messages/count_tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

  expect(response.status).toBe(200);
  const payload = await response.json();
  return payload.input_tokens;
}

const textArb = fc.string({ maxLength: 40 });

const blockArb = fc.oneof(
  textArb,
  fc.record({ type: fc.constant("text"), text: textArb }),
  fc.record({
    type: fc.constant("tool_use"),
    id: fc.constant("toolu_01"),
    name: textArb,
    input: fc.record({ file_path: textArb }),
  }),
  fc.record({
    type: fc.constant("tool_result"),
    tool_use_id: fc.constant("toolu_01"),
    content: textArb,
  }),
  fc.record({ type: fc.constant("thinking"), thinking: textArb }),
  fc.record({ type: fc.constant("image"), source: fc.record({ data: textArb }) }),
  fc.constant(null),
  fc.constant(7),
);

const messageArb = fc.oneof(
  fc.record({ role: fc.constant("user"), content: textArb }),
  fc.record({ role: fc.constant("assistant"), content: fc.array(blockArb, { maxLength: 4 }) }),
  fc.record({ role: fc.constant("user"), content: fc.record({ note: textArb }) }),
  fc.constant(null),
);

const toolArb = fc.record({
  name: textArb,
  description: textArb,
  input_schema: fc.record({
    type: fc.constant("object"),
    properties: fc.dictionary(
      fc.string({ maxLength: 6 }),
      fc.record({ type: fc.constant("string") }),
    ),
  }),
});

const bodyArb = fc.record(
  {
    system: textArb,
    tools: fc.array(toolArb, { maxLength: 3 }),
    messages: fc.array(messageArb, { maxLength: 4 }),
  },
  { requiredKeys: [] },
);

describe("Anthropic count_tokens estimator", () => {
  it("preserves the existing plain text estimate", async () => {
    expect(await countTokens({ messages: [{ role: "user", content: "hello world" }] })).toBe(3);
  });

  it("counts an empty body as zero tokens", async () => {
    expect(await countTokens({})).toBe(0);
    expect(await countTokens({ messages: [] })).toBe(0);
  });

  it("never decreases when messages are appended", async () => {
    await fc.assert(
      fc.asyncProperty(bodyArb, messageArb, async (body, extra) => {
        const before = await countTokens(body);
        const after = await countTokens({ ...body, messages: [...(body.messages ?? []), extra] });
        expect(after).toBeGreaterThanOrEqual(before);
      }),
    );
  });

  it("never decreases when a content block is appended to a message", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(blockArb, { maxLength: 4 }), blockArb, async (blocks, extra) => {
        const base = { messages: [{ role: "assistant", content: blocks }] };
        const grown = { messages: [{ role: "assistant", content: [...blocks, extra] }] };
        expect(await countTokens(grown)).toBeGreaterThanOrEqual(await countTokens(base));
      }),
    );
  });

  it("never decreases when a system prompt or tool definitions are added", async () => {
    await fc.assert(
      fc.asyncProperty(
        bodyArb,
        textArb,
        fc.array(toolArb, { maxLength: 3 }),
        async (body, system, tools) => {
          const rest = { messages: body.messages ?? [] };
          const bare = await countTokens(rest);
          expect(await countTokens({ ...rest, system })).toBeGreaterThanOrEqual(bare);
          expect(await countTokens({ ...rest, tools })).toBeGreaterThanOrEqual(bare);
          expect(await countTokens({ ...rest, system, tools })).toBeGreaterThanOrEqual(bare);
        },
      ),
    );
  });

  it("charges a non-empty system prompt and a tool definition", async () => {
    const system = await countTokens({ system: "You are a coding assistant.", messages: [] });
    const tools = await countTokens({
      tools: [{ name: "Read", description: "Read a file" }],
      messages: [],
    });
    expect(system).toBe(7);
    expect(tools).toBeGreaterThan(0);
  });

  it("rejects invalid JSON and answers preflight with CORS headers", async () => {
    const bad = await POST(
      new Request("https://9router.local/v1/messages/count_tokens", { method: "POST", body: "{" }),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "Invalid JSON body" });
    const preflight = await OPTIONS();
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});
