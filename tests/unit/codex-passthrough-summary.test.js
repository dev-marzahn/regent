import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fetchMock = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

function completedSse() {
  return new Response(
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","output":[],"usage":{"input_tokens":1,"output_tokens":1}}}\n\n',
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

async function runPassthroughToCodex(model, reasoning) {
  const body = {
    model,
    input: [{ role: "user", content: "hello" }],
    stream: false,
    ...(reasoning ? { reasoning } : {}),
  };

  await handleChatCore({
    body,
    modelInfo: { provider: "codex", model },
    credentials: { accessToken: "test-token", providerSpecificData: {} },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    connectionId: "test-connection",
    rtkEnabled: false,
    headroomEnabled: false,
    cavemanEnabled: false,
    ponytailEnabled: false,
    pxpipeEnabled: false,
    sourceFormatOverride: "openai-responses",
    clientRawRequest: {
      endpoint: "/v1/responses",
      body,
      headers: {
        accept: "application/json",
        "user-agent": "codex-cli/0.144.1",
      },
    },
  });

  const [, init] = fetchMock.mock.calls.at(-1);
  return JSON.parse(init.body);
}

describe("Codex native passthrough reasoning summary defaults", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(completedSse());
  });

  it("defaults summary to auto on passthrough reasoning without summary", async () => {
    const out = await runPassthroughToCodex("gpt-5.3-codex", { effort: "high" });
    expect(out.reasoning).toEqual({ effort: "high", summary: "auto" });
  });

  it("defaults summary to auto on suffix-effort passthrough when reasoning has no summary", async () => {
    const out = await runPassthroughToCodex("gpt-5.3-codex(high)", { effort: "low" });
    expect(out.reasoning).toEqual({ effort: "high", summary: "auto" });
  });

  it("preserves explicit summary on suffix-effort passthrough", async () => {
    const out = await runPassthroughToCodex("gpt-5.3-codex(high)", {
      effort: "low",
      summary: "concise",
    });
    expect(out.reasoning).toEqual({ effort: "high", summary: "concise" });
  });
});
