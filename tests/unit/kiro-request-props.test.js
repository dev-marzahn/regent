import { beforeEach, describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import {
  canonicalizeKiroConversation,
  normalizeKiroToolSpecs,
  validateKiroConversation,
} from "../../open-sse/translator/concerns/kiroConversation.js";
import { clearKiroSessionReplayStore } from "../../open-sse/utils/kiroSessionReplay.js";
import { clearSessionStore } from "../../open-sse/utils/sessionManager.js";
import { claudeToKiroRequest } from "../../open-sse/translator/request/claude-to-kiro.js";
import { openaiToKiroRequest } from "../../open-sse/translator/request/openai-to-kiro.js";

const modelId = "claude-opus-5";
const tool = (name, schema = { type: "object", properties: {} }) => ({
  name,
  description: `Tool ${name}`,
  input_schema: schema,
});
const specState = (names = ["first", "second", "third"]) =>
  normalizeKiroToolSpecs(names.map((n) => tool(n)));
const user = (content, toolResults = []) => ({
  userInputMessage: {
    content,
    modelId,
    ...(toolResults.length > 0 && { userInputMessageContext: { toolResults } }),
  },
});
const assistant = (content, toolUses = []) => ({
  assistantResponseMessage: {
    content,
    ...(toolUses.length > 0 && { toolUses }),
  },
});
const result = (toolUseId, value, status = "success") => ({
  toolUseId,
  status,
  content: [{ text: value }],
});

describe("Kiro conversation canonicalizer properties", () => {
  beforeEach(() => {
    clearKiroSessionReplayStore();
    clearSessionStore();
  });

  it("always produces a valid conversation without mutating inputs or dropping result text across arbitrary parallel calls, duplicates, and missing/extra results", async () => {
    const idArb = fc.constantFrom("t1", "t2", "t3", "dup");
    const callArb = fc.record({
      toolUseId: idArb,
      name: fc.constantFrom("first", "second", "third"),
      input: fc.constant({ n: 1 }),
    });
    const resIdArb = fc.array(idArb, { minLength: 0, maxLength: 6 });

    await fc.assert(
      fc.property(fc.array(callArb, { minLength: 1, maxLength: 6 }), resIdArb, (calls, resIds) => {
        const { specs, nameMap } = specState();
        const resSpecs = resIds.map((toolUseId, idx) => ({ toolUseId, value: `res_val_${idx}` }));
        const sourceHistory = [user("start"), assistant("run", calls)];
        const sourceCurrent = user(
          "continue",
          resSpecs.map((r) => result(r.toolUseId, r.value)),
        );
        const before = JSON.stringify({ sourceHistory, sourceCurrent });

        const canonical = canonicalizeKiroConversation({
          history: sourceHistory,
          currentMessage: sourceCurrent,
          modelId,
          toolSpecs: specs,
          nameMap,
        });

        expect(JSON.stringify({ sourceHistory, sourceCurrent })).toBe(before);
        expect(canonical.valid).toBe(true);

        const keptCalls = canonical.history[1]?.assistantResponseMessage?.toolUses || [];
        const keptResults =
          canonical.currentMessage.userInputMessage?.userInputMessageContext?.toolResults || [];
        expect(new Set(keptCalls.map((c) => c.toolUseId)).size).toBe(keptCalls.length);
        expect(keptResults.map((r) => r.toolUseId)).toEqual(keptCalls.map((c) => c.toolUseId));

        const keptTexts = new Set(keptResults.flatMap((r) => (r.content || []).map((c) => c.text)));
        const flattenedContent = canonical.currentMessage.userInputMessage.content || "";
        for (const r of resSpecs) {
          expect(keptTexts.has(r.value) || flattenedContent.includes(r.value)).toBe(true);
        }
      }),
    );
  });

  it("flattens non-adjacent results, trailing unanswered calls, malformed inputs, and missing specs while preserving text", () => {
    const { specs, nameMap } = specState(["first"]);

    const nonAdjacent = canonicalizeKiroConversation({
      history: [
        user("start"),
        assistant("run", [{ toolUseId: "t1", name: "first", input: {} }]),
        user("gap"),
        assistant("later"),
      ],
      currentMessage: user("late result", [result("t1", "too late")]),
      modelId,
      toolSpecs: specs,
      nameMap,
    });
    expect(nonAdjacent.valid).toBe(true);
    expect(JSON.stringify(nonAdjacent)).not.toContain('"toolUseId":"t1"');
    expect(nonAdjacent.currentMessage.userInputMessage.content).toContain("too late");

    const trailingAssistant = canonicalizeKiroConversation({
      history: [user("start")],
      currentMessage: assistant("run", [{ toolUseId: "t1", name: "first", input: {} }]),
      modelId,
      toolSpecs: specs,
      nameMap,
    });
    expect(trailingAssistant.valid).toBe(true);
    expect(trailingAssistant.currentMessage.userInputMessage.content).toBe("continue");
    expect(trailingAssistant.history[1].assistantResponseMessage.toolUses).toBeUndefined();

    const malformed = canonicalizeKiroConversation({
      history: [
        user("start"),
        assistant("run", [
          { toolUseId: "t1", name: "first", input: "{bad json" },
          { toolUseId: "t2", name: "removed_tool", input: {} },
        ]),
      ],
      currentMessage: user("continue", [result("t1", "one"), result("t2", "two")]),
      modelId,
      toolSpecs: specs,
      nameMap,
    });
    expect(malformed.valid).toBe(true);
    expect(malformed.history[1].assistantResponseMessage.toolUses).toBeUndefined();
    expect(malformed.currentMessage.userInputMessage.content).toContain("one");
    expect(malformed.currentMessage.userInputMessage.content).toContain("two");

    const noSpecs = canonicalizeKiroConversation({
      history: [user("start"), assistant("run", [{ toolUseId: "t1", name: "first", input: {} }])],
      currentMessage: user("continue", [result("t1", "one")]),
      modelId,
    });
    expect(JSON.stringify(noSpecs)).not.toContain("toolUses");
    expect(JSON.stringify(noSpecs)).not.toContain("toolResults");
  });

  it("normalizes tool names, bounds long descriptions, and strips unsupported schema fields", () => {
    const { specs, nameMap } = normalizeKiroToolSpecs([
      {
        name: "bad tool/name",
        description: "x".repeat(11000),
        input_schema: {
          additionalProperties: false,
          properties: {
            nested: { type: "object", additionalProperties: true, properties: {}, required: [] },
          },
          required: [],
        },
      },
    ]);
    const specification = specs[0].toolSpecification;
    expect(nameMap.get("bad tool/name")).toBe("bad_tool_name");
    expect(specification.name.length).toBeLessThanOrEqual(64);
    expect(specification.description.length).toBeLessThanOrEqual(10240);
    expect(JSON.stringify(specification.inputSchema.json)).not.toContain("additionalProperties");
    expect(JSON.stringify(specification.inputSchema.json)).not.toContain('"required":[]');
  });

  it("preserves Claude tool_result errors, repairs partial parallel results in both translators, and keeps session replay valid", () => {
    const errOut = claudeToKiroRequest(
      modelId,
      {
        tools: [tool("first")],
        messages: [
          { role: "user", content: "start" },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "t1", name: "first", input: {} }],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "t1", is_error: true, content: "failed" },
            ],
          },
        ],
      },
      true,
      {},
    );
    expect(
      errOut.conversationState.currentMessage.userInputMessage.userInputMessageContext
        .toolResults[0].status,
    ).toBe("error");

    const claudePartial = claudeToKiroRequest(
      modelId,
      {
        tools: [tool("first"), tool("second")],
        messages: [
          { role: "user", content: "start" },
          {
            role: "assistant",
            content: [
              { type: "tool_use", id: "t1", name: "first", input: {} },
              { type: "tool_use", id: "t2", name: "second", input: {} },
            ],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "one" }] },
        ],
      },
      true,
      {},
    );
    const openaiPartial = openaiToKiroRequest(
      modelId,
      {
        tools: [
          {
            type: "function",
            function: { name: "first", parameters: { type: "object", properties: {} } },
          },
          {
            type: "function",
            function: { name: "second", parameters: { type: "object", properties: {} } },
          },
        ],
        messages: [
          { role: "user", content: "start" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: "t1", type: "function", function: { name: "first", arguments: "{}" } },
              { id: "t2", type: "function", function: { name: "second", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "t1", content: "one" },
        ],
      },
      true,
      {},
    );
    for (const payload of [claudePartial, openaiPartial]) {
      const state = payload.conversationState;
      expect(
        validateKiroConversation(
          state.history,
          state.currentMessage,
          state.currentMessage.userInputMessage.userInputMessageContext.tools,
        ).valid,
      ).toBe(true);
      expect(state.history[1].assistantResponseMessage.toolUses).toHaveLength(1);
    }

    const credentials = {
      rawHeaders: { "x-session-id": "kiro-replay-tool-result-regression" },
      connectionId: "kiro-account",
    };
    claudeToKiroRequest(
      modelId,
      { messages: [{ role: "user", content: "frozen session start" }] },
      true,
      credentials,
    );
    const replayed = claudeToKiroRequest(
      modelId,
      {
        tools: [tool("first")],
        messages: [
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "t1", name: "first", input: {} }],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "kept" }] },
        ],
      },
      true,
      credentials,
    );
    const allText = JSON.stringify(replayed.conversationState);
    expect(allText).toContain("frozen session start");
    expect(allText).toContain("kept");
  });

  it.each([
    ["OpenAI", openaiToKiroRequest],
    ["Claude", claudeToKiroRequest],
  ])(
    "%s Kiro translator emits minimal wire payload without unsupported fields",
    (_name, translate) => {
      const payload = translate(
        "kiro/claude-sonnet-4.5-thinking-agentic",
        { messages: [{ role: "user", content: "hello" }] },
        true,
        {},
      );
      expect(payload).not.toHaveProperty("systemPrompt");
      expect(payload).not.toHaveProperty("agentMode");
      expect(payload.conversationState).not.toHaveProperty("agentContinuationId");
      expect(payload.conversationState).not.toHaveProperty("agentTaskType");
      expect(payload.conversationState.conversationId.length).toBeGreaterThan(0);
      expect(payload.conversationState.currentMessage.userInputMessage).not.toHaveProperty(
        "systemInstruction",
      );
    },
  );
});
