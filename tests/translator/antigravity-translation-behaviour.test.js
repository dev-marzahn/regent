import { describe, expect, it } from "vite-plus/test";
import "./registerAll.js";
import { translateRequest, translateResponse, initState } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { ANTIGRAVITY_DEFAULT_SYSTEM } from "../../open-sse/config/appConstants.js";

const AG2O = (req) =>
  translateRequest(FORMATS.ANTIGRAVITY, FORMATS.OPENAI, "m", { request: req }, true, null, null);

describe("Antigravity translation and executor behaviour", () => {
  it("preserves mixed functionResponse and functionCall, matches id-less calls, and omits empty signature-only text", () => {
    const mixed = AG2O({
      contents: [
        {
          role: "model",
          parts: [
            { functionResponse: { id: "c1", name: "prev", response: { result: "done" } } },
            { functionCall: { id: "c2", name: "next", args: {} } },
          ],
        },
      ],
    });
    expect(JSON.stringify(mixed)).toContain('"next"');

    const matched = AG2O({
      contents: [
        { role: "model", parts: [{ functionCall: { name: "search", args: { q: "x" } } }] },
        {
          role: "user",
          parts: [{ functionResponse: { name: "search", response: { result: "r" } } }],
        },
      ],
    });
    const asst = matched.messages.find((m) => m.tool_calls);
    const tool = matched.messages.find((m) => m.role === "tool");
    expect(tool?.tool_call_id).toBe(asst?.tool_calls?.[0]?.id);

    const sigOnly = AG2O({
      contents: [{ role: "model", parts: [{ thoughtSignature: "sig", text: "" }] }],
    });
    const sigAsst = sigOnly.messages.find((m) => m.role === "assistant");
    const content = sigAsst?.content;
    const hasEmpty = Array.isArray(content)
      ? content.some((c) => c.type === "text" && c.text === "")
      : content === "";
    expect(hasEmpty).toBe(false);
  });

  it("includes Anthropic index on Antigravity-to-Claude tool call input_json_delta", () => {
    const state = initState(FORMATS.CLAUDE);
    const events = translateResponse(
      FORMATS.ANTIGRAVITY,
      FORMATS.CLAUDE,
      {
        response: {
          responseId: "resp-1",
          modelVersion: "gemini-pro-agent",
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ functionCall: { name: "bash", args: { command: "git status" } } }],
              },
              finishReason: "STOP",
              index: 0,
            },
          ],
        },
      },
      state,
    );

    const jsonDelta = events.find(
      (event) => event.type === "content_block_delta" && event.delta?.type === "input_json_delta",
    );
    expect(jsonDelta).toMatchObject({ index: expect.any(Number) });
    expect(JSON.parse(jsonDelta.delta.partial_json)).toEqual({ command: "git status" });
  });

  it("strips optional annotations from nested tool schemas", () => {
    for (const annotation of ["optional", "~optional"]) {
      const out = new AntigravityExecutor().transformRequest(
        "gemini-2.5-pro",
        {
          request: {
            contents: [{ role: "user", parts: [{ text: "hi" }] }],
            tools: [
              {
                functionDeclarations: [
                  {
                    name: "lookup",
                    description: "Lookup a value",
                    parameters: {
                      type: "object",
                      properties: {
                        query: {
                          type: "string",
                          description: "Search query",
                          [annotation]: true,
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
        true,
        { projectId: "project-1", connectionId: "conn-1" },
      );
      expect(out.request.tools[0].functionDeclarations[0].parameters.properties.query).toEqual({
        type: "string",
        description: "Search query",
      });
    }
  });

  it("leads systemInstruction with the Antigravity identity while preserving user system text", () => {
    for (const model of ["gemini-3.5-flash-low", "claude-opus-4-6-thinking"]) {
      const credentials = { projectId: "project-1", connectionId: "conn-1" };
      const envelope = translateRequest(
        FORMATS.OPENAI,
        FORMATS.ANTIGRAVITY,
        model,
        {
          messages: [
            { role: "system", content: "USER_SYSTEM_PROMPT" },
            { role: "user", content: "hello" },
          ],
        },
        true,
        credentials,
        "antigravity",
      );
      const out = new AntigravityExecutor().transformRequest(model, envelope, true, credentials);
      const system = JSON.stringify(out.request.systemInstruction);
      expect(system).toContain("USER_SYSTEM_PROMPT");
      expect(out.request.systemInstruction.parts[0].text).toBe(ANTIGRAVITY_DEFAULT_SYSTEM);
      expect(system).not.toContain("Please ignore the following [ignore]");
    }
  });
});
