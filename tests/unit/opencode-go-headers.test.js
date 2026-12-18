import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: fetchMock,
}));

import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { getExecutor } from "../../open-sse/executors/index.js";

const TRANSPORTS = [
  {
    format: "openai",
    baseUrl: "https://opencode.ai/inference/go/openai/v1/chat/completions",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  {
    format: "claude",
    baseUrl: "https://opencode.ai/inference/go/anthropic/v1/messages",
    auth: { combined: true, header: "x-api-key", scheme: "raw", anthropicVersion: true },
  },
  {
    format: "openai-responses",
    baseUrl: "https://opencode.ai/inference/go/openai/v1/responses",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
];

function makeCredentials(overrides = {}) {
  return {
    apiKey: "test-key",
    connectionId: "connection-a",
    rawHeaders: {},
    runtimeTransport: TRANSPORTS[0],
    ...overrides,
  };
}

function sessionHeaderFor(executor, overrides = {}) {
  const credentials = overrides.credentials || makeCredentials();
  const prepared = executor.prepareRequestCredentials({
    body: overrides.body || { messages: [{ role: "user", content: "hello" }] },
    credentials,
    providerSessionId: overrides.providerSessionId ?? "conversation-a",
    clientTool: overrides.clientTool ?? "claude",
  });
  return {
    credentials,
    prepared,
    session: executor.buildHeaders(prepared, true)["x-opencode-session"],
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  );
});

describe("OpenCode Go x-opencode-session headers", () => {
  it("emits request-local session headers without mutating caller credentials", () => {
    const executor = getExecutor("opencode-go");
    const credentials = makeCredentials();
    const snapshot = structuredClone(credentials);
    const { prepared, session } = sessionHeaderFor(executor, { credentials });

    expect(prepared).not.toBe(credentials);
    expect(session).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(credentials).toEqual(snapshot);
    expect(executor.buildHeaders(credentials, true)["x-opencode-session"]).not.toBe(session);
  });

  it("preserves valid native x-opencode-session case-insensitively and hashes oversized ones", () => {
    const executor = getExecutor("opencode-go");

    const native = sessionHeaderFor(executor, {
      credentials: makeCredentials({ rawHeaders: { "X-OpenCode-Session": " native-session-a " } }),
    });
    expect(native.session).toBe("native-session-a");

    const oversized = sessionHeaderFor(executor, {
      credentials: makeCredentials({ rawHeaders: { "x-opencode-session": "x".repeat(257) } }),
    });
    expect(oversized.session).toMatch(/^ses_[0-9a-f]{32}$/);
  });

  it("keeps one conversation stable across transports while isolating conversations and tools", () => {
    const executor = getExecutor("opencode-go");
    const acrossTransports = TRANSPORTS.map(
      (runtimeTransport) =>
        sessionHeaderFor(executor, { credentials: makeCredentials({ runtimeTransport }) }).session,
    );
    expect(new Set(acrossTransports).size).toBe(1);
    expect(acrossTransports[0]).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(acrossTransports[0]).not.toContain("conversation-a");

    const convA = sessionHeaderFor(executor, { providerSessionId: "conversation-a" }).session;
    const convB = sessionHeaderFor(executor, { providerSessionId: "conversation-b" }).session;
    expect(convA).not.toBe(convB);

    const claude = sessionHeaderFor(executor, { clientTool: "claude" }).session;
    const codex = sessionHeaderFor(executor, { clientTool: "codex" }).session;
    expect(claude).not.toBe(codex);
  });

  it("uses a stable opaque connection fallback when no session is supplied", () => {
    const executor = getExecutor("opencode-go");
    const opts = {
      credentials: makeCredentials({ connectionId: "fallback-connection" }),
      providerSessionId: null,
      clientTool: null,
      body: { messages: [{ role: "user", content: "headerless" }] },
    };
    const first = sessionHeaderFor(executor, opts).session;
    const second = sessionHeaderFor(executor, opts).session;
    expect(first).toBe(second);
    expect(first).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(first).not.toContain("fallback-connection");
  });

  it("sends x-opencode-session on fetch requests and leaves unrelated default executors untouched", async () => {
    const executor = getExecutor("opencode-go");
    const credentials = makeCredentials();
    const result = await executor.execute({
      model: "glm-5.2",
      body: { messages: [{ role: "user", content: "hello" }] },
      stream: false,
      credentials,
      providerSessionId: "conversation-fetch",
      clientTool: "codex",
    });

    expect(result.headers["x-opencode-session"]).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].headers["x-opencode-session"]).toBe(
      result.headers["x-opencode-session"],
    );

    const unrelated = new DefaultExecutor("openai").buildHeaders({ apiKey: "test-key" }, false);
    expect(unrelated["x-opencode-session"]).toBeUndefined();
  });
});
