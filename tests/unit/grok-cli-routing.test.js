import { describe, it, expect, beforeEach } from "vite-plus/test";
import { GrokCliExecutor } from "../../open-sse/executors/grok-cli.js";
import { getExecutor, hasSpecializedExecutor } from "../../open-sse/executors/index.js";
import { PROVIDERS, PROVIDER_OAUTH, PROVIDER_MODELS } from "../../open-sse/providers/index.js";
import { getModelUpstreamId } from "../../open-sse/config/providerModels.js";
import { getModelInfoCore, resolveProviderAlias } from "../../open-sse/services/model.js";
import { OAUTH_PROVIDERS } from "../../src/shared/constants/providers.js";

let sessionSeq = 0;
const uniqueConn = (prefix) => `${prefix}-${++sessionSeq}`;

describe("grok-cli registry", () => {
  it("registers transport, oauth, dashboard metadata, aliases, and effort virtual models", async () => {
    const cfg = PROVIDERS["grok-cli"];
    expect(cfg).toMatchObject({
      baseUrl: "https://cli-chat-proxy.grok.com/v1/responses",
      format: "openai-responses",
      forceStream: true,
      tokenAuth: "xai-grok-cli",
    });

    const oauth = PROVIDER_OAUTH["grok-cli"];
    expect(oauth.clientId).toBe("b1a00492-073a-47ea-816f-4c329264a828");
    expect(oauth.deviceCodeUrl).toContain("auth.x.ai");
    expect(oauth.scope).toContain("grok-cli:access");
    expect(oauth.scope).toContain("conversations:write");
    expect(oauth.referrer).toBe("grok-build");

    expect(PROVIDER_MODELS.gcli?.some((m) => m.id === "grok-build")).toBe(true);
    expect(OAUTH_PROVIDERS["grok-cli"]?.name).toMatch(/Grok CLI/i);

    for (const alias of ["gcli", "gb", "grok-build", "grok-cli"]) {
      expect(resolveProviderAlias(alias)).toBe("grok-cli");
    }

    await expect(getModelInfoCore("grok-build", {})).resolves.toEqual({
      provider: "grok-cli",
      model: "grok-build",
    });

    for (const model of ["grok-4.5-high", "grok-4.5-medium", "grok-4.5-low", "grok-4.5"]) {
      expect(getModelUpstreamId("gcli", model)).toBe("grok-4.5");
    }
  });
});

describe("GrokCliExecutor", () => {
  let executor;

  beforeEach(() => {
    executor = new GrokCliExecutor();
  });

  it("registers specialized executor across id and aliases and targets cli-chat-proxy", () => {
    expect(hasSpecializedExecutor("grok-cli")).toBe(true);
    for (const id of ["grok-cli", "gcli", "gb"]) {
      expect(getExecutor(id)).toBeInstanceOf(GrokCliExecutor);
    }
    expect(executor.buildUrl()).toBe("https://cli-chat-proxy.grok.com/v1/responses");
  });

  it("emits CLI fingerprint, session, and account headers derived from transformed requests", () => {
    const creds = {
      connectionId: uniqueConn("hdr"),
      accessToken: "tok_test",
      providerSpecificData: { email: "u@example.com", userId: "uid-1", deviceId: "agent-1" },
      rawHeaders: { "x-session-id": uniqueConn("sess") },
    };
    executor.transformRequest(
      "grok-4.5",
      { model: "grok-4.5", input: [{ type: "message", role: "user", content: "hi" }] },
      true,
      creds,
    );

    const headers = executor.buildHeaders(creds, true);
    expect(headers.Authorization).toBe("Bearer tok_test");
    expect(headers.Accept).toBe("text/event-stream");
    expect(headers["x-xai-token-auth"]).toBeUndefined();
    expect(headers["x-grok-client-identifier"]).toBe("grok-shell");
    expect(headers["x-grok-client-version"]).toBe("1.0.44");
    expect(headers["x-grok-session-id"]).toBeTruthy();
    expect(headers["x-grok-conv-id"]).toBe(headers["x-grok-session-id"]);
    expect(headers["x-grok-req-id"]).toBeTruthy();
    expect(headers["x-grok-turn-idx"]).toBe("1");
    expect(headers["x-grok-agent-id"]).toBe("agent-1");
    expect(headers["x-grok-model-override"]).toBe("grok-4.5");
    expect(headers["x-compaction-at"]).toBeUndefined();
    expect(headers["x-email"]).toBe("u@example.com");
    expect(headers["x-userid"]).toBe("uid-1");
    expect(headers["x-authenticateresponse"]).toBeUndefined();
  });

  it("falls back to top-level email when providerSpecificData omits email and userId", () => {
    const creds = {
      connectionId: uniqueConn("top"),
      accessToken: "tok_test",
      email: "top@example.com",
      providerSpecificData: { authMethod: "device_code" },
    };
    executor.transformRequest("grok-4.5", { model: "grok-4.5", input: "hi" }, true, creds);

    const headers = executor.buildHeaders(creds, true);
    expect(headers["x-email"]).toBe("top@example.com");
    expect(headers["x-userid"]).toBeUndefined();
  });

  it("normalizes Responses body, flattens function tools, and preserves hosted tools", () => {
    const body = {
      model: "grok-4.5-high",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
      tools: [
        {
          type: "function",
          function: {
            name: "run_terminal_command",
            description: "Run bash",
            parameters: { type: "object", properties: { command: { type: "string" } } },
          },
        },
        { type: "web_search" },
        { type: "x_search" },
      ],
      temperature: 0.7,
      max_tokens: 100,
      user: "cursor-user",
    };

    const out = executor.transformRequest("grok-4.5-high", { ...body }, true, {
      connectionId: uniqueConn("norm"),
    });

    expect(out.model).toBe("grok-4.5");
    expect(out.stream).toBe(true);
    expect(out.store).toBe(false);
    expect(out.include).toContain("reasoning.encrypted_content");
    expect(out.reasoning).toEqual({ effort: "high", summary: "concise" });
    expect(out.messages).toBeUndefined();
    expect(out.max_tokens).toBeUndefined();
    expect(out.user).toBeUndefined();
    expect(Array.isArray(out.input)).toBe(true);
    expect(out.input.length).toBeGreaterThan(0);
    expect(executor.buildHeaders({ accessToken: "t" }, true)["x-grok-turn-idx"]).toBe("1");

    expect(out.tools).toHaveLength(3);
    expect(out.tools[0]).toMatchObject({ type: "function", name: "run_terminal_command" });
    expect(out.tools[0].parameters).toBeTruthy();
    expect(out.tools[0].function).toBeUndefined();
    expect(out.tools[1]).toEqual({ type: "web_search" });
    expect(out.tools[2]).toEqual({ type: "x_search" });
  });

  it("keeps role:system and strips non-native server ids and item references", () => {
    const out = executor.transformRequest(
      "grok-4.5",
      {
        model: "grok-4.5",
        input: [
          { type: "message", role: "system", content: "You are Grok" },
          { type: "message", role: "user", content: "hi", id: "msg_server_id" },
          { type: "item_reference", id: "rs_abc" },
          "rs_should_drop",
        ],
        reasoning_effort: "medium",
      },
      true,
      { connectionId: uniqueConn("sys") },
    );

    expect(out.input).toHaveLength(2);
    expect(out.input[0].role).toBe("system");
    expect(out.input[1].id).toBeUndefined();
    expect(out.reasoning.effort).toBe("medium");
  });

  it("normalizes cross-provider tool and reasoning history and drops orphaned outputs", () => {
    const out = executor.transformRequest(
      "grok-4.5",
      {
        model: "grok-4.5",
        input: [
          { type: "message", role: "user", content: "continue" },
          {
            type: "reasoning",
            id: "rs_07fe505b3114f180016a5698411c448191bdcdcba678464461",
            encrypted_content: "openai-ciphertext",
            summary: [],
            internal_chat_message_metadata_passthrough: { turn_id: "turn-1" },
          },
          {
            type: "custom_tool_call",
            id: "ctc_openai",
            call_id: "call-custom",
            name: "exec",
            input: "run this",
            internal_chat_message_metadata_passthrough: { turn_id: "turn-1" },
          },
          {
            type: "custom_tool_call_output",
            call_id: "call-custom",
            output: [
              { type: "input_text", text: "first" },
              { type: "input_text", text: "second" },
            ],
          },
          {
            type: "function_call_output",
            call_id: "call-function",
            output: [{ type: "input_text", text: "function result" }],
          },
        ],
        tools: [{ type: "custom", name: "exec", description: "Run command" }],
      },
      true,
      { connectionId: uniqueConn("cross") },
    );

    expect(out.input.some((item) => item.type === "reasoning")).toBe(false);
    expect(out.input[1]).toEqual({
      type: "function_call",
      call_id: "call-custom",
      name: "exec",
      arguments: JSON.stringify({ input: "run this" }),
    });
    expect(out.input[2]).toEqual({
      type: "function_call_output",
      call_id: "call-custom",
      output: JSON.stringify([
        { type: "input_text", text: "first" },
        { type: "input_text", text: "second" },
      ]),
    });
    expect(out.input.some((item) => item.call_id === "call-function")).toBe(false);
    expect(out.tools[0].parameters).toEqual({
      type: "object",
      properties: { input: { type: "string", description: expect.any(String) } },
      required: ["input"],
      additionalProperties: false,
    });
  });

  it("stringifies structured outputs and removes invalid custom tool calls", () => {
    const out = executor.transformRequest(
      "grok-4.5",
      {
        model: "grok-4.5",
        input: [
          { type: "function_call", call_id: "call-array", name: "array_tool", arguments: "{}" },
          { type: "function_call_output", call_id: "call-array", output: [1, 2] },
          { type: "function_call", call_id: "call-null", name: "null_tool", arguments: "{}" },
          { type: "function_call_output", call_id: "call-null", output: null },
          { type: "custom_tool_call", call_id: "call-invalid", input: "missing name" },
          { type: "custom_tool_call_output", call_id: "call-invalid", output: "orphan" },
        ],
      },
      true,
      { connectionId: uniqueConn("struct") },
    );

    const outputs = out.input.filter((item) => item.type === "function_call_output");
    expect(outputs).toEqual([
      { type: "function_call_output", call_id: "call-array", output: "[1,2]" },
      { type: "function_call_output", call_id: "call-null", output: "null" },
    ]);
    expect(out.input.some((item) => item.call_id === "call-invalid")).toBe(false);
  });

  it("preserves native Grok encrypted reasoning and UUID item ids while stripping passthrough metadata", () => {
    const reasoningId = "rs_3e3f6187-892a-96db-893b-904eff019e19";
    const messageId = "msg_3e3f6187-892a-96db-893b-904eff019e19";
    const functionId = "fc_3e3f6187-892a-96db-893b-904eff019e19";
    const out = executor.transformRequest(
      "grok-4.5",
      {
        model: "grok-4.5",
        input: [
          {
            type: "reasoning",
            id: reasoningId,
            status: "completed",
            encrypted_content: "grok-ciphertext",
            summary: [],
            internal_chat_message_metadata_passthrough: { turn_id: "turn-2" },
          },
          { type: "message", id: messageId, role: "assistant", content: "done" },
          {
            type: "function_call",
            id: functionId,
            call_id: "native-call",
            name: "wait",
            arguments: "{}",
          },
          { type: "function_call_output", call_id: "native-call", output: "done" },
          { type: "message", role: "user", content: "next" },
        ],
      },
      true,
      { connectionId: uniqueConn("native") },
    );

    expect(out.input[0]).toMatchObject({
      type: "reasoning",
      id: reasoningId,
      encrypted_content: "grok-ciphertext",
    });
    expect(out.input[0].internal_chat_message_metadata_passthrough).toBeUndefined();
    expect(out.input[1].id).toBe(messageId);
    expect(out.input[2].id).toBe(functionId);
  });

  it.each([
    ["none", "high"],
    ["minimal", "high"],
    ["ultra", "high"],
    ["max", "xhigh"],
    ["xhigh", "xhigh"],
    ["low", "low"],
    ["medium", "medium"],
  ])("maps reasoning effort %s to %s on supported models", (inputEffort, expectedEffort) => {
    const out = executor.transformRequest(
      "grok-4.5",
      { model: "grok-4.5", input: "hi", reasoning: { effort: inputEffort, summary: "detailed" } },
      true,
      { connectionId: uniqueConn("effort") },
    );
    expect(out.reasoning).toEqual({ effort: expectedEffort, summary: "detailed" });
  });

  it("omits reasoning effort for unsupported models", () => {
    for (const model of ["grok-build", "grok-composer-2.5-fast"]) {
      const out = executor.transformRequest(
        model,
        { model, input: "hi", reasoning: { effort: "max" } },
        true,
        { connectionId: uniqueConn("no-effort") },
      );
      expect(out.reasoning).toEqual({ summary: "concise" });
      expect(out.include).toContain("reasoning.encrypted_content");
    }
  });

  it("drops stale tool_choice without tools and converts custom tool_choice to function", () => {
    const noTools = executor.transformRequest(
      "grok-build",
      { model: "grok-build", input: "hi", tool_choice: "auto" },
      true,
      { connectionId: uniqueConn("tools-none") },
    );
    expect(noTools.tool_choice).toBeUndefined();

    const custom = executor.transformRequest(
      "grok-build",
      {
        model: "grok-build",
        input: "hi",
        tools: [{ type: "custom", name: "apply_patch", description: "Patch files" }],
        tool_choice: { type: "custom", name: "apply_patch" },
      },
      true,
      { connectionId: uniqueConn("tools-custom") },
    );
    expect(custom.tools).toEqual([
      expect.objectContaining({ type: "function", name: "apply_patch" }),
    ]);
    expect(custom.tool_choice).toEqual({ type: "function", name: "apply_patch" });
  });

  it("advances x-grok-turn-idx monotonically per session and stays stable on retry of same body", () => {
    const creds = {
      connectionId: uniqueConn("turn"),
      rawHeaders: { "x-session-id": uniqueConn("stable-sess") },
    };

    const turn1Body = {
      model: "grok-4.5",
      input: [
        { type: "message", role: "system", content: "sys" },
        { type: "message", role: "user", content: "hi" },
      ],
    };
    executor.transformRequest("grok-4.5", turn1Body, true, creds);
    const h1 = executor.buildHeaders({ accessToken: "t" }, true);
    expect(h1["x-grok-turn-idx"]).toBe("1");
    expect(h1["x-grok-session-id"]).toBeTruthy();
    expect(h1["x-grok-conv-id"]).toBe(h1["x-grok-session-id"]);

    executor.transformRequest("grok-4.5", turn1Body, true, creds);
    expect(executor.buildHeaders({ accessToken: "t" }, true)["x-grok-turn-idx"]).toBe("1");

    executor.transformRequest(
      "grok-4.5",
      {
        model: "grok-4.5",
        input: [
          { type: "message", role: "system", content: "sys" },
          { type: "message", role: "user", content: "hi" },
          { type: "message", role: "assistant", content: "hello" },
          { type: "message", role: "user", content: "next" },
        ],
      },
      true,
      creds,
    );
    const h2 = executor.buildHeaders({ accessToken: "t" }, true);
    expect(h2["x-grok-session-id"]).toBe(h1["x-grok-session-id"]);
    expect(h2["x-grok-turn-idx"]).toBe("2");

    executor.transformRequest(
      "grok-4.5",
      { model: "grok-4.5", input: [{ type: "message", role: "user", content: "only latest" }] },
      true,
      creds,
    );
    expect(executor.buildHeaders({ accessToken: "t" }, true)["x-grok-turn-idx"]).toBe("3");
  });

  it("keeps fallback session stable when assistant history appears", () => {
    const creds = { connectionId: uniqueConn("fallback"), rawHeaders: {} };
    executor.transformRequest(
      "grok-build",
      { model: "grok-build", input: [{ type: "message", role: "user", content: "first" }] },
      true,
      creds,
    );
    const firstSession = executor.buildHeaders({ accessToken: "t" }, true)["x-grok-session-id"];

    executor.transformRequest(
      "grok-build",
      {
        model: "grok-build",
        input: [
          { type: "message", role: "user", content: "first" },
          { type: "message", role: "assistant", content: "x".repeat(100) },
          { type: "message", role: "user", content: "second" },
        ],
      },
      true,
      creds,
    );
    const secondHeaders = executor.buildHeaders({ accessToken: "t" }, true);
    expect(secondHeaders["x-grok-session-id"]).toBe(firstSession);
    expect(secondHeaders["x-grok-turn-idx"]).toBe("2");
  });

  it("evicts oldest session turn counter once the store exceeds its 5000-session bound", () => {
    const oldestSession = uniqueConn("evict-oldest");
    const oldestCreds = {
      connectionId: uniqueConn("evict"),
      rawHeaders: { "x-session-id": oldestSession },
    };
    executor.transformRequest(
      "grok-build",
      {
        model: "grok-build",
        input: [
          { type: "message", role: "user", content: "u1" },
          { type: "message", role: "user", content: "u2" },
        ],
      },
      true,
      oldestCreds,
    );
    expect(executor.buildHeaders({ accessToken: "t" }, true)["x-grok-turn-idx"]).toBe("2");

    for (let i = 0; i < 5005; i += 1) {
      executor.transformRequest(
        "grok-build",
        { model: "grok-build", input: [{ type: "message", role: "user", content: "hi" }] },
        true,
        { connectionId: "evict-fill", rawHeaders: { "x-session-id": `evict-fill-${i}` } },
      );
    }

    executor.transformRequest(
      "grok-build",
      { model: "grok-build", input: [{ type: "message", role: "user", content: "after-evict" }] },
      true,
      oldestCreds,
    );
    expect(executor.buildHeaders({ accessToken: "t" }, true)["x-grok-turn-idx"]).toBe("1");
  });

  it("surfaces 402 spending-limit errors via parseError", () => {
    const err = executor.parseError(
      { status: 402 },
      JSON.stringify({
        code: "personal-team-blocked:spending-limit",
        error: "You have run out of credits",
      }),
    );
    expect(err.status).toBe(402);
    expect(err.code).toBe("personal-team-blocked:spending-limit");
    expect(err.message).toMatch(/credits/i);
  });
});
