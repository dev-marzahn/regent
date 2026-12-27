import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import {
  anchorClaudeCache,
  normalizeClaudePassthrough,
  prepareClaudeRequest,
} from "../../open-sse/translator/formats/claude.js";
import { claudeToOpenAIRequest } from "../../open-sse/translator/request/claude-to-openai.js";

const CC = { type: "ephemeral" };
const text = (t, extra = {}) => ({ type: "text", text: t, ...extra });
const tool = (name, extra = {}) => ({
  name,
  description: "d",
  input_schema: { type: "object", properties: {} },
  ...extra,
});
const toolUseTurn = (id) => ({
  role: "assistant",
  content: [text("Reading."), { type: "tool_use", id, name: "read_file", input: { path: "a" } }],
});
const result = (id, content = "file") => ({ type: "tool_result", tool_use_id: id, content });

function markerPositions(body) {
  const out = [];
  (body.system || []).forEach((b, i) => b?.cache_control && out.push(`system[${i}]`));
  (body.tools || []).forEach((t, i) => t?.cache_control && out.push(`tools[${i}]`));
  (body.messages || []).forEach((m, i) => {
    if (Array.isArray(m?.content)) {
      m.content.forEach((b, j) => b?.cache_control && out.push(`messages[${i}].${j}`));
    } else if (m?.content && typeof m.content === "object" && m.content.cache_control) {
      out.push(`messages[${i}].single`);
    }
  });
  return out;
}

const FIVE_MINUTES = { type: "ephemeral" };
const ONE_HOUR = { type: "ephemeral", ttl: "1h" };
const documentOf = (...content) => ({ type: "document", source: { type: "content", content } });

function markersInPromptOrder({ tools, system, messages }) {
  const markers = [];
  JSON.stringify([tools, system, messages], (key, value) => {
    if (key === "cache_control") markers.push(value);
    return value;
  });
  return markers;
}

describe.each([
  [
    "Claude Code",
    (body) => anchorClaudeCache(normalizeClaudePassthrough({ ...body }, body.model, "claude")),
  ],
  ["any other client", (body) => prepareClaudeRequest(body, "claude")],
])("top-level cache_control from %s", (_client, prepare) => {
  const toolConversation = (marker = {}) => ({
    model: "claude-sonnet-4-5",
    max_tokens: 1024,
    system: [text("You are an agent.", marker)],
    tools: [tool("read_file", marker)],
    messages: [
      {
        role: "user",
        content: [documentOf(text("The bug report.", marker)), text("Fix the bug.", marker)],
      },
      toolUseTurn("t1"),
      {
        role: "user",
        content: [
          { ...result("t1", [text("file", marker), documentOf(text("page", marker))]), ...marker },
        ],
      },
    ],
  });

  it.each([
    ["no block", {}],
    ["every block, nested ones too", { cache_control: ONE_HOUR }],
  ])("sends a tool conversation with four markers when the client marks %s", (_marked, marker) => {
    const out = prepare({ ...toolConversation(marker), cache_control: CC });

    expect(out.cache_control).toBeUndefined();
    expect(markerPositions(out)).toEqual([
      "system[0]",
      "tools[0]",
      "messages[1].1",
      "messages[2].0",
    ]);
    expect(markersInPromptOrder(out)).toHaveLength(4);
  });

  it.each([
    ["a first message", [{ role: "user", content: [text("hi")] }]],
    ["a first message sent as a string", [{ role: "user", content: "hi" }]],
    [
      "a chat sent as strings",
      [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "and now?" },
      ],
    ],
    [
      "a chat after a tool result",
      [
        ...toolConversation().messages,
        toolUseTurn("t2"),
        { role: "user", content: [result("t2"), text("go on")] },
      ],
    ],
    [
      "a last message that ends in an empty text",
      [{ role: "user", content: [text("hi"), text("")] }],
    ],
  ])("marks the last cacheable block of %s for five minutes", (_name, messages) => {
    const lastMessage = prepare({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      messages,
      cache_control: ONE_HOUR,
    }).messages.at(-1);

    const lastCacheable = lastMessage.content.filter((block) => block.text !== "").at(-1);
    expect(lastCacheable.cache_control).toEqual(FIVE_MINUTES);
    expect(markersInPromptOrder({ messages: [lastMessage] })).toHaveLength(1);
  });

  it("puts no one-hour marker after a five-minute one", () => {
    const out = prepare({
      ...toolConversation({ cache_control: ONE_HOUR }),
      cache_control: ONE_HOUR,
    });

    expect(markersInPromptOrder(out)).toEqual([ONE_HOUR, ONE_HOUR, FIVE_MINUTES, FIVE_MINUTES]);
  });

  it("leaves the client's request as it came, for a fallback to another provider", () => {
    const body = { ...toolConversation({ cache_control: CC }), cache_control: ONE_HOUR };
    const asSent = structuredClone(body);

    prepare(body);

    expect(body).toEqual(asSent);
  });
});

describe("Claude cache anchor properties", () => {
  it("never exceeds four markers, preserves 1h head anchors, and never marks deferred tools", async () => {
    const toolSpecArb = fc.array(
      fc.record({
        deferred: fc.boolean(),
        marked: fc.boolean(),
      }),
      { minLength: 1, maxLength: 5 },
    );
    const msgMarkArb = fc.array(fc.boolean(), { minLength: 2, maxLength: 6 });

    await fc.assert(
      fc.property(fc.boolean(), toolSpecArb, msgMarkArb, (sysMarked, toolSpecs, msgMarks) => {
        const body = {
          system: [
            text("s1", sysMarked ? { cache_control: CC } : {}),
            text("s2", { cache_control: CC }),
          ],
          tools: toolSpecs.map((spec, idx) =>
            tool(`t${idx}`, {
              ...(spec.deferred ? { defer_loading: true } : {}),
              ...(spec.marked ? { cache_control: CC } : {}),
            }),
          ),
          messages: [
            ...msgMarks.map((marked, idx) => ({
              role: idx % 2 === 0 ? "user" : "assistant",
              content: [text(`m${idx}`, marked ? { cache_control: CC } : {})],
            })),
            { role: "user", content: [text("q")] },
          ],
        };
        const out = anchorClaudeCache(body);
        expect(markerPositions(out).length).toBeLessThanOrEqual(4);
        expect(out.system.at(-1).cache_control?.ttl).toBe("1h");

        const lastNonDeferredIdx = out.tools
          .map((t) => Boolean(t.defer_loading))
          .lastIndexOf(false);
        for (const t of out.tools) {
          if (t.defer_loading) expect(t.cache_control).toBeUndefined();
        }
        if (lastNonDeferredIdx >= 0) {
          expect(out.tools[lastNonDeferredIdx].cache_control).toEqual({
            type: "ephemeral",
            ttl: "1h",
          });
        }
      }),
    );
  });

  it("keeps and normalizes single-object turns across passthrough, prepareClaudeRequest, and claudeToOpenAIRequest", async () => {
    await fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (markUser, markAssistant) => {
        const body = {
          model: "claude-sonnet-5",
          max_tokens: 100,
          system: [text("s1")],
          messages: [
            { role: "user", content: text("u1", markUser ? { cache_control: CC } : {}) },
            { role: "assistant", content: text("a1", markAssistant ? { cache_control: CC } : {}) },
            { role: "user", content: [text("q")] },
          ],
        };
        const prepared = prepareClaudeRequest(structuredClone(body), "claude");
        expect(prepared.messages).toHaveLength(3);
        expect(prepared.messages.every((m) => Array.isArray(m.content))).toBe(true);
        expect(markerPositions(prepared).length).toBeLessThanOrEqual(4);
        expect(prepared.messages[0].content[0].cache_control).toBeUndefined();

        const passthrough = structuredClone(body);
        normalizeClaudePassthrough(passthrough);
        const anchored = anchorClaudeCache(passthrough);
        expect(anchored.messages).toHaveLength(3);
        expect(anchored.messages.every((m) => Array.isArray(m.content))).toBe(true);
        expect(markerPositions(anchored).length).toBeLessThanOrEqual(4);
      }),
    );

    const overBudgetSingle = anchorClaudeCache({
      system: [text("s1", { cache_control: CC }), text("s2", { cache_control: CC })],
      tools: [tool("t1", { cache_control: CC }), tool("t2", { cache_control: CC })],
      messages: [
        { role: "user", content: text("u1", { cache_control: CC }) },
        { role: "assistant", content: text("a1", { cache_control: CC }) },
        { role: "user", content: [text("q")] },
      ],
    });
    expect(markerPositions(overBudgetSingle).length).toBeLessThanOrEqual(4);
    expect(overBudgetSingle.system.at(-1).cache_control?.ttl).toBe("1h");
    expect(overBudgetSingle.tools.at(-1).cache_control?.ttl).toBe("1h");
  });

  it("keeps bare-object turns and system reminders on claudeToOpenAIRequest and mid-conversation system folds", () => {
    const passthrough = {
      messages: [
        { role: "user", content: text("u1") },
        { role: "system", content: [text("reminder")] },
        { role: "user", content: [text("q")] },
      ],
    };
    normalizeClaudePassthrough(passthrough);
    expect(Array.isArray(passthrough.messages[0].content)).toBe(true);
    expect(JSON.stringify(passthrough.messages[0].content)).toContain("u1");
    expect(JSON.stringify(passthrough.messages[0].content)).toContain("reminder");

    const translated = claudeToOpenAIRequest(
      "m",
      {
        messages: [
          { role: "user", content: text("u1") },
          {
            role: "assistant",
            content: {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
            },
          },
          { role: "system", content: text("be brief") },
        ],
      },
      false,
    );
    expect(JSON.stringify(translated.messages)).toContain("u1");
    expect(JSON.stringify(translated.messages)).toContain("image_url");
    expect(JSON.stringify(translated.messages)).toContain("be brief");
  });

  it("anchors a tool loop's final tool_result turn as the 4th breakpoint without exceeding budget", () => {
    const loop = () => ({
      model: "claude-sonnet-4-5",
      max_tokens: 1024,
      system: [text("You are an agent.")],
      tools: [tool("read_file"), tool("run_command")],
      messages: [
        { role: "user", content: [text("Fix the bug.")] },
        toolUseTurn("t1"),
        { role: "user", content: [result("t1")] },
        toolUseTurn("t2"),
        { role: "user", content: [result("t2", "a"), result("t2b", "b")] },
      ],
    });

    const prepared = prepareClaudeRequest(loop(), "claude");
    expect(markerPositions(prepared)).toEqual([
      "system[0]",
      "tools[1]",
      "messages[3].1",
      "messages[4].1",
    ]);
    expect(prepared.messages[4].content[1].cache_control).toEqual({ type: "ephemeral" });

    const passthrough = anchorClaudeCache(loop());
    expect(markerPositions(passthrough)).toEqual([
      "system[0]",
      "tools[1]",
      "messages[3].1",
      "messages[4].1",
    ]);

    const noTools = loop();
    delete noTools.tools;
    expect(markerPositions(prepareClaudeRequest(noTools, "claude"))).toEqual([
      "system[0]",
      "messages[3].1",
      "messages[4].1",
    ]);

    const typedTail = loop();
    typedTail.messages.push(
      { role: "assistant", content: [text("Done.")] },
      { role: "user", content: [text("Thanks, and the tests?")] },
    );
    expect(markerPositions(prepareClaudeRequest(typedTail, "claude"))).toEqual([
      "system[0]",
      "tools[1]",
      "messages[5].0",
    ]);
  });

  it("does not anchor a deferred tail tool in prepareClaudeRequest", () => {
    const out = prepareClaudeRequest(
      {
        model: "claude-sonnet-4.5",
        system: "Be concise.",
        messages: [{ role: "user", content: "hi" }],
        tools: [tool("a"), tool("mcp__x__y", { defer_loading: true })],
      },
      "claude",
    );
    expect(out.tools[1].cache_control).toBeUndefined();
    expect(out.tools[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(out.system[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  });
});
