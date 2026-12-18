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
  it.each([
    [
      "Claude -> Responses/Codex defaults omitted strict to false and keeps explicit strict",
      FORMATS.CLAUDE,
      claudeRequest([
        { name: "omitted_tool", description: "No strict", input_schema: OPTIONAL_PARAM_SCHEMA },
        {
          name: "strict_true",
          description: "Strict true",
          input_schema: OPTIONAL_PARAM_SCHEMA,
          strict: true,
        },
        {
          name: "strict_false",
          description: "Strict false",
          input_schema: OPTIONAL_PARAM_SCHEMA,
          strict: false,
        },
      ]),
      [false, true, false],
      [true, true, true],
    ],
    [
      "OpenAI Chat -> Responses/Codex keeps omitted strict absent and preserves explicit strict",
      FORMATS.OPENAI,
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
              name: "strict_true",
              description: "Strict true",
              parameters: OPTIONAL_PARAM_SCHEMA,
              strict: true,
            },
          },
          {
            type: "function",
            function: {
              name: "strict_false",
              description: "Strict false",
              parameters: OPTIONAL_PARAM_SCHEMA,
              strict: false,
            },
          },
        ],
      },
      [undefined, true, false],
      [false, true, true],
    ],
    [
      "OpenAI Responses -> Responses/Codex keeps omitted strict absent and preserves explicit strict",
      FORMATS.OPENAI_RESPONSES,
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
            name: "strict_true",
            description: "Strict true",
            parameters: OPTIONAL_PARAM_SCHEMA,
            strict: true,
          },
          {
            type: "function",
            name: "strict_false",
            description: "Strict false",
            parameters: OPTIONAL_PARAM_SCHEMA,
            strict: false,
          },
        ],
      },
      [undefined, true, false],
      [false, true, true],
    ],
  ])("%s", (_label, sourceFormat, body, expectedStricts, expectedHasStrict) => {
    const translated = translateRequest(
      sourceFormat,
      FORMATS.OPENAI_RESPONSES,
      "gpt-5.3-codex",
      body,
      true,
      null,
      "codex",
    );
    expect(translated.tools.map((t) => t.strict)).toEqual(expectedStricts);

    const codexBody = new CodexExecutor().transformRequest(
      "gpt-5.3-codex",
      structuredClone(translated),
      true,
      {},
    );
    expect(codexBody.tools.map((t) => t.strict)).toEqual(expectedStricts);
    expect(codexBody.tools.map((t) => Object.hasOwn(t, "strict"))).toEqual(expectedHasStrict);
  });

  it("Claude -> Chat Completions omits strict on all tools", () => {
    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-4o",
      claudeRequest([
        { name: "omitted_strict", description: "No strict", input_schema: OPTIONAL_PARAM_SCHEMA },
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
    expect(translated.tools.map((t) => Object.hasOwn(t.function, "strict"))).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("fails open on malformed Claude tools bound for Responses and Chat", () => {
    const toResponses = translateRequest(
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
    expect(toResponses.tools).toEqual([
      expect.objectContaining({ name: "non_boolean_strict", strict: false }),
      expect.objectContaining({ name: "null_strict", strict: false }),
    ]);

    const toChat = translateRequest(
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
    expect(toChat.tools).toHaveLength(1);
    expect(toChat.tools[0].function.name).toBe("valid_chat_tool");
  });

  it("fails open on malformed OpenAI Chat tools bound for Responses", () => {
    const translated = translateRequest(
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
    expect(translated.tools).toHaveLength(1);
    expect(translated.tools[0].name).toBe("valid_tool");
    expect(translated.tools[0].strict).toBeUndefined();
  });

  it("defaults omitted description and input_schema while preserving provided values", () => {
    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      "gpt-4o",
      claudeRequest([
        { name: "minimal_tool" },
        { name: "full_tool", description: "Has description", input_schema: OPTIONAL_PARAM_SCHEMA },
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
