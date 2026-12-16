import { describe, it, expect } from "vite-plus/test";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";

const OPTIONAL_PARAM_SCHEMA = {
  type: "object",
  properties: {
    query: { type: "string" },
    environmentId: { type: "string" },
  },
  required: ["query"],
};

const claudeRequest = (tools) => ({
  model: "gpt-5.3-codex",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Check capabilities" }],
  tools,
});

describe("Claude-format tools bound for Responses upstreams", () => {
  it("sets strict: false on a Claude-format tool with optional properties and no strict when targeting Responses and Codex", () => {
    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI_RESPONSES,
      "gpt-5.3-codex",
      claudeRequest([
        {
          name: "orchestrator_capabilities",
          description: "List capabilities",
          input_schema: OPTIONAL_PARAM_SCHEMA,
        },
      ]),
      true,
      null,
      "codex",
    );

    expect(translated.tools).toHaveLength(1);
    expect(translated.tools[0].strict).toBe(false);

    const codexBody = new CodexExecutor().transformRequest(
      "gpt-5.3-codex",
      structuredClone(translated),
      true,
      {},
    );
    expect(codexBody.tools).toHaveLength(1);
    expect(codexBody.tools[0].strict).toBe(false);
  });

  it("keeps explicit strict: true and strict: false set on Claude-format tools", () => {
    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI_RESPONSES,
      "gpt-5.3-codex",
      claudeRequest([
        {
          name: "strict_tool",
          description: "Strict tool",
          input_schema: OPTIONAL_PARAM_SCHEMA,
          strict: true,
        },
        {
          name: "loose_tool",
          description: "Loose tool",
          input_schema: OPTIONAL_PARAM_SCHEMA,
          strict: false,
        },
      ]),
      true,
      null,
      "codex",
    );

    expect(translated.tools[0].strict).toBe(true);
    expect(translated.tools[1].strict).toBe(false);

    const codexBody = new CodexExecutor().transformRequest(
      "gpt-5.3-codex",
      structuredClone(translated),
      true,
      {},
    );
    expect(codexBody.tools[0].strict).toBe(true);
    expect(codexBody.tools[1].strict).toBe(false);
  });

  it("does not add strict on Claude-format tools routed to Chat Completions upstreams", () => {
    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-4o",
      claudeRequest([
        {
          name: "omitted_strict",
          description: "No strict",
          input_schema: OPTIONAL_PARAM_SCHEMA,
        },
        {
          name: "explicit_strict_true",
          description: "Explicit strict true",
          input_schema: OPTIONAL_PARAM_SCHEMA,
          strict: true,
        },
        {
          name: "explicit_strict_false",
          description: "Explicit strict false",
          input_schema: OPTIONAL_PARAM_SCHEMA,
          strict: false,
        },
      ]),
      true,
      null,
      "openai",
    );

    expect(Object.hasOwn(translated.tools[0].function, "strict")).toBe(false);
    expect(Object.hasOwn(translated.tools[1].function, "strict")).toBe(false);
    expect(Object.hasOwn(translated.tools[2].function, "strict")).toBe(false);
  });

  it("keeps OpenAI Chat client tools' strict unchanged when routed to Responses and Codex", () => {
    const translated = translateRequest(
      FORMATS.OPENAI,
      FORMATS.OPENAI_RESPONSES,
      "gpt-5.3-codex",
      {
        model: "gpt-5.3-codex",
        messages: [{ role: "user", content: "Hi" }],
        tools: [
          {
            type: "function",
            function: {
              name: "omitted_tool",
              description: "No strict",
              parameters: OPTIONAL_PARAM_SCHEMA,
            },
          },
          {
            type: "function",
            function: {
              name: "strict_true_tool",
              description: "Strict true",
              parameters: OPTIONAL_PARAM_SCHEMA,
              strict: true,
            },
          },
          {
            type: "function",
            function: {
              name: "strict_false_tool",
              description: "Strict false",
              parameters: OPTIONAL_PARAM_SCHEMA,
              strict: false,
            },
          },
        ],
      },
      true,
      null,
      "codex",
    );

    expect(translated.tools[0].strict).toBeUndefined();
    expect(Object.hasOwn(JSON.parse(JSON.stringify(translated.tools[0])), "strict")).toBe(false);
    expect(translated.tools[1].strict).toBe(true);
    expect(translated.tools[2].strict).toBe(false);

    const codexBody = new CodexExecutor().transformRequest(
      "gpt-5.3-codex",
      structuredClone(translated),
      true,
      {},
    );
    expect(Object.hasOwn(codexBody.tools[0], "strict")).toBe(false);
    expect(codexBody.tools[1].strict).toBe(true);
    expect(codexBody.tools[2].strict).toBe(false);
  });

  it("keeps OpenAI Responses client tools' strict unchanged when routed to Responses and Codex", () => {
    const translated = translateRequest(
      FORMATS.OPENAI_RESPONSES,
      FORMATS.OPENAI_RESPONSES,
      "gpt-5.3-codex",
      {
        model: "gpt-5.3-codex",
        input: [{ role: "user", content: [{ type: "input_text", text: "Hi" }] }],
        tools: [
          {
            type: "function",
            name: "omitted_tool",
            description: "No strict",
            parameters: OPTIONAL_PARAM_SCHEMA,
          },
          {
            type: "function",
            name: "strict_true_tool",
            description: "Strict true",
            parameters: OPTIONAL_PARAM_SCHEMA,
            strict: true,
          },
          {
            type: "function",
            name: "strict_false_tool",
            description: "Strict false",
            parameters: OPTIONAL_PARAM_SCHEMA,
            strict: false,
          },
        ],
      },
      true,
      null,
      "codex",
    );

    const codexBody = new CodexExecutor().transformRequest(
      "gpt-5.3-codex",
      structuredClone(translated),
      true,
      {},
    );
    expect(Object.hasOwn(codexBody.tools[0], "strict")).toBe(false);
    expect(codexBody.tools[1].strict).toBe(true);
    expect(codexBody.tools[2].strict).toBe(false);
  });

  it("fails open without throwing on odd tool shapes", () => {
    const claudeTranslated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI_RESPONSES,
      "gpt-5.3-codex",
      claudeRequest([
        null,
        undefined,
        "bad-tool",
        42,
        ["nested"],
        { name: "" },
        { name: "non_boolean_strict", strict: "yes" },
        { name: "null_strict", strict: null },
      ]),
      true,
      null,
      "codex",
    );

    expect(claudeTranslated.tools).toHaveLength(2);
    expect(claudeTranslated.tools[0]).toMatchObject({
      name: "non_boolean_strict",
      strict: false,
    });
    expect(claudeTranslated.tools[1]).toMatchObject({
      name: "null_strict",
      strict: false,
    });

    const claudeChatTranslated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-4o",
      claudeRequest([
        null,
        undefined,
        "bad-tool",
        42,
        ["nested"],
        { name: "valid_chat_tool", description: "Valid" },
      ]),
      true,
      null,
      "openai",
    );

    expect(claudeChatTranslated.tools).toHaveLength(1);
    expect(claudeChatTranslated.tools[0].function.name).toBe("valid_chat_tool");

    const openaiTranslated = translateRequest(
      FORMATS.OPENAI,
      FORMATS.OPENAI_RESPONSES,
      "gpt-5.3-codex",
      {
        model: "gpt-5.3-codex",
        messages: [{ role: "user", content: "Hi" }],
        tools: [
          null,
          "bad-tool",
          ["nested"],
          { type: "function", function: { name: "valid_tool" } },
        ],
      },
      true,
      null,
      "codex",
    );

    expect(openaiTranslated.tools).toHaveLength(1);
    expect(openaiTranslated.tools[0].name).toBe("valid_tool");
    expect(openaiTranslated.tools[0].strict).toBeUndefined();
  });

  it("defaults omitted description and input_schema while preserving provided values", () => {
    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-4o",
      claudeRequest([
        { name: "minimal_tool" },
        {
          name: "full_tool",
          description: "Has description",
          input_schema: OPTIONAL_PARAM_SCHEMA,
        },
      ]),
      true,
      null,
      "openai",
    );

    expect(translated.tools).toEqual([
      {
        type: "function",
        function: {
          name: "minimal_tool",
          description: "",
          parameters: { type: "object", properties: {} },
        },
      },
      {
        type: "function",
        function: {
          name: "full_tool",
          description: "Has description",
          parameters: OPTIONAL_PARAM_SCHEMA,
        },
      },
    ]);
  });
});
