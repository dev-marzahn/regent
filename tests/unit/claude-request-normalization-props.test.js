import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import {
  normalizeClaudePassthrough,
  prepareClaudeRequest,
} from "../../open-sse/translator/formats/claude.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { DEFAULT_THINKING_CLAUDE_SIGNATURE } from "../../open-sse/config/defaultThinkingSignature.js";

const thinking = (text) => ({
  type: "thinking",
  thinking: text,
  signature: DEFAULT_THINKING_CLAUDE_SIGNATURE,
});
const roles = (body) => body.messages.map((m) => m.role);
const whitespaceArb = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r"), { minLength: 0, maxLength: 8 })
  .map((chars) => chars.join(""));

describe("Claude blank thinking and empty content stripping", () => {
  it("drops whitespace-only thinking and empty text blocks in passthrough while keeping visible siblings", async () => {
    await fc.assert(
      fc.property(whitespaceArb, (blank) => {
        const withSibling = normalizeClaudePassthrough({
          messages: [
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: [
                thinking(blank),
                { type: "text", text: "" },
                { type: "text", text: "kept" },
              ],
            },
          ],
        });
        expect(withSibling.messages[1].content).toEqual([{ type: "text", text: "kept" }]);

        const onlyBlank = normalizeClaudePassthrough({
          messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: [thinking(blank)] },
          ],
        });
        expect(onlyBlank.messages.some((m) => m.role === "assistant")).toBe(false);
      }),
    );
  });

  it.each(["opencode-go", "deepseek"])(
    "drops blank thinking blocks and preserves visible signed thinking on %s",
    (provider) => {
      const stripped = prepareClaudeRequest(
        {
          model: "deepseek-v4.1-flash",
          max_tokens: 1024,
          messages: [
            { role: "user", content: "hi" },
            { role: "assistant", content: [thinking("   "), { type: "text", text: "kept" }] },
          ],
        },
        provider,
      );
      const strippedAsst = stripped.messages.find((m) => m.role === "assistant");
      expect(strippedAsst.content.map((b) => b.type)).toEqual(["text"]);
      expect(strippedAsst.content[0].text).toBe("kept");

      const kept = prepareClaudeRequest(
        {
          model: "deepseek-v4.1-flash",
          max_tokens: 1024,
          messages: [
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: [thinking("considered it"), { type: "text", text: "kept" }],
            },
          ],
        },
        provider,
      );
      const keptAsst = kept.messages.find((m) => m.role === "assistant");
      expect(
        keptAsst.content.some((b) => b.type === "thinking" && b.thinking === "considered it"),
      ).toBe(true);
    },
  );

  it("drops assistant turns whose string or single-block content is empty", () => {
    const emptyString = normalizeClaudePassthrough({
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "" },
      ],
    });
    expect(emptyString.messages).toEqual([{ role: "user", content: "hello" }]);

    const emptyBlock = normalizeClaudePassthrough({
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        { role: "assistant", content: [{ type: "text", text: "" }] },
      ],
    });
    expect(emptyBlock.messages).toHaveLength(1);
  });
});

describe("Claude foreign server_tool_use and container_upload handling", () => {
  it("drops non-srvtoolu_ server_tool_use blocks and their paired tool_result while keeping valid ones", () => {
    const out = normalizeClaudePassthrough({
      messages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "searching" },
            {
              type: "server_tool_use",
              id: "call_50b82aba1b754d82a4408a53",
              name: "analyze_image",
              input: {},
            },
            {
              type: "server_tool_use",
              id: "srvtoolu_01EUi6RNgHntbStfCjgLyLzz",
              name: "web_search",
              input: {},
            },
            {
              type: "tool_use",
              id: "call_942248714fef4a9abb8e8eff",
              name: "Bash",
              input: { command: "ls" },
            },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "call_50b82aba1b754d82a4408a53", content: "boom" },
            { type: "text", text: "keep me" },
          ],
        },
      ],
    });
    expect(out.messages[0].content.map((b) => b.id).filter(Boolean)).toEqual([
      "srvtoolu_01EUi6RNgHntbStfCjgLyLzz",
      "call_942248714fef4a9abb8e8eff",
    ]);
    expect(out.messages[1].content).toEqual([{ type: "text", text: "keep me" }]);

    const emptied = normalizeClaudePassthrough({
      messages: [
        { role: "user", content: [{ type: "text", text: "hi" }] },
        {
          role: "assistant",
          content: [{ type: "server_tool_use", id: "call_x", name: "analyze_image", input: {} }],
        },
        { role: "user", content: [{ type: "text", text: "bye" }] },
      ],
    });
    expect(roles(emptied)).toEqual(["user", "user"]);
  });

  it.each(["claude", "anthropic", "anthropic-compatible-demo"])(
    "sends %s only the calls Anthropic or an MCP server ran, whatever the foreign result's type and turn",
    async (provider) => {
      const text = { type: "text", text: "Done" };
      const nextQuestion = { type: "text", text: "Go on" };
      const resultType = fc.constantFrom(
        "web_search_tool_result",
        "web_fetch_tool_result",
        "code_execution_tool_result",
        "bash_code_execution_tool_result",
        "tool_search_tool_result",
      );
      const conversation = (assistantBlocks, userBlocks) => [
        { role: "user", content: "Look" },
        { role: "assistant", content: assistantBlocks },
        { role: "user", content: userBlocks },
      ];

      await fc.assert(
        fc.property(resultType, fc.boolean(), fc.boolean(), (type, hasCall, isInUserTurn) => {
          const foreignCalls = hasCall
            ? [{ type: "server_tool_use", id: "call_1", name: "web_fetch", input: {} }]
            : [];
          const foreignResult = { type, tool_use_id: "call_1", content: [] };
          const accepted = [
            { type: "server_tool_use", id: "srvtoolu_1", name: "web_fetch", input: {} },
            { type, tool_use_id: "srvtoolu_1", content: [] },
            { type: "mcp_tool_use", id: "mcptoolu_1", name: "find", server_name: "crm", input: {} },
            { type: "mcp_tool_result", tool_use_id: "mcptoolu_1", content: [] },
            text,
          ];
          const messages = isInUserTurn
            ? conversation([...foreignCalls, ...accepted], [foreignResult, nextQuestion])
            : conversation([...foreignCalls, foreignResult, ...accepted], [nextQuestion]);

          const sent = normalizeClaudePassthrough(
            { messages: structuredClone(messages) },
            "claude-opus-5-5",
            provider,
          );
          expect(sent.messages).toEqual(conversation(accepted, [nextQuestion]));
        }),
      );
    },
  );

  it("keeps container_upload user turns (array or bare object) through prepareClaudeRequest while dropping empty turns", () => {
    const uploadBlock = { type: "container_upload", file_id: "file_abc123" };
    for (const content of [
      [uploadBlock],
      uploadBlock,
      [uploadBlock, { type: "text", text: "summarise" }],
    ]) {
      const prepared = prepareClaudeRequest({
        model: "claude-sonnet-4-5",
        max_tokens: 64,
        messages: [{ role: "user", content }],
      });
      expect(prepared.messages).toHaveLength(1);
      expect(prepared.messages[0].content).toContainEqual(expect.objectContaining(uploadBlock));
    }

    const withEmpty = prepareClaudeRequest({
      model: "claude-sonnet-4-5",
      max_tokens: 64,
      messages: [
        { role: "user", content: [{ type: "text", text: "   " }] },
        { role: "user", content: [uploadBlock] },
      ],
    });
    expect(withEmpty.messages).toHaveLength(1);
  });
});

describe("Claude trailing user turn preservation", () => {
  it("preserves a trailing user turn across any emptied last-turn shape in prepare and passthrough", async () => {
    const emptyLastTurnArb = fc.oneof(
      fc.constant({ role: "user", content: "" }),
      whitespaceArb.map((ws) => ({ role: "user", content: [{ type: "text", text: ws }] })),
      fc.constant({ role: "user", content: [] }),
      fc.constant({
        role: "user",
        content: [{ type: "search_result", source: "x", title: "t", content: [] }],
      }),
    );

    await fc.assert(
      fc.property(emptyLastTurnArb, (last) => {
        const messages = [
          { role: "user", content: "hi" },
          { role: "assistant", content: [{ type: "text", text: "hello" }] },
          last,
        ];
        const prep = prepareClaudeRequest(
          { model: "claude-opus-4-5", max_tokens: 100, messages: structuredClone(messages) },
          "claude",
        );
        expect(roles(prep)).toEqual(["user", "assistant", "user"]);

        const pass = normalizeClaudePassthrough(
          { model: "claude-opus-4-5", messages: structuredClone(messages) },
          "claude-opus-4-5",
        );
        expect(roles(pass)).toEqual(["user", "assistant", "user"]);
      }),
    );
  });

  it("preserves trailing user turn when its only block was a foreign server_tool_use result, and keeps intentional assistant prefill", () => {
    const foreignResult = normalizeClaudePassthrough(
      {
        model: "claude-opus-4-5",
        messages: [
          { role: "user", content: "analyze" },
          {
            role: "assistant",
            content: [
              { type: "server_tool_use", id: "call_abc", name: "analyze_image", input: {} },
              { type: "text", text: "done" },
            ],
          },
          {
            role: "user",
            content: [{ type: "web_search_tool_result", tool_use_id: "call_abc", content: [] }],
          },
        ],
      },
      "claude-opus-4-5",
    );
    expect(roles(foreignResult)).toEqual(["user", "assistant", "user"]);

    const prefill = {
      model: "claude-opus-4-5",
      max_tokens: 100,
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: [{ type: "text", text: "Sure:" }] },
      ],
    };
    expect(roles(prepareClaudeRequest(structuredClone(prefill), "claude"))).toEqual([
      "user",
      "assistant",
    ]);
    expect(roles(normalizeClaudePassthrough(structuredClone(prefill), "claude-opus-4-5"))).toEqual([
      "user",
      "assistant",
    ]);

    const translated = translateRequest(
      "openai",
      "claude",
      "claude-opus-4-5",
      {
        model: "x",
        max_tokens: 100,
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "yo" },
          { role: "user", content: "" },
        ],
      },
      true,
      null,
      "claude",
    );
    expect(translated.messages.at(-1).role).toBe("user");
  });
});
