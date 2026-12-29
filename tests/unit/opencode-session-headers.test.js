import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as fc from "fast-check";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: fetchMock,
}));

import { getExecutor } from "../../open-sse/executors/index.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import {
  OPENCODE_SESSION_RE,
  generateSessionId,
  translateSessionId,
  stableSessionId,
} from "../../open-sse/executors/opencode.js";
import {
  generateSessionId as generateZenSessionId,
  translateSessionId as translateZenSessionId,
} from "../../open-sse/executors/opencode-zen.js";

function makeCredentials(overrides = {}) {
  return { connectionId: "conn_test", rawHeaders: {}, ...overrides };
}

function sessionHeader(executor, overrides = {}) {
  const credentials = overrides.credentials || makeCredentials();
  const prepared = executor.prepareRequestCredentials({
    body: overrides.body || {
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] }],
    },
    credentials,
    providerSessionId:
      overrides.providerSessionId === undefined ? "conversation-a" : overrides.providerSessionId,
    clientTool: overrides.clientTool ?? "claude",
  });
  return {
    credentials,
    prepared,
    session: executor.buildHeaders(prepared)["x-opencode-session"],
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("OpenCode session ID generation and translation", () => {
  it("generates canonical 30-char session IDs with deterministic time prefixes for a fixed clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);

    const first = generateSessionId(1_700_000_000_000);
    const second = generateSessionId(1_700_000_000_000);
    expect(first).toMatch(OPENCODE_SESSION_RE);
    expect(first).toHaveLength(30);
    expect(first.startsWith("ses_4301a97ffffe")).toBe(true);
    expect(second.startsWith("ses_4301a97ffffd")).toBe(true);

    const zen = generateZenSessionId(1_700_000_000_000);
    expect(zen).toMatch(OPENCODE_SESSION_RE);
    expect(zen.startsWith("ses_4301a97ffffe")).toBe(true);

    const fresh = translateSessionId("fresh-fixed-clock", "claude");
    expect(fresh).toMatch(OPENCODE_SESSION_RE);
    expect(fresh.startsWith("ses_4301a97ffffe")).toBe(true);
    expect(translateSessionId("fresh-fixed-clock", "claude")).toBe(fresh);

    expect(translateZenSessionId("claude:memo-a", "claude")).toBe("ses_68678e158ffe9k3CzXDw52JowS");
  });

  it("translates arbitrary raw session strings into canonical memoized IDs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);

    await fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (raw) => {
        for (const translate of [translateSessionId, translateZenSessionId]) {
          const translated = translate(raw, "claude");
          expect(translated).toMatch(OPENCODE_SESSION_RE);
          expect(translated).toHaveLength(30);
          expect(translate(raw, "claude")).toBe(translated);
        }
      }),
      { numRuns: 30 },
    );

    const valid = "ses_f534dfae8ffeCy4Ee4tLWNygDc";
    expect(translateSessionId(valid)).toBe(valid);
    expect(translateSessionId(`  ${valid}  `)).toBe(valid);
    expect(translateSessionId("claude:memo-a", "claude")).not.toBe(
      translateSessionId("claude:memo-b", "claude"),
    );
  });
});

describe("OpenCode Free executor session and User-Agent headers", () => {
  it("emits request-local session headers without mutating caller credentials", () => {
    const executor = getExecutor("opencode");
    const base = sessionHeader(executor);
    expect(base.prepared).not.toBe(base.credentials);
    expect(base.session).toMatch(OPENCODE_SESSION_RE);
  });

  it("preserves valid native x-opencode-session case-insensitively and replaces invalid ones", () => {
    const executor = getExecutor("opencode");
    const valid = "ses_f534dfae8ffeCy4Ee4tLWNygDc";

    expect(
      sessionHeader(executor, {
        credentials: makeCredentials({ rawHeaders: { "X-OpenCode-Session": ` ${valid} ` } }),
      }).session,
    ).toBe(valid);

    const replaced = sessionHeader(executor, {
      credentials: makeCredentials({
        rawHeaders: { "x-opencode-session": "invalid-session-uuid" },
      }),
    }).session;
    expect(replaced).toMatch(OPENCODE_SESSION_RE);
    expect(replaced).not.toBe("invalid-session-uuid");
  });

  it("keeps one conversation stable while isolating conversations and client tools", () => {
    const executor = getExecutor("opencode");
    const convA1 = sessionHeader(executor, {
      providerSessionId: "conv-a",
      clientTool: "claude",
    }).session;
    const convA2 = sessionHeader(executor, {
      providerSessionId: "conv-a",
      clientTool: "claude",
    }).session;
    const convB = sessionHeader(executor, {
      providerSessionId: "conv-b",
      clientTool: "claude",
    }).session;
    const codex = sessionHeader(executor, {
      providerSessionId: "conv-a",
      clientTool: "codex",
    }).session;
    expect(convA1).toBe(convA2);
    expect(convA1).not.toBe(convB);
    expect(convA1).not.toBe(codex);
  });

  it("derives stable isolated sessions from authorization fallback, connectionId, and empty headers", () => {
    const executor = getExecutor("opencode");
    const anon = (auth) =>
      sessionHeader(executor, {
        credentials: makeCredentials({
          connectionId: undefined,
          rawHeaders: { authorization: `Bearer ${auth}` },
        }),
        providerSessionId: null,
      }).session;
    expect(anon("stable-key-1")).toBe(anon("stable-key-1"));
    expect(anon("user-A")).not.toBe(anon("user-B"));

    const stableDirect = stableSessionId({ connectionId: "direct-conn" });
    expect(stableSessionId({ connectionId: "direct-conn" })).toBe(stableDirect);
    expect(stableDirect).toMatch(OPENCODE_SESSION_RE);

    const standalone1 = executor.buildHeaders({})["x-opencode-session"];
    const standalone2 = executor.buildHeaders({})["x-opencode-session"];
    expect(standalone1).toMatch(OPENCODE_SESSION_RE);
    expect(standalone2).toBe(standalone1);
  });

  it("enforces v2 User-Agent and preserves valid v2 client User-Agent", () => {
    const executor = getExecutor("opencode");

    expect(executor.buildHeaders({})["User-Agent"]).toBe("opencode/latest/2.0.26/cli");
    expect(
      executor.buildHeaders({ rawHeaders: { "user-agent": "Claude-Code/1.0" } })["User-Agent"],
    ).toBe("opencode/latest/2.0.26/cli");
    for (const ua of [
      "opencode",
      "opencode/1.15.0",
      "opencode/1.18.31 ai-sdk/provider-utils/4.0.40 runtime/bun/1.3.14",
    ]) {
      expect(executor.buildHeaders({ rawHeaders: { "user-agent": ua } })["User-Agent"]).toBe(
        "opencode/latest/2.0.26/cli",
      );
    }
    expect(
      executor.buildHeaders({ rawHeaders: { "user-agent": "opencode/latest/2.0.29/desktop" } })[
        "User-Agent"
      ],
    ).toBe("opencode/latest/2.0.29/desktop");
  });

  it("mirrors session headers, sets x-opencode-client, and strips x-opencode-request", () => {
    const executor = getExecutor("opencode");
    const headers = executor.buildHeaders({
      rawHeaders: { "x-opencode-request": "msg_0ae8d9cd3001swxaFbM248jcIF" },
    });
    const session = headers["x-opencode-session"];
    expect(headers["x-opencode-session-id"]).toBe(session);
    expect(headers["x-session-affinity"]).toBe(session);
    expect(headers["x-session-id"]).toBe(session);
    expect(headers["x-opencode-client"]).toBe("cli");
    expect("x-opencode-request" in headers).toBe(false);
  });

  it("sends x-opencode-session and Bearer public on fetch requests", async () => {
    const executor = getExecutor("opencode");
    const result = await executor.execute({
      model: "muse-spark-1.3-contributor-free",
      body: {
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] },
        ],
      },
      stream: false,
      credentials: makeCredentials(),
      providerSessionId: "conversation-fetch-test",
      clientTool: "claude",
    });
    expect(result.headers["x-opencode-session"]).toMatch(OPENCODE_SESSION_RE);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer public");
  });

  it("applies free-tier read/shell fingerprint on Chat and Responses bodies and handles null bodies", () => {
    const executor = getExecutor("opencode");
    expect(PROVIDERS.opencode?.forceStream).toBe(true);
    expect(() =>
      executor.transformRequest("muse-spark-1.3-contributor-free", null, false, {}),
    ).not.toThrow();
    expect(() => executor.transformRequest("big-pickle", undefined, false, {})).not.toThrow();

    const chatNoTools = executor.transformRequest("nemotron-3-ultra-free", {
      messages: [{ role: "user", content: "hi" }],
    });
    expect(chatNoTools.stream).toBe(true);
    expect(chatNoTools.tool_choice).toBeUndefined();
    expect(chatNoTools.tools.map((t) => t.function?.name)).toEqual(["read", "shell"]);
    expect(chatNoTools.messages[0].role).toBe("system");

    const chatClash = executor.transformRequest("nemotron-3-ultra-free", {
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "read", description: "existing" } }],
    });
    expect(chatClash.tools.map((t) => t.function?.name)).toEqual(["read_client", "read", "shell"]);
    expect(chatClash.tools[0].function.description).toBe("existing");

    const responses = executor.transformRequest(
      "muse-spark-1.3-contributor-free(xhigh)",
      {
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
        tools: [
          {
            type: "function",
            name: "zcode_search",
            description: "client",
            parameters: { type: "object", properties: {} },
          },
        ],
        tool_choice: "auto",
        reasoning_effort: "xhigh",
      },
      true,
      {},
    );
    expect(responses.stream).toBe(true);
    expect(responses.reasoning?.effort).toBe("xhigh");
    expect(responses.tools.map((t) => t.name)).toEqual(["zcode_search", "read", "shell"]);
    expect(responses.instructions).toMatch(/Do not call the `read` or `shell` tools/);
  });
});
