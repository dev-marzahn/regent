import { describe, it, expect } from "vite-plus/test";
import {
  openaiToOpenAIResponsesRequest,
  openaiResponsesToOpenAIRequest,
} from "../../open-sse/translator/request/openai-responses.js";
import { GrokCliExecutor } from "../../open-sse/executors/grok-cli.js";
import { translateRequest } from "../../open-sse/translator/index.js";

describe("openai and responses multi-turn reasoning", () => {
  it("re-emits reasoning item with summary and encrypted_content on openai to responses", () => {
    const body = {
      model: "grok-4.5",
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: "hello",
          reasoning_content: "thinking hard about greeting",
          encrypted_content: "enc_blob_turn1",
        },
        { role: "user", content: "next" },
      ],
    };

    const out = openaiToOpenAIResponsesRequest("grok-4.5", body, true, null);
    expect(out.store).toBe(false);

    const reasoning = out.input.filter((i) => i.type === "reasoning");
    expect(reasoning).toHaveLength(1);
    expect(reasoning[0].encrypted_content).toBe("enc_blob_turn1");
    expect(reasoning[0].summary?.[0]?.text).toMatch(/thinking hard/);

    const types = out.input.map((i) => i.type || i.role);
    expect(types).toEqual(["message", "reasoning", "message", "message"]);
    expect(out.input[0].role).toBe("user");
    expect(out.input[2].role).toBe("assistant");
    expect(out.input[3].role).toBe("user");
  });

  it("accepts reasoning_encrypted_content alias on assistant messages", () => {
    const out = openaiToOpenAIResponsesRequest(
      "m",
      {
        messages: [
          {
            role: "assistant",
            content: "ok",
            reasoning_encrypted_content: "alt_enc",
          },
        ],
      },
      true,
      null,
    );
    expect(out.input.find((i) => i.type === "reasoning")?.encrypted_content).toBe("alt_enc");
  });

  it("attaches reasoning_content and encrypted_content to assistant on responses to openai", () => {
    const body = {
      model: "grok-4.5",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "plan A" }],
          encrypted_content: "enc_xyz",
        },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "hello" }],
        },
      ],
    };

    const out = openaiResponsesToOpenAIRequest("grok-4.5", body, true, null);
    const assistant = out.messages.find((m) => m.role === "assistant");
    expect(assistant).toBeTruthy();
    expect(assistant.reasoning_content).toBe("plan A");
    expect(assistant.encrypted_content).toBe("enc_xyz");
  });

  it("attaches the text of a reasoning item to the assistant message on responses to openai", () => {
    const body = {
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "17+26?" }] },
        {
          type: "reasoning",
          id: "rs_1",
          content: [{ type: "reasoning_text", text: "17 + 26 = 43" }],
        },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "43" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Again?" }] },
      ],
    };

    const { messages } = openaiResponsesToOpenAIRequest("deepseek-reasoner", body, false, null);
    expect(messages).toHaveLength(3);
    expect(messages.find((m) => m.role === "assistant").reasoning_content).toContain("43");
  });

  it("adds no reasoning_content without a reasoning item on responses to openai", () => {
    const body = {
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "17+26?" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "43" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Again?" }] },
      ],
    };

    const { messages } = openaiResponsesToOpenAIRequest("deepseek-reasoner", body, false, null);
    const assistant = messages.find((m) => m.role === "assistant");
    expect(assistant.reasoning_content).toBeUndefined();
  });

  it("round-trips encrypted_content through openai, responses, and back", () => {
    const original = {
      model: "grok-4.5",
      messages: [
        { role: "user", content: "q1" },
        {
          role: "assistant",
          content: "a1",
          reasoning_content: "r1",
          encrypted_content: "ENC_KEEP_ME",
        },
        { role: "user", content: "q2" },
      ],
    };

    const responses = openaiToOpenAIResponsesRequest(
      "grok-4.5",
      structuredClone(original),
      true,
      null,
    );
    const back = openaiResponsesToOpenAIRequest("grok-4.5", responses, true, null);
    const again = openaiToOpenAIResponsesRequest("grok-4.5", back, true, null);

    expect(again.input.find((i) => i.type === "reasoning")?.encrypted_content).toBe("ENC_KEEP_ME");
  });

  it("preserves encrypted blob through translateRequest openai to openai-responses", () => {
    const body = {
      model: "grok-4.5",
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: "yo",
          reasoning_content: "why",
          encrypted_content: "blob_via_registry",
        },
        { role: "user", content: "go" },
      ],
    };
    const out = translateRequest(
      "openai",
      "openai-responses",
      "grok-4.5",
      structuredClone(body),
      true,
      {},
      "grok-cli",
    );
    expect(
      out.input.some((i) => i.type === "reasoning" && i.encrypted_content === "blob_via_registry"),
    ).toBe(true);
  });
});

describe("GrokCliExecutor multi-turn input", () => {
  it("keeps native Grok reasoning, system role, and native message ids", () => {
    const executor = new GrokCliExecutor();
    const body = {
      model: "grok-4.5",
      input: [
        { type: "message", role: "system", content: "You are Grok" },
        {
          type: "message",
          role: "user",
          content: "hi",
          id: "msg_3e3f6187-892a-96db-893b-904eff019e19",
        },
        {
          type: "reasoning",
          id: "rs_3e3f6187-892a-96db-893b-904eff019e19",
          summary: [{ type: "summary_text", text: "prior plan" }],
          encrypted_content: "enc_from_cli",
        },
        {
          type: "message",
          role: "assistant",
          content: "hello",
          id: "msg_4e3f6187-892a-96db-893b-904eff019e19",
        },
        { type: "message", role: "user", content: "again" },
      ],
      include: ["reasoning.encrypted_content"],
    };

    const out = executor.transformRequest("grok-4.5", structuredClone(body), true, {
      connectionId: "mt-isolated-1",
    });

    const reasoning = out.input.filter((i) => i.type === "reasoning");
    expect(reasoning).toHaveLength(1);
    expect(reasoning[0].encrypted_content).toBe("enc_from_cli");
    expect(reasoning[0].summary?.[0]?.text).toBe("prior plan");
    expect(reasoning[0].id).toBe("rs_3e3f6187-892a-96db-893b-904eff019e19");
    expect(out.input[0].role).toBe("system");

    const messageIds = out.input
      .filter((item) => item.type === "message" && item.id)
      .map((item) => item.id);
    expect(messageIds.length).toBeGreaterThanOrEqual(2);
    for (const id of messageIds) {
      expect(id).toMatch(/^msg_[0-9a-f-]{36}$/);
    }
    expect(out.include).toContain("reasoning.encrypted_content");
    expect(out.store).toBe(false);
  });

  it("drops foreign reasoning items and normalizes custom_tool_call items", () => {
    const executor = new GrokCliExecutor();
    const out = executor.transformRequest(
      "grok-4.5",
      {
        model: "grok-4.5",
        input: [
          { type: "message", role: "user", content: "run" },
          {
            type: "reasoning",
            id: "rs_non_uuid",
            summary: [{ type: "summary_text", text: "drop" }],
          },
          { type: "custom_tool_call", call_id: "call_1", name: "shell", input: "ls" },
        ],
      },
      true,
      { connectionId: "mt-isolated-2" },
    );

    expect(out.input.some((i) => i.type === "reasoning")).toBe(false);
    const call = out.input.find((i) => i.type === "function_call");
    expect(call).toMatchObject({
      type: "function_call",
      call_id: "call_1",
      name: "shell",
      arguments: JSON.stringify({ input: "ls" }),
    });
  });
});
