import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const upstream = vi.hoisted(() => ({ requests: [] }));

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    proxyAwareFetch: vi.fn(async (url, init) => {
      upstream.requests.push({ url, body: JSON.parse(init.body) });
      return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    }),
  };
});

import { ChatGptExecutor, prepareChatGptRequest } from "../../open-sse/executors/chatgpt.js";
import { CHATGPT_PLAN_SCOPE } from "../../open-sse/config/chatgpt.js";

const credentials = {
  accessToken: "chatgpt-token",
  providerSpecificData: { scopes: [CHATGPT_PLAN_SCOPE] },
};

function run(executor, body) {
  return executor.execute({ model: "gpt-5.5", body, stream: true, credentials });
}

beforeEach(() => {
  upstream.requests.length = 0;
});

describe("ChatGPT request preparation", () => {
  it("turns a string input into a user turn and system turns into developer turns", () => {
    const prepared = prepareChatGptRequest("gpt-5.5", {
      input: [{ role: "system", content: "rules" }, { role: "user", content: "hi" }],
    });
    expect(prepared.input.map((item) => item.role)).toEqual(["developer", "user"]);
    expect(prepareChatGptRequest("gpt-5.5", { input: "hello" }).input).toEqual([
      { role: "user", content: "hello" },
    ]);
  });

  it("moves client tools into an additional_tools developer item", () => {
    const prepared = prepareChatGptRequest("gpt-5.5", {
      input: "hello",
      tools: [{ type: "function", name: "lookup" }, { type: "web_search" }],
    });
    expect(prepared.tools).toEqual([{ type: "web_search" }]);
    expect(prepared.input[0]).toMatchObject({ type: "additional_tools", role: "developer" });
  });
});

describe("ChatGptExecutor", () => {
  it("prepares an accepted request exactly once and sends the prepared body", async () => {
    let inputReads = 0;
    const body = {
      temperature: 1,
      get input() {
        inputReads += 1;
        return "hello";
      },
    };
    const result = await run(new ChatGptExecutor(), body);
    expect(result.response.status).toBe(200);
    expect(inputReads).toBe(1);
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0].body).toMatchObject({ store: false, stream: true });
    expect(upstream.requests[0].body.temperature).toBeUndefined();
  });

  it("answers 400 without calling upstream for an unsupported tool", async () => {
    const result = await run(new ChatGptExecutor(), { input: "hello", tools: [{ type: "image_generation" }] });
    expect(result.response.status).toBe(400);
    expect(upstream.requests).toHaveLength(0);
  });

  it("answers 403 without calling upstream when plan usage was not authorized", async () => {
    const result = await new ChatGptExecutor().execute({
      model: "gpt-5.5",
      body: { input: "hello" },
      stream: true,
      credentials: { accessToken: "chatgpt-token", providerSpecificData: { scopes: [] } },
    });
    expect(result.response.status).toBe(403);
    expect(upstream.requests).toHaveLength(0);
  });
});
