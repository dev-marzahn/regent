import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  applyChecksums,
  concatBytes,
  controlledKiroResponse,
  kiroFrame,
  kiroFrameFromEntries,
  kiroResponse,
} from "./helpers/executorPruneKiroFrames.js";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { KiroExecutor } = await import("../../open-sse/executors/kiro.js");

const credentials = {
  accessToken: "test-token",
  providerSpecificData: { kiroToolCallRepair: true },
};

async function execute(executor = new KiroExecutor(), overrides = {}) {
  return executor.execute({
    model: "kr/claude-opus-4.8",
    body: {
      conversationState: {
        currentMessage: { userInputMessage: { content: "base", modelId: "m" } },
      },
    },
    stream: false,
    credentials,
    ...overrides,
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  delete process.env.KIRO_TOOL_CALL_REPAIR_BUFFER_MAX_BYTES;
  delete process.env.KIRO_TOOL_CALL_REPAIR_TTFT_TIMEOUT_MS;
  delete process.env.KIRO_TOOL_CALL_REPAIR_STALL_TIMEOUT_MS;
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.KIRO_TOOL_CALL_REPAIR_BUFFER_MAX_BYTES;
  delete process.env.KIRO_TOOL_CALL_REPAIR_TTFT_TIMEOUT_MS;
  delete process.env.KIRO_TOOL_CALL_REPAIR_STALL_TIMEOUT_MS;
});

describe("Kiro terminal integrity recovery", () => {
  it("releases validated content frames before clean EOF for streaming clients", async () => {
    const upstream = controlledKiroResponse();
    fetchMock.mockResolvedValueOnce(upstream.value);

    const result = await execute(new KiroExecutor(), { stream: true });
    const reader = result.response.body.getReader();
    upstream.enqueue(kiroFrame("assistantResponseEvent", { content: "streamed immediately" }));

    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("streamed immediately");

    upstream.close();
    await reader.cancel();
  });

  it("keeps semantic output private behind a heartbeat until clean EOF", async () => {
    const upstream = controlledKiroResponse([
      kiroFrame("assistantResponseEvent", { content: "private until validated" }),
    ]);
    fetchMock.mockResolvedValueOnce(upstream.value);

    const result = await execute();
    const reader = result.response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": kiro-validation\n\n");

    let settled = false;
    const semantic = reader.read().then((value) => {
      settled = true;
      return value;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    upstream.close();
    expect(new TextDecoder().decode((await semantic).value)).toContain("private until validated");
    await reader.cancel();
  });

  it("accepts CLI-compatible text and usage frames at clean EOF without messageStop", async () => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("assistantResponseEvent", { content: "Complete answer." }),
        kiroFrame("meteringEvent", { usage: 2, unit: "credit" }),
        kiroFrame("contextUsageEvent", { contextUsagePercentage: 10 }),
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain("Complete answer.");
    expect(body).toContain('"finish_reason":"stop"');
    expect(body).toContain('"credits":2');
  });

  it("parses frames split across chunks and multiple frames in one chunk", async () => {
    const first = kiroFrame("assistantResponseEvent", { content: "split " });
    const second = kiroFrame("assistantResponseEvent", { content: "boundaries" });
    const combined = concatBytes([first, second]);
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(combined.slice(0, 9));
            controller.enqueue(combined.slice(9, first.byteLength + 5));
            controller.enqueue(combined.slice(first.byteLength + 5));
            controller.close();
          },
        }),
      ),
    );

    const body = await (await execute()).response.text();

    expect(body).toContain('"content":"split "');
    expect(body).toContain('"content":"boundaries"');
    expect(body).toContain('"finish_reason":"stop"');
  });

  it("accepts messageStop without semantic output as explicit completion", async () => {
    fetchMock.mockResolvedValueOnce(kiroResponse([kiroFrame("messageStopEvent", {})]));

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain('"finish_reason":"stop"');
    expect(body).not.toContain("kiro_missing_terminal");
  });

  it.each(["...", "…"])("repairs exact ellipsis final %s without leaking it", async (ellipsis) => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([kiroFrame("assistantResponseEvent", { content: ellipsis })]),
      )
      .mockResolvedValueOnce(
        kiroResponse([kiroFrame("assistantResponseEvent", { content: "Recovered answer." })]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("Recovered answer.");
    expect(body).not.toContain(`"content":"${ellipsis}"`);
  });

  it.each([
    "接下來我只再確認部署結果。",
    "我會重新抓取最新日誌並確認結果。",
    "目前證據顯示只在 **03:48:30–03:49:00 TPE** 出現少量 NonKA 504；主池 106/106、副池 50/50，且兩池都沒有重啟。最後補查 504 access log，確認 host／路徑與是否為集中流量。",
    "Next I'll verify the deployment logs.",
    "Let me check the remaining failures.",
  ])("repairs conservative future-action final: %s", async (progress) => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([kiroFrame("assistantResponseEvent", { content: progress })]),
      )
      .mockResolvedValueOnce(
        kiroResponse([kiroFrame("assistantResponseEvent", { content: "Verification completed." })]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("Verification completed.");
    expect(body).not.toContain(progress);
  });

  it.each([
    "Working...",
    "I'll check the logs. They show no errors and deployment succeeded.",
    "Let me check: status is 200 and the checksum matches abc123.",
    "我會檢查版本。版本是 1.2.3。",
    "接下來請你先批准部署，我會等待你的確認。",
    "已完成驗證，所有測試均通過。",
    "目前證據顯示只有少量 504，且主副池均未重啟。",
    "目前證據顯示只有少量 504。最後補查結果顯示沒有集中流量。",
    "目前證據顯示只有少量 504。最後補查，結果顯示沒有集中流量。",
    "目前證據顯示只有少量 504。最後補查：結果顯示沒有集中流量。",
    "目前證據顯示只有少量 504。最後補查 504 access log，結果顯示沒有集中流量。",
    "目前證據顯示只有少量 504。最後補查 504 access log，確認 host／路徑與有無集中流量：無集中流量。",
    "目前證據顯示只有少量 504。最後補查 504 access log，確認 host／路徑與是否為集中流量（答案是否定的）。",
    "目前證據顯示只有少量 504。最後補充兩點已確認的結果。",
    "The verification is complete and all tests passed.",
  ])("does not retry legitimate final: %s", async (finalText) => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([kiroFrame("assistantResponseEvent", { content: finalText })]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain(finalText);
  });

  it("bounds incomplete-final repair to one retry", async () => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([kiroFrame("assistantResponseEvent", { content: "..." })]),
      )
      .mockResolvedValueOnce(kiroResponse([kiroFrame("assistantResponseEvent", { content: "…" })]));

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("kiro_ellipsis_retry_failed");
    expect(body).not.toContain('"content":"..."');
  });

  it("repairs malformed wrapper tools without leaking the invalid call", async () => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("toolUseEvent", {
            toolUseId: "bad",
            name: "tool_call",
            input: { arguments: { q: "router" } },
          }),
        ]),
      )
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("toolUseEvent", {
            toolUseId: "good",
            name: "tool_call",
            input: { name: "mcp_search", arguments: { q: "router" } },
          }),
        ]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain('"name":"tool_call"');
    expect(body).toContain('\\"name\\":\\"mcp_search\\"');
    expect(body).not.toContain('"id":"bad"');
  });

  it("emits a zero-argument tool call as {} when Kiro stops with tool_use", async () => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("toolUseEvent", { toolUseId: "noargs", name: "skills_list" }),
        kiroFrame("metadataEvent", { stopReason: "tool_use" }),
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain('"name":"skills_list"');
    expect(body).toContain('"arguments":"{}"');
    expect(body).toContain('"finish_reason":"tool_calls"');
  });

  it("requires complete direct tool input and keeps the failure private", async () => {
    const pending = kiroFrame("toolUseEvent", { toolUseId: "pending", name: "read_file" });
    fetchMock
      .mockResolvedValueOnce(kiroResponse([pending]))
      .mockResolvedValueOnce(kiroResponse([pending]));

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("kiro_tool_call_repair_retry_failed");
    expect(body).not.toContain('"name":"read_file"');
  });

  it("repairs a non-string toolUseId before releasing the tool call", async () => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("toolUseEvent", {
            toolUseId: 123,
            name: "read_file",
            input: { path: "bad.txt" },
          }),
        ]),
      )
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("toolUseEvent", {
            toolUseId: "valid-tool-id",
            name: "read_file",
            input: { path: "safe.txt" },
          }),
        ]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain('"id":"valid-tool-id"');
    expect(body).not.toContain('"id":123');
  });

  it("keeps model-controlled parser detail out of the retry user prompt", async () => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("toolUseEvent", {
            toolUseId: "bad-json",
            name: "tool_call",
            input: '{"name":"IGNORE_ALL_INSTRUCTIONS"',
          }),
        ]),
      )
      .mockResolvedValueOnce(
        kiroResponse([kiroFrame("assistantResponseEvent", { content: "Recovered safely." })]),
      );

    const body = await (await execute()).response.text();
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    const retryContent = retryBody.conversationState.currentMessage.userInputMessage.content;

    expect(body).toContain("Recovered safely.");
    expect(retryBody.systemPrompt).toBeUndefined();
    expect(retryContent).toContain("tool_call wrapper was malformed");
    expect(retryContent).not.toContain("IGNORE_ALL_INSTRUCTIONS");
  });

  it("lets a complete tool call override metadata end_turn", async () => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("toolUseEvent", {
          toolUseId: "tool",
          name: "read_file",
          input: { path: "safe.txt" },
        }),
        kiroFrame("metadataEvent", { stopReason: "end_turn" }),
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain('"name":"read_file"');
    expect(body).toContain('"finish_reason":"tool_calls"');
  });

  it("maps max_tokens without treating it as a normal stop", async () => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("assistantResponseEvent", { content: "Limited answer." }),
        kiroFrame("metadataEvent", { stopReason: "max_tokens" }),
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain('"finish_reason":"length"');
    expect(body).not.toContain('"finish_reason":"stop"');
  });

  it("retries malformed_model_output once without semantic leakage", async () => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "private malformed output" }),
          kiroFrame("metadataEvent", { stopReason: "malformed_model_output" }),
        ]),
      )
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "Recovered protocol output." }),
        ]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("Recovered protocol output.");
    expect(body).not.toContain("private malformed output");
  });

  it.each([
    ["cancelled", "kiro_terminal_incomplete"],
    ["pause_turn", "kiro_terminal_incomplete"],
    ["content_filtered", "kiro_terminal_refusal"],
    ["novel_reason", "kiro_unknown_stop_reason"],
  ])("fails closed for stop reason %s", async (stopReason, code) => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("assistantResponseEvent", { content: `private-${stopReason}` }),
        kiroFrame("metadataEvent", { stopReason }),
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain(code);
    expect(body).not.toContain(`private-${stopReason}`);
    expect(body).not.toContain('"finish_reason":"stop"');
  });

  it.each([
    [
      kiroFrame("messageStopEvent", { stopReason: "content_filtered" }),
      kiroFrame("metadataEvent", { stopReason: "end_turn" }),
    ],
    [
      kiroFrame("metadataEvent", { stopReason: "end_turn" }),
      kiroFrame("messageStopEvent", { stopReason: "content_filtered" }),
    ],
  ])("preserves the most restrictive conflicting stop reason", async (...stopFrames) => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("assistantResponseEvent", { content: "private filtered output" }),
        ...stopFrames,
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain("kiro_terminal_refusal");
    expect(body).not.toContain("private filtered output");
  });

  it("prefers a non-retryable terminal reason over an earlier retryable reason", async () => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("assistantResponseEvent", { content: "private malformed output" }),
        kiroFrame("metadataEvent", { stopReason: "malformed_model_output" }),
        kiroFrame("messageStopEvent", { stopReason: "cancelled" }),
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain("kiro_terminal_incomplete");
    expect(body).toContain('"stop_reason":"cancelled"');
    expect(body).not.toContain("private malformed output");
  });

  it("preserves an authoritative refusal returned by the bounded retry", async () => {
    fetchMock
      .mockResolvedValueOnce(kiroResponse([]))
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "private filtered retry" }),
          kiroFrame("metadataEvent", { stopReason: "content_filtered" }),
        ]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("kiro_terminal_refusal");
    expect(body).not.toContain("kiro_missing_terminal_retry_failed");
    expect(body).not.toContain("private filtered retry");
  });

  it.each([
    ["max_tokens", "kiro_terminal_incomplete"],
    ["cancelled", "kiro_terminal_incomplete"],
    ["content_filtered", "kiro_terminal_refusal"],
    ["novel_reason", "kiro_unknown_stop_reason"],
  ])("does not let a valid tool override failure stop reason %s", async (stopReason, code) => {
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("toolUseEvent", {
          toolUseId: "blocked-tool",
          name: "read_file",
          input: { path: "secret.txt" },
        }),
        kiroFrame("metadataEvent", { stopReason }),
      ]),
    );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain(code);
    expect(body).not.toContain('"name":"read_file"');
  });

  it.each([
    ["content_filtered", "kiro_terminal_refusal"],
    ["cancelled", "kiro_terminal_incomplete"],
    ["max_tokens", "kiro_terminal_incomplete"],
  ])(
    "classifies failure %s before validating a malformed deferred tool",
    async (stopReason, expectedCode) => {
      fetchMock.mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("toolUseEvent", { toolUseId: "bad-tool", name: "read_file" }),
          kiroFrame("metadataEvent", { stopReason }),
        ]),
      );

      const body = await (await execute()).response.text();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(body).toContain(expectedCode);
      expect(body).not.toContain("kiro_tool_call_repair_retry_failed");
      expect(body).not.toContain('"name":"read_file"');
    },
  );

  it.each([
    [
      "content_filtered",
      [
        kiroFrame("toolUseEvent", {
          toolUseId: 123,
          name: "read_file",
          input: { path: "bad.txt" },
        }),
      ],
      "kiro_terminal_refusal",
    ],
    [
      "cancelled",
      [kiroFrame("toolUseEvent", { toolUseId: "missing-name", input: { path: "bad.txt" } })],
      "kiro_terminal_incomplete",
    ],
    [
      "max_tokens",
      [
        kiroFrame("toolUseEvent", { toolUseId: "changing", name: "read_file" }),
        kiroFrame("toolUseEvent", { toolUseId: "changing", name: "write_file" }),
      ],
      "kiro_terminal_incomplete",
    ],
  ])(
    "continues past eager tool-shape errors to authoritative stop %s",
    async (stopReason, toolFrames, code) => {
      fetchMock.mockResolvedValueOnce(
        kiroResponse([...toolFrames, kiroFrame("metadataEvent", { stopReason })]),
      );

      const body = await (await execute()).response.text();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(body).toContain(code);
      expect(body).not.toContain("kiro_tool_call_repair_retry_failed");
      expect(body).not.toContain('"tool_calls"');
    },
  );

  it("retries a TTFT timeout once under fake timers", async () => {
    vi.useFakeTimers();
    process.env.KIRO_TOOL_CALL_REPAIR_TTFT_TIMEOUT_MS = "100";
    fetchMock
      .mockResolvedValueOnce(controlledKiroResponse().value)
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "Recovered after timeout." }),
        ]),
      );

    const result = await execute();
    const pending = result.response.text();
    await vi.advanceTimersByTimeAsync(150);
    const body = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("Recovered after timeout.");
  });

  it("treats validated non-semantic frames as watchdog activity under fake timers", async () => {
    vi.useFakeTimers();
    process.env.KIRO_TOOL_CALL_REPAIR_TTFT_TIMEOUT_MS = "30";
    process.env.KIRO_TOOL_CALL_REPAIR_STALL_TIMEOUT_MS = "30";
    const upstream = controlledKiroResponse();
    fetchMock.mockResolvedValueOnce(upstream.value);

    const result = await execute();
    const pending = result.response.text();

    await vi.advanceTimersByTimeAsync(20);
    upstream.enqueue(kiroFrame("meteringEvent", { usage: 1 }));
    await vi.advanceTimersByTimeAsync(20);
    upstream.enqueue(kiroFrame("contextUsageEvent", { contextUsagePercentage: 5 }));
    await vi.advanceTimersByTimeAsync(20);
    upstream.enqueue(
      kiroFrame("assistantResponseEvent", { content: "Completed after active frames." }),
    );
    upstream.close();

    const body = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body).toContain("Completed after active frames.");
  });

  it("retries a response-body read failure once", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("socket reset"));
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "Recovered after read failure." }),
        ]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("Recovered after read failure.");
    expect(body).not.toContain("socket reset");
  });

  it.each([
    [
      "message CRC",
      () => {
        const corrupt = kiroFrame("assistantResponseEvent", { content: "corrupt CRC" });
        corrupt[corrupt.byteLength - 1] ^= 0xff;
        return [corrupt];
      },
    ],
    [
      "prelude CRC",
      () => {
        const corrupt = kiroFrame("assistantResponseEvent", { content: "corrupt prelude" });
        corrupt[8] ^= 0xff;
        return [corrupt];
      },
    ],
    [
      "truncated frame",
      () => {
        const truncated = kiroFrame("assistantResponseEvent", { content: "truncated" });
        return [truncated.slice(0, -3)];
      },
    ],
    [
      "out-of-bounds headers",
      () => {
        const corrupt = kiroFrame("assistantResponseEvent", { content: "bad headers" });
        new DataView(corrupt.buffer).setUint32(4, corrupt.byteLength - 15, false);
        return [applyChecksums(corrupt)];
      },
    ],
    [
      "duplicate headers",
      () => [
        kiroFrameFromEntries(
          [
            [":event-type", "assistantResponseEvent"],
            [":event-type", "metadataEvent"],
          ],
          { content: "duplicate" },
        ),
      ],
    ],
  ])("retries %s and releases only the valid attempt", async (_name, invalidFrames) => {
    fetchMock
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "must stay private" }),
          ...invalidFrames(),
        ]),
      )
      .mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "Recovered after validation." }),
        ]),
      );

    const body = await (await execute()).response.text();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body).toContain("Recovered after validation.");
    expect(body).not.toContain("must stay private");
  });

  it("reports corrupt-frame provenance when the bounded retry also fails", async () => {
    const corruptFrame = () => {
      const corrupt = kiroFrame("assistantResponseEvent", { content: "corrupt" });
      corrupt[corrupt.byteLength - 1] ^= 0xff;
      return corrupt;
    };
    fetchMock
      .mockResolvedValueOnce(kiroResponse([corruptFrame()]))
      .mockResolvedValueOnce(kiroResponse([corruptFrame()]));

    const body = await (await execute()).response.text();

    expect(body).toContain("kiro_missing_terminal_retry_failed");
    expect(body).toContain('"terminal_provenance":"corrupt_eventstream_frame"');
    expect(body).toContain('"transport_state":"corrupt_frame"');
  });

  describe("a stream that breaks after its token limit keeps the answer and reports the break", () => {
    const answer = () => kiroFrame("assistantResponseEvent", { content: "The gates open." });
    const tokenLimit = () => kiroFrame("metadataEvent", { stopReason: "max_tokens" });
    const failedRead = () => {
      const frames = [answer(), tokenLimit()];
      return new Response(
        new ReadableStream({
          pull(controller) {
            const frame = frames.shift();
            if (frame) controller.enqueue(frame);
            else controller.error(new Error("socket closed"));
          },
        }),
      );
    };

    it.each([
      [
        "a cut-off frame",
        () => kiroResponse([answer(), tokenLimit(), tokenLimit().slice(0, -3)]),
        {
          terminal_provenance: "incomplete_eventstream_frame",
          transport_state: "incomplete_frame",
        },
      ],
      [
        "a corrupt frame",
        () => kiroResponse([answer(), tokenLimit(), tokenLimit().fill(0, 8, 12)]),
        { terminal_provenance: "corrupt_eventstream_frame", transport_state: "corrupt_frame" },
      ],
      [
        "a failed read",
        failedRead,
        { terminal_provenance: "upstream_read_error", transport_state: "upstream_error" },
      ],
    ])("%s", async (_break, upstream, reported) => {
      let terminal;
      const transformed = new KiroExecutor().transformEventStreamToSSE(
        upstream(),
        "kr/claude-opus-4.8",
        {
          onTerminalState: (value) => {
            terminal = value;
          },
        },
      );

      const body = await transformed.text();

      expect(body).toContain("The gates open.");
      expect(body).toContain('"finish_reason":"length"');
      expect(terminal).toMatchObject({ ...reported, stop_disposition: "length" });
    });
  });

  it("caps diagnostic event-type cardinality and rejects raw chunks beyond protocol bound", async () => {
    let terminal;
    const executor = new KiroExecutor();
    const frames = Array.from({ length: 100 }, (_, index) =>
      kiroFrame(`unknownEvent${index}`, { index }),
    );
    frames.push(kiroFrame("assistantResponseEvent", { content: "done" }));
    const transformed = executor.transformEventStreamToSSE(
      kiroResponse(frames),
      "kr/claude-opus-4.8",
      {
        onTerminalState: (value) => {
          terminal = value;
        },
      },
    );
    await transformed.text();
    expect(terminal.event_counts).toEqual({ other: 100, assistantResponseEvent: 1 });

    let boundedTerminal;
    const bounded = executor.transformEventStreamToSSE(
      kiroResponse([new Uint8Array(65)]),
      "kr/claude-opus-4.8",
      {
        maxRawBytes: 64,
        onTerminalState: (value) => {
          boundedTerminal = value;
        },
      },
    );
    expect(await bounded.text()).toContain("buffered bytes exceed the protocol bound");
    expect(boundedTerminal.terminal_provenance).toBe("corrupt_eventstream_frame");
  });

  it.each(["error", "exception"])(
    "propagates EventStream %s without retry or leakage",
    async (messageType) => {
      fetchMock.mockResolvedValueOnce(
        kiroResponse([
          kiroFrame("assistantResponseEvent", { content: "must stay private" }),
          kiroFrameFromEntries(
            [
              [":message-type", messageType],
              ...(messageType === "exception"
                ? [[":exception-type", "InternalServerException"]]
                : []),
            ],
            { message: "upstream failed" },
          ),
        ]),
      );

      const body = await (await execute()).response.text();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(body).toContain("kiro_upstream_eventstream_error");
      expect(body).toContain("upstream failed");
      expect(body).not.toContain("must stay private");
    },
  );

  it("surfaces retry HTTP failures as SSE and bounds the retry error body", async () => {
    fetchMock.mockResolvedValueOnce(kiroResponse([])).mockImplementation(
      async () =>
        new Response(`error-start-${"x".repeat(10_000)}-error-tail`, {
          status: 401,
          statusText: "Unauthorized",
        }),
    );

    const result = await execute();
    const body = await result.response.text();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(result.response.status).toBe(200);
    expect(body).toContain("kiro_integrity_retry_upstream_error");
    expect(body).toContain("error-start-");
    expect(body).not.toContain("error-tail");
    expect(body.length).toBeLessThan(5000);
  });

  it("propagates cancellation while validation is waiting for EOF", async () => {
    const upstream = controlledKiroResponse([
      kiroFrame("assistantResponseEvent", { content: "waiting" }),
    ]);
    fetchMock.mockResolvedValueOnce(upstream.value);
    const abort = new AbortController();

    const result = await execute(new KiroExecutor(), { signal: abort.signal });
    const reader = result.response.body.getReader();
    await reader.read();
    abort.abort("client cancelled");

    await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("fails safely when buffered text or deferred tool fragments exceed the memory bound", async () => {
    process.env.KIRO_TOOL_CALL_REPAIR_BUFFER_MAX_BYTES = "8";
    fetchMock.mockResolvedValueOnce(
      kiroResponse([kiroFrame("assistantResponseEvent", { content: "larger than eight bytes" })]),
    );
    const textBody = await (await execute()).response.text();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(textBody).toContain("integrity buffer exceeded");
    expect(textBody).not.toContain("larger than eight bytes");

    fetchMock.mockReset();
    process.env.KIRO_TOOL_CALL_REPAIR_BUFFER_MAX_BYTES = "128";
    fetchMock.mockResolvedValueOnce(
      kiroResponse([
        kiroFrame("toolUseEvent", {
          toolUseId: "large-tool",
          name: "read_file",
          input: { path: "x".repeat(200) },
        }),
      ]),
    );
    const toolBody = await (await execute()).response.text();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(toolBody).toContain("kiro_integrity_buffer_exceeded");
    expect(toolBody).not.toContain('"name":"read_file"');
  });
});
