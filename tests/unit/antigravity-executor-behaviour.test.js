import { describe, expect, it } from "vite-plus/test";
import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";

function fakeResponse(status, headers = {}, body = null) {
  return {
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    clone: () => ({ text: async () => (body == null ? "" : JSON.stringify(body)) }),
  };
}

describe("AntigravityExecutor retry and request shaping", () => {
  const executor = new AntigravityExecutor();

  it("honours Retry-After within the cap and vetoes longer waits", async () => {
    expect(await executor.computeRetryDelay(fakeResponse(429, { "retry-after": "5" }), 1)).toBe(
      5000,
    );
    expect(await executor.computeRetryDelay(fakeResponse(429, { "retry-after": "60" }), 1)).toBe(
      false,
    );
  });

  it("parses retry delay from the error body when no header is present", async () => {
    const res = fakeResponse(429, {}, { error: { message: "quota will reset after 3s" } });
    expect(await executor.computeRetryDelay(res, 1)).toBe(3000);
  });

  it("applies exponential backoff for 429, 503, and transient 500 error bodies", async () => {
    expect(await executor.computeRetryDelay(fakeResponse(429), 1)).toBe(2000);
    expect(await executor.computeRetryDelay(fakeResponse(429), 3)).toBe(8000);
    expect(await executor.computeRetryDelay(fakeResponse(503), 1)).toBe(2000);
    expect(
      await executor.computeRetryDelay(
        fakeResponse(500, {}, { error: { message: "Agent execution terminated due to error" } }),
        1,
      ),
    ).toBe(2000);
    expect(
      await executor.computeRetryDelay(
        fakeResponse(500, {}, { error: { message: "Our servers are experiencing high traffic" } }),
        2,
      ),
    ).toBe(4000);
  });

  it("does not retry non-transient 400 errors", async () => {
    const res = fakeResponse(400, {}, { error: { message: "Invalid request" } });
    expect(await executor.computeRetryDelay(res, 1)).toBe(false);
  });

  it("deduplicates sanitized tool names and caps maxOutputTokens at 64000", () => {
    const out = executor.transformRequest(
      "claude-opus-4-6-thinking",
      {
        request: {
          contents: [
            { role: "user", parts: [{ text: "hi" }] },
            { role: "model", parts: [{ text: "hello" }] },
          ],
          generationConfig: { maxOutputTokens: 90000 },
          sessionId: "-3750763034362895579",
          tools: [
            {
              functionDeclarations: [
                { name: "read/file", parameters: { type: "object", properties: {} } },
                { name: "read file", parameters: { type: "object", properties: {} } },
                { name: "read/file", parameters: { type: "object", properties: {} } },
              ],
            },
          ],
        },
      },
      true,
      { projectId: "project-1", connectionId: "conn-1" },
    );

    expect(out.request.tools[0].functionDeclarations.map((fn) => fn.name)).toEqual(["read_file"]);
    expect(out.requestId).toMatch(/^agent\/[0-9a-f-]{36}\/\d{13}\/[0-9a-f-]{36}\/\d+$/);
    expect(out.request.generationConfig.maxOutputTokens).toBe(64000);
  });

  it("omits legacy session and request-source headers from buildHeaders", () => {
    const headers = executor.buildHeaders({ accessToken: "tok" }, true);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Authorization"]).toBe("Bearer tok");
    expect(headers).not.toHaveProperty("X-Machine-Session-Id");
    expect(headers).not.toHaveProperty("x-request-source");
  });
});
